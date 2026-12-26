/**
 * Drop-in Cloudflare Worker routes for:
 *  - GET  /v1/badge/geo/:domain.svg
 *  - GET  /v1/badge/tool/:slug.svg
 *  - GET  /v1/badge/rank/:week/:slug.svg
 *  - GET  /v1/badge/embed
 *  - POST /v1/badge/verify-backlink
 *  - GET  /v1/leaderboard/weekly
 *  - POST /v1/leaderboard/vote
 *  - POST /v1/admin/leaderboard/upsert
 *  - POST /v1/claim/verify-badge
 *
 * Designed to plug cleanly into `kdp-geo-micro-api/src/worker.mjs`
 * reusing existing `RATE_LIMIT_KV`, `runPublicGeoQuickCheck`, `safeFetch`, and `validatePublicTargetUrl`.
 */

import {
  buildEmbedSnippets,
  computeSvgEtag,
  currentIsoWeek,
  normalizeStyle,
  normalizeTheme,
  renderBadgeErrorFallbackSvg,
  renderVerifiedGeoBadgeSvg,
  sanitizeDomain,
  sanitizeSlug,
  sanitizeWeek,
} from './badgeRenderer.mjs';

const SVG_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const JSON_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-RapidAPI-Proxy-Secret',
};

const GEO_FRESH_MS = 24 * 60 * 60 * 1000; // 24 hours fresh inside single KV key (cuts KV writes by 8x)
const GEO_STALE_TTL_SEC = 7 * 24 * 60 * 60; // 7 days single-key storage + stale-while-error fallback
const BACKLINKS_TTL_SEC = 180 * 24 * 60 * 60;
const LEADERBOARD_TTL_SEC = 180 * 24 * 60 * 60;
const VOTE_DEDUPE_TTL_SEC = 8 * 24 * 60 * 60;

function jsonResp(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...JSON_CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function svgResp(svg, request, { maxAge = 21600, sMaxAge = 43200, badgeStatus = 'ok' } = {}) {
  const etag = computeSvgEtag(svg);
  const inm = request?.headers?.get('if-none-match') || '';
  const baseHeaders = {
    'Content-Type': 'image/svg+xml; charset=utf-8',
    'Cache-Control': `public, max-age=${maxAge}, s-maxage=${sMaxAge}, stale-while-revalidate=86400`,
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'X-Badge-Status': badgeStatus,
    ETag: etag,
    ...SVG_CORS_HEADERS,
  };
  if (inm && inm === etag) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }
  return new Response(svg, { status: 200, headers: baseHeaders });
}

async function sha256ShortHex(input, len = 24) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(input || '')));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, len);
}

async function kvGetJson(env, fallbackMap, key) {
  if (env?.RATE_LIMIT_KV) {
    const raw = await env.RATE_LIMIT_KV.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return fallbackMap.has(key) ? JSON.parse(fallbackMap.get(key)) : null;
}

async function kvPutJson(env, fallbackMap, key, value, expirationTtl) {
  const raw = JSON.stringify(value);
  if (env?.RATE_LIMIT_KV) {
    await env.RATE_LIMIT_KV.put(key, raw, expirationTtl ? { expirationTtl } : undefined);
  } else {
    fallbackMap.set(key, raw);
  }
}

async function checkHourlyIpLimit(request, _env, rateLimitMap, prefix, defaultLimit) {
  const limit = Math.max(1, Number(defaultLimit) || 15);
  const ip =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'anonymous';
  const ipHash = await sha256ShortHex(ip, 16);
  const now = new Date();
  const hourBucket = now.toISOString().slice(0, 13);
  const key = `${prefix}:${ipHash}:${hourBucket}`;
  // Pure isolate memory counter: zero Cloudflare KV writes on rate limits
  const current = rateLimitMap.get(key) || 0;
  if (current >= limit) {
    return { allowed: false, limit, remaining: 0, ipHash };
  }
  if (rateLimitMap.size > 4000) rateLimitMap.clear();
  rateLimitMap.set(key, current + 1);
  return { allowed: true, limit, remaining: Math.max(0, limit - (current + 1)), ipHash };
}

function safeDecodeUriComponent(raw) {
  try {
    return decodeURIComponent(String(raw || ''));
  } catch {
    return '';
  }
}

function defaultReadBodyJson(request) {
  return request.text().then((raw) => {
    if (raw.length > 32768) throw new Error('Request JSON body exceeds 32KB limit.');
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Request body must be a JSON object.');
    }
    return parsed;
  });
}

function domainMatchesHost(host, canonicalDomain) {
  const h = sanitizeDomain(host);
  const c = sanitizeDomain(canonicalDomain);
  if (!h || !c) return false;
  return h === c || h.endsWith(`.${c}`);
}

export function detectUseAiToolsBadgeInHtml(html) {
  const body = String(html || '');
  const anchorMatch = body.match(/<a\b[^>]*href=["']https?:\/\/(?:www\.)?useaitools\.me(?:\/[^"']*)?["'][^>]*>/i);
  const svgBadgeMatch = body.match(/<img\b[^>]*src=["']https?:\/\/api\.useaitools\.me\/v1\/badge\/[^"']+["'][^>]*>/i);
  let relAttr = null;
  if (anchorMatch) {
    const relM = anchorMatch[0].match(/\brel=["']([^"']*)["']/i);
    relAttr = relM ? relM[1].toLowerCase().trim() : '';
  }
  const hasNoFollow = Boolean(relAttr && /\bnofollow\b|\bugc\b|\bsponsored\b/.test(relAttr));
  return {
    foundAnchor: Boolean(anchorMatch),
    foundSvgBadge: Boolean(svgBadgeMatch),
    verified: Boolean(anchorMatch || svgBadgeMatch),
    relAttr: relAttr ?? null,
    isDofollowAnchor: Boolean(anchorMatch && !hasNoFollow),
  };
}

export function computeOrganicScore(entry) {
  const geo = Number.isFinite(Number(entry?.geoScore)) ? Math.max(0, Math.min(100, Math.round(Number(entry.geoScore)))) : 0;
  const upvotes = Number.isFinite(Number(entry?.upvotes)) ? Math.max(0, Math.min(200, Math.round(Number(entry.upvotes)))) : 0;
  const badgeBonus = entry?.badgeVerified ? 25 : 0;
  const llmsFullBonus = entry?.hasLlmsFullTxt ? 15 : 0;
  return geo + upvotes * 2 + badgeBonus + llmsFullBonus;
}

export function rankWeeklyEntries(entries = []) {
  const organicRaw = entries.filter((x) => x && !x.sponsored && sanitizeSlug(x.slug));
  const sponsoredRaw = entries.filter((x) => x && x.sponsored && sanitizeSlug(x.slug));

  const organic = organicRaw
    .map((x) => ({
      slug: sanitizeSlug(x.slug),
      name: String(x.name || x.slug).slice(0, 64),
      domain: sanitizeDomain(x.domain || '') || '',
      tagline: String(x.tagline || '').slice(0, 140),
      geoScore: Math.max(0, Math.min(100, Math.round(Number(x.geoScore || 0)))),
      geoGrade: String(x.geoGrade || (Number(x.geoScore) >= 90 ? 'A' : Number(x.geoScore) >= 75 ? 'B' : Number(x.geoScore) >= 55 ? 'C' : Number(x.geoScore) >= 35 ? 'D' : 'F')).slice(0, 2),
      hasLlmsFullTxt: Boolean(x.hasLlmsFullTxt),
      badgeVerified: Boolean(x.badgeVerified),
      upvotes: Math.max(0, Math.round(Number(x.upvotes || 0))),
      organicScore: computeOrganicScore(x),
      hasToolPage: x.hasToolPage !== false,
      submittedAt: String(x.submittedAt || ''),
    }))
    .sort((a, b) => {
      if (b.organicScore !== a.organicScore) return b.organicScore - a.organicScore;
      if (b.geoScore !== a.geoScore) return b.geoScore - a.geoScore;
      if (b.upvotes !== a.upvotes) return b.upvotes - a.upvotes;
      return a.slug.localeCompare(b.slug);
    })
    .map((item, idx) => ({ ...item, rank: idx + 1 }));

  const sponsored = sponsoredRaw.map((x) => ({
    slug: sanitizeSlug(x.slug),
    name: String(x.name || x.slug).slice(0, 64),
    domain: sanitizeDomain(x.domain || '') || '',
    tagline: String(x.tagline || '').slice(0, 140),
    geoScore: Math.max(0, Math.min(100, Math.round(Number(x.geoScore || 0)))),
    hasToolPage: x.hasToolPage !== false,
    sponsored: true,
    disclosureLabel: 'Sponsored Spotlight (Fixed-Term)',
  }));

  return { organic, sponsored };
}

/**
 * Factory returning `handleBadgeAndFlywheelRequest(request, env, ctx)`
 * Returns a Response if the URL matches a badge/leaderboard/claim route, or `null` to fall through.
 */
export function createBadgeFlywheelHandler({
  fetchImpl = fetch,
  runPublicGeoQuickCheck,
  safeFetch,
  validatePublicTargetUrl,
  isAdminAuthorized = async () => false,
  readJsonBody = defaultReadBodyJson,
} = {}) {
  const memoryKv = new Map();
  const rateLimitMap = new Map();

  return async function handleBadgeAndFlywheelRequest(request, env = {}, ctx = undefined) {
    const url = new URL(request.url);
    const p = url.pathname;

    const isMatched =
      p.startsWith('/v1/badge/') ||
      p.startsWith('/v1/leaderboard/') ||
      p === '/v1/admin/leaderboard/upsert' ||
      p === '/v1/claim/verify-badge';
    if (!isMatched) return null;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: JSON_CORS_HEADERS });
    }

    // 1. GET /v1/badge/geo/:domain.svg
    const geoMatch = p.match(/^\/v1\/badge\/geo\/([^/]+)\.svg$/i);
    if (geoMatch) {
      if (request.method !== 'GET') return jsonResp({ ok: false, error: 'Method Not Allowed' }, 405);
      const theme = normalizeTheme(url.searchParams.get('theme'));
      const style = normalizeStyle(url.searchParams.get('style'));
      const domain = sanitizeDomain(safeDecodeUriComponent(geoMatch[1]));
      if (!domain) {
        return svgResp(renderBadgeErrorFallbackSvg({ label: 'UseAITools.me', theme, style }), request, {
          maxAge: 3600,
          sMaxAge: 3600,
          badgeStatus: 'invalid-domain',
        });
      }

      // Single KV key (7d TTL) with embedded freshUntil (24h) eliminates duplicate badge:geo_stale writes
      const cacheKey = `badge:geo:${domain}`;
      const cached = await kvGetJson(env, memoryKv, cacheKey);
      const isFresh = Boolean(
        cached &&
          typeof cached.score === 'number' &&
          (typeof cached.freshUntil !== 'number' || Date.now() < cached.freshUntil),
      );
      if (isFresh) {
        const svg = renderVerifiedGeoBadgeSvg({
          kind: 'geo',
          score: cached.score,
          grade: cached.grade,
          label: 'UseAITools.me',
          theme,
          style,
        });
        return svgResp(svg, request, { maxAge: 21600, sMaxAge: 86400, badgeStatus: 'cache-hit' });
      }

      const rl = await checkHourlyIpLimit(request, env, rateLimitMap, 'badgerl', env?.BADGE_SCAN_HOURLY_LIMIT || 30);
      if (!rl.allowed || typeof runPublicGeoQuickCheck !== 'function') {
        const stale = cached && typeof cached.score === 'number' ? cached : null;
        const svg = renderVerifiedGeoBadgeSvg({
          kind: stale ? 'geo' : 'verified',
          score: typeof stale?.score === 'number' ? stale.score : null,
          grade: stale?.grade || null,
          label: 'UseAITools.me',
          theme,
          style,
        });
        return svgResp(svg, request, { maxAge: 300, sMaxAge: 600, badgeStatus: stale ? 'stale-fallback' : 'rate-limited' });
      }

      try {
        const report = await runPublicGeoQuickCheck(domain, {
          fetchImpl,
          timeoutMs: 3200,
          maxBytes: 196608,
        });
        const nowMs = Date.now();
        const record = {
          domain,
          score: Number(report.score || 0),
          grade: String(report.grade || 'F'),
          hasLlmsFullTxt: Boolean(report?.checks?.llmsFullTxt?.present),
          updatedAt: new Date(nowMs).toISOString(),
          freshUntil: nowMs + GEO_FRESH_MS,
        };
        const writeTask = kvPutJson(env, memoryKv, cacheKey, record, GEO_STALE_TTL_SEC);
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(writeTask);
        else await writeTask;

        const svg = renderVerifiedGeoBadgeSvg({
          kind: 'geo',
          score: record.score,
          grade: record.grade,
          label: 'UseAITools.me',
          theme,
          style,
        });
        return svgResp(svg, request, { maxAge: 21600, sMaxAge: 86400, badgeStatus: 'live-scan' });
      } catch {
        const stale = cached && typeof cached.score === 'number' ? cached : null;
        const svg = renderVerifiedGeoBadgeSvg({
          kind: stale ? 'geo' : 'verified',
          score: typeof stale?.score === 'number' ? stale.score : null,
          grade: stale?.grade || null,
          label: 'UseAITools.me',
          theme,
          style,
        });
        return svgResp(svg, request, { maxAge: 600, sMaxAge: 1800, badgeStatus: stale ? 'stale-on-error' : 'error-fallback' });
      }
    }

    // 2. GET /v1/badge/tool/:slug.svg
    const toolMatch = p.match(/^\/v1\/badge\/tool\/([^/]+)\.svg$/i);
    if (toolMatch) {
      if (request.method !== 'GET') return jsonResp({ ok: false, error: 'Method Not Allowed' }, 405);
      const theme = normalizeTheme(url.searchParams.get('theme'));
      const style = normalizeStyle(url.searchParams.get('style'));
      const slug = sanitizeSlug(safeDecodeUriComponent(toolMatch[1]));
      if (!slug) {
        return svgResp(renderBadgeErrorFallbackSvg({ theme, style }), request, { badgeStatus: 'invalid-slug' });
      }
      const toolRec = await kvGetJson(env, memoryKv, `badge:tool:${slug}`);
      const optDomain = sanitizeDomain(url.searchParams.get('domain') || toolRec?.domain || '');
      const geoRec = optDomain ? await kvGetJson(env, memoryKv, `badge:geo:${optDomain}`) : null;
      const score = typeof geoRec?.score === 'number' ? geoRec.score : (typeof toolRec?.score === 'number' ? toolRec.score : null);
      const grade = geoRec?.grade || toolRec?.grade || null;
      const svg = renderVerifiedGeoBadgeSvg({
        kind: 'verified',
        score,
        grade,
        label: 'UseAITools.me',
        theme,
        style,
      });
      return svgResp(svg, request, { badgeStatus: score !== null ? 'verified-with-score' : 'verified-static' });
    }

    // 3. GET /v1/badge/rank/:week/:slug.svg
    const rankMatch = p.match(/^\/v1\/badge\/rank\/([^/]+)\/([^/]+)\.svg$/i);
    if (rankMatch) {
      if (request.method !== 'GET') return jsonResp({ ok: false, error: 'Method Not Allowed' }, 405);
      const theme = normalizeTheme(url.searchParams.get('theme'));
      const style = normalizeStyle(url.searchParams.get('style'));
      const week = sanitizeWeek(safeDecodeUriComponent(rankMatch[1])) || currentIsoWeek();
      const slug = sanitizeSlug(safeDecodeUriComponent(rankMatch[2]));
      const entries = (await kvGetJson(env, memoryKv, `lb:week:${week}`)) || [];
      const ranked = rankWeeklyEntries(entries).organic;
      const found = slug ? ranked.find((x) => x.slug === slug) : null;
      const svg = renderVerifiedGeoBadgeSvg({
        kind: 'rank',
        rank: found ? found.rank : null,
        week,
        label: 'UseAITools.me',
        theme,
        style,
      });
      return svgResp(svg, request, { maxAge: 900, sMaxAge: 1800, badgeStatus: found ? `rank-${found.rank}` : 'nominee' });
    }

    // 4. GET /v1/badge/embed
    if (p === '/v1/badge/embed') {
      if (request.method !== 'GET') return jsonResp({ ok: false, error: 'Method Not Allowed' }, 405);
      const embed = buildEmbedSnippets({
        slug: url.searchParams.get('slug') || null,
        domain: url.searchParams.get('domain') || null,
        toolName: url.searchParams.get('name') || null,
        theme: url.searchParams.get('theme') || 'dark',
        style: url.searchParams.get('style') || 'pill',
        week: url.searchParams.get('week') || null,
        rank: url.searchParams.get('rank') ? Number(url.searchParams.get('rank')) : null,
      });
      return jsonResp({ ok: true, ...embed });
    }

    // 5. POST /v1/badge/verify-backlink
    if (p === '/v1/badge/verify-backlink') {
      if (request.method !== 'POST') return jsonResp({ ok: false, error: 'Method Not Allowed' }, 405);
      const rl = await checkHourlyIpLimit(request, env, rateLimitMap, 'badgeverifyrl', 15);
      if (!rl.allowed) return jsonResp({ ok: false, error: 'RATE_LIMIT_EXCEEDED', message: 'Too many verification attempts. Try again next hour.' }, 429);

      const body = await readJsonBody(request);
      const pageUrl = String(body.pageUrl || body.url || '').trim();
      const slug = sanitizeSlug(body.slug || '');
      if (!pageUrl) return jsonResp({ ok: false, error: 'pageUrl is required (e.g. https://yourtool.ai/).' }, 400);

      let parsedUrl;
      try {
        if (typeof validatePublicTargetUrl === 'function') {
          parsedUrl = validatePublicTargetUrl(pageUrl);
        } else {
          parsedUrl = new URL(pageUrl);
          if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') throw new Error('Invalid protocol');
        }
      } catch (err) {
        return jsonResp({ ok: false, error: err instanceof Error ? err.message : 'Invalid target URL.' }, 400);
      }

      const expectedDomain = body.domain ? sanitizeDomain(body.domain) : sanitizeDomain(parsedUrl.hostname);
      if (!expectedDomain || !domainMatchesHost(parsedUrl.hostname, expectedDomain)) {
        return jsonResp({ ok: false, error: 'pageUrl host must match the declared tool domain.' }, 400);
      }

      if (typeof safeFetch !== 'function') {
        return jsonResp({ ok: false, error: 'Backlink verifier fetch helper unavailable.' }, 503);
      }

      let fetchRes;
      try {
        fetchRes = await safeFetch(parsedUrl.toString(), { fetchImpl, timeoutMs: 4000, maxBytes: 262144 });
      } catch (err) {
        return jsonResp({ ok: false, error: `Could not reach ${parsedUrl.toString()}: ${err instanceof Error ? err.message : 'fetch failed'}` }, 502);
      }

      if (!fetchRes?.response?.ok) {
        return jsonResp({ ok: false, verified: false, httpStatus: fetchRes?.response?.status || 0, message: 'Target page returned a non-200 status.' }, 200);
      }

      const detection = detectUseAiToolsBadgeInHtml(fetchRes.text || '');
      if (!detection.verified) {
        return jsonResp({
          ok: true,
          verified: false,
          domain: expectedDomain,
          pageUrl: parsedUrl.toString(),
          message: 'No live useaitools.me link or badge image found in raw SSR HTML. Paste the snippet in your homepage footer or pricing page and re-check.',
        });
      }

      const verifiedAt = new Date().toISOString();
      const entry = {
        domain: expectedDomain,
        slug: slug || null,
        pageUrl: parsedUrl.toString(),
        relAttr: detection.relAttr,
        isDofollowAnchor: detection.isDofollowAnchor,
        foundSvgBadge: detection.foundSvgBadge,
        verifiedAt,
      };
      const existingList = (await kvGetJson(env, memoryKv, 'badge:verified_backlinks')) || [];
      const nextList = [entry, ...existingList.filter((x) => x && x.domain !== expectedDomain)].slice(0, 500);
      await kvPutJson(env, memoryKv, 'badge:verified_backlinks', nextList, BACKLINKS_TTL_SEC);

      // Award +25 badgeVerified bonus on current ISO week leaderboard if slug is already listed
      if (slug) {
        const week = currentIsoWeek();
        const lbKey = `lb:week:${week}`;
        const lb = (await kvGetJson(env, memoryKv, lbKey)) || [];
        let changed = false;
        const updated = lb.map((row) => {
          if (row && sanitizeSlug(row.slug) === slug && !row.badgeVerified) {
            changed = true;
            return { ...row, badgeVerified: true };
          }
          return row;
        });
        if (changed) await kvPutJson(env, memoryKv, lbKey, updated, LEADERBOARD_TTL_SEC);
      }

      return jsonResp({
        ok: true,
        verified: true,
        priorityBoost: true,
        ...entry,
        message: 'Live badge verified! Your domain is tagged for priority free-queue triage.',
      });
    }

    // 6. GET /v1/leaderboard/weekly
    if (p === '/v1/leaderboard/weekly') {
      if (request.method !== 'GET') return jsonResp({ ok: false, error: 'Method Not Allowed' }, 405);
      const week = sanitizeWeek(url.searchParams.get('week')) || currentIsoWeek();
      const entries = (await kvGetJson(env, memoryKv, `lb:week:${week}`)) || [];
      const { organic, sponsored } = rankWeeklyEntries(entries);
      return jsonResp(
        {
          ok: true,
          week,
          resetsAtUtc: 'Monday 00:00 UTC',
          formula: 'geoScore(0-100) + min(upvotes,200)*2 + badgeBonus(25) + llmsFullBonus(15)',
          disclosure: 'Sponsored Spotlight slots are fixed-term placements separated from organic rankings.',
          sponsored,
          organic,
          count: organic.length,
        },
        200,
        { 'Cache-Control': 'public, max-age=60, s-maxage=120' },
      );
    }

    // 7. POST /v1/leaderboard/vote
    if (p === '/v1/leaderboard/vote') {
      if (request.method !== 'POST') return jsonResp({ ok: false, error: 'Method Not Allowed' }, 405);
      const rl = await checkHourlyIpLimit(request, env, rateLimitMap, 'lbvoterl', env?.LB_VOTE_HOURLY_LIMIT || 12);
      if (!rl.allowed) return jsonResp({ ok: false, error: 'RATE_LIMIT_EXCEEDED', message: 'Hourly vote limit reached.' }, 429);

      const body = await readJsonBody(request);
      const slug = sanitizeSlug(body.slug || '');
      const week = sanitizeWeek(body.week || '') || currentIsoWeek();
      if (!slug) return jsonResp({ ok: false, error: 'Valid slug is required.' }, 400);

      const lbKey = `lb:week:${week}`;
      const entries = (await kvGetJson(env, memoryKv, lbKey)) || [];
      const idx = entries.findIndex((x) => x && sanitizeSlug(x.slug) === slug && !x.sponsored);
      if (idx === -1) return jsonResp({ ok: false, error: 'Tool not found in this weekly cohort.' }, 404);

      const ua = String(request.headers.get('user-agent') || '').slice(0, 128);
      const salt = String(env?.LB_VOTE_SALT || 'hippo-lb-v1');
      const voterHash = await sha256ShortHex(`${salt}:${week}:${slug}:${rl.ipHash}:${ua}`, 24);
      const dedupeKey = `lb:vote:${week}:${slug}:${voterHash}`;
      const already = await kvGetJson(env, memoryKv, dedupeKey);
      if (already) {
        return jsonResp({ ok: false, error: 'ALREADY_VOTED', message: 'You already upvoted this tool this week.' }, 409);
      }

      entries[idx] = { ...entries[idx], upvotes: Math.max(0, Number(entries[idx].upvotes || 0)) + 1 };
      await Promise.all([
        kvPutJson(env, memoryKv, dedupeKey, { votedAt: new Date().toISOString() }, VOTE_DEDUPE_TTL_SEC),
        kvPutJson(env, memoryKv, lbKey, entries, LEADERBOARD_TTL_SEC),
      ]);

      const ranked = rankWeeklyEntries(entries).organic;
      const updatedItem = ranked.find((x) => x.slug === slug);
      return jsonResp({
        ok: true,
        week,
        slug,
        upvotes: updatedItem?.upvotes ?? entries[idx].upvotes,
        rank: updatedItem?.rank ?? null,
        organicScore: updatedItem?.organicScore ?? null,
      });
    }

    // 8. POST /v1/admin/leaderboard/upsert
    if (p === '/v1/admin/leaderboard/upsert') {
      if (request.method !== 'POST') return jsonResp({ ok: false, error: 'Method Not Allowed' }, 405);
      if (!(await isAdminAuthorized(request, env))) {
        return jsonResp({ ok: false, error: 'Unauthorized: admin token required.' }, 401);
      }
      const body = await readJsonBody(request);
      const week = sanitizeWeek(body.week || '') || currentIsoWeek();
      const items = Array.isArray(body.items) ? body.items : [body];
      const lbKey = `lb:week:${week}`;
      const existing = (await kvGetJson(env, memoryKv, lbKey)) || [];
      const bySlug = new Map(existing.filter((x) => x && sanitizeSlug(x.slug)).map((x) => [sanitizeSlug(x.slug), x]));

      for (const raw of items.slice(0, 50)) {
        const slug = sanitizeSlug(raw?.slug || '');
        if (!slug) continue;
        const prev = bySlug.get(slug) || {};
        bySlug.set(slug, {
          slug,
          name: String(raw.name || prev.name || slug).slice(0, 64),
          domain: sanitizeDomain(raw.domain || prev.domain || '') || '',
          tagline: String(raw.tagline || prev.tagline || '').slice(0, 140),
          geoScore: Number.isFinite(Number(raw.geoScore)) ? Math.max(0, Math.min(100, Math.round(Number(raw.geoScore)))) : Number(prev.geoScore || 0),
          hasLlmsFullTxt: raw.hasLlmsFullTxt !== undefined ? Boolean(raw.hasLlmsFullTxt) : Boolean(prev.hasLlmsFullTxt),
          badgeVerified: raw.badgeVerified !== undefined ? Boolean(raw.badgeVerified) : Boolean(prev.badgeVerified),
          upvotes: Number.isFinite(Number(raw.upvotes)) ? Math.max(0, Math.round(Number(raw.upvotes))) : Number(prev.upvotes || 0),
          hasToolPage: raw.hasToolPage !== undefined ? Boolean(raw.hasToolPage) : prev.hasToolPage !== undefined ? Boolean(prev.hasToolPage) : true,
          sponsored: raw.sponsored !== undefined ? Boolean(raw.sponsored) : Boolean(prev.sponsored),
          submittedAt: String(prev.submittedAt || new Date().toISOString()),
        });
      }

      const nextList = Array.from(bySlug.values());
      await kvPutJson(env, memoryKv, lbKey, nextList, LEADERBOARD_TTL_SEC);
      return jsonResp({ ok: true, week, count: nextList.length });
    }

    // 9. POST /v1/claim/verify-badge
    if (p === '/v1/claim/verify-badge') {
      if (request.method !== 'POST') return jsonResp({ ok: false, error: 'Method Not Allowed' }, 405);
      const rl = await checkHourlyIpLimit(request, env, rateLimitMap, 'claimverifyrl', 15);
      if (!rl.allowed) return jsonResp({ ok: false, error: 'RATE_LIMIT_EXCEEDED', message: 'Too many claim verification attempts. Try again next hour.' }, 429);
      const body = await readJsonBody(request);
      const slug = sanitizeSlug(body.slug || '');
      const domain = sanitizeDomain(body.domain || '');
      const pageUrl = String(body.pageUrl || '').trim();
      const workEmail = String(body.workEmail || '').trim().toLowerCase();

      if (!slug || !domain) {
        return jsonResp({ ok: false, error: 'Valid slug and domain are required.' }, 400);
      }

      if (pageUrl && typeof safeFetch === 'function') {
        let parsedUrl;
        try {
          parsedUrl = typeof validatePublicTargetUrl === 'function' ? validatePublicTargetUrl(pageUrl) : new URL(pageUrl);
        } catch (err) {
          return jsonResp({ ok: false, error: err instanceof Error ? err.message : 'Invalid pageUrl.' }, 400);
        }
        if (!domainMatchesHost(parsedUrl.hostname, domain)) {
          return jsonResp({ ok: false, error: 'pageUrl must belong to the tool canonical domain.' }, 400);
        }
        const fetchRes = await safeFetch(parsedUrl.toString(), { fetchImpl, timeoutMs: 4000, maxBytes: 262144 }).catch(() => null);
        const det = detectUseAiToolsBadgeInHtml(fetchRes?.text || '');
        if (fetchRes?.response?.ok && det.verified) {
          const emailHash = workEmail ? await sha256ShortHex(workEmail, 16) : null;
          const record = {
            slug,
            domain,
            method: 'live_badge',
            pageUrl: parsedUrl.toString(),
            claimedEmailHash: emailHash,
            claimedAt: new Date().toISOString(),
          };
          await kvPutJson(env, memoryKv, `lb:claim:${slug}`, record, BACKLINKS_TTL_SEC);
          return jsonResp({
            ok: true,
            claimed: true,
            method: 'live_badge',
            slug,
            domain,
            embed: buildEmbedSnippets({ slug, domain, theme: 'dark', style: 'pill' }),
            nextStep: 'Book a 24-48h profile refresh ($49) or 30-day Featured Launch Spotlight ($199) at https://useaitools.me/submit/.',
          });
        }
      }

      // Fallback: domain-matched corporate email (requires email confirmation step; never blindly grants write ownership)
      const emailDomain = workEmail.includes('@') ? sanitizeDomain(workEmail.split('@')[1]) : null;
      if (emailDomain && domainMatchesHost(emailDomain, domain)) {
        return jsonResp({
          ok: true,
          claimed: false,
          requiresEmailConfirm: true,
          method: 'work_email_domain_match',
          slug,
          domain,
          message: 'Work email matches domain. Add the badge for instant verification or reply to your #241 receipt email to confirm ownership.',
          embed: buildEmbedSnippets({ slug, domain, theme: 'dark', style: 'pill' }),
        });
      }

      return jsonResp({
        ok: true,
        claimed: false,
        message: 'Could not verify ownership yet. Embed your free badge on your homepage or provide a work email matching your canonical domain.',
        embed: buildEmbedSnippets({ slug, domain, theme: 'dark', style: 'pill' }),
      });
    }

    return null;
  };
}
