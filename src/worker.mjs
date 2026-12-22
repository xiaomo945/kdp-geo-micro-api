import { timingSafeEqual as nodeTimingSafeEqual } from 'node:crypto';
import {
  auditArticle50Compliance,
  auditSiteGeo,
  extractStructuredSignals,
  runPublicGeoQuickCheck,
} from './geoAuditor.mjs';
import {
  auditPdfBleedAndGutter,
  computeCoverWrapSpec,
  estimateUsPaperbackRoyalty,
} from './kdpMath.mjs';
import { OPENAPI_YAML } from './openapiSpec.mjs';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-RapidAPI-Proxy-Secret, Authorization',
  'Access-Control-Expose-Headers': 'X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset',
};

const fallbackDailyRateMap = new Map();

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

async function sha256ShortHex(input) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(input || '')));
  return Array.from(new Uint8Array(digest).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function checkAndIncrementPublicRateLimit(request, env, now = new Date()) {
  const limit = Math.max(1, Number.parseInt(env?.PUBLIC_GEO_DAILY_LIMIT || '10', 10) || 10);
  const ip =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'anonymous';
  const ipHash = await sha256ShortHex(ip);
  const day = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
  const resetAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0)).toISOString();
  const key = `geoqc:${ipHash}:${day}`;

  let current = 0;
  if (env?.RATE_LIMIT_KV) {
    current = Number.parseInt((await env.RATE_LIMIT_KV.get(key)) || '0', 10) || 0;
  } else {
    current = fallbackDailyRateMap.get(key) || 0;
  }

  if (current >= limit) {
    return { allowed: false, limit, remaining: 0, used: current, resetAt };
  }

  const next = current + 1;
  if (env?.RATE_LIMIT_KV) {
    await env.RATE_LIMIT_KV.put(key, String(next), { expirationTtl: 48 * 60 * 60 });
  } else {
    fallbackDailyRateMap.set(key, next);
  }

  return { allowed: true, limit, remaining: Math.max(0, limit - next), used: next, resetAt };
}

async function verifySecretTimingSafe(provided, expected) {
  const cleanProvided = String(provided || '').trim();
  const cleanExpected = String(expected || '').trim();
  if (!cleanProvided || !cleanExpected) {
    return false;
  }
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(cleanProvided)),
    crypto.subtle.digest('SHA-256', encoder.encode(cleanExpected)),
  ]);
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(providedHash, expectedHash);
  }
  return nodeTimingSafeEqual(new Uint8Array(providedHash), new Uint8Array(expectedHash));
}

async function isAuthorized(request, env) {
  const configuredSecret = String(env?.RAPIDAPI_PROXY_SECRET || '').trim();
  if (configuredSecret) {
    const provided = request.headers.get('X-RapidAPI-Proxy-Secret') || '';
    return verifySecretTimingSafe(provided, configuredSecret);
  }
  return String(env?.ALLOW_UNAUTHENTICATED_DEMO || 'false').trim().toLowerCase() === 'true';
}

async function readJsonBody(request) {
  const raw = await request.text();
  if (raw.length > 65536) {
    throw new Error('Request JSON body exceeds 64KB limit.');
  }
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Request body must be a JSON object.');
    }
    return parsed;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Request body')) throw err;
    throw new Error('Invalid JSON payload.');
  }
}

export function createHandler({ fetchImpl = fetch } = {}) {
  return {
    async fetch(request, env = {}, ctx = undefined) {
      const url = new URL(request.url);
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      console.log(JSON.stringify({ message: 'incoming_request', method: request.method, path: url.pathname }));

      try {
        if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
          return jsonResponse({
            ok: true,
            service: 'kdp-geo-micro-api',
            version: '1.2.0',
            endpoints: [
              'GET /health',
              'GET /openapi.yaml',
              'POST /v1/public/geo-quick-check',
              'GET /v1/public/geo-quick-check?domain=example.com',
              'POST /v1/kdp/cover-wrap-spec',
              'POST /v1/kdp/bleed-gutter-audit',
              'POST /v1/kdp/royalty-estimate',
              'POST /v1/geo/audit-url',
              'POST /v1/geo/article50-audit',
              'POST /v1/geo/structured-extract',
            ],
            web_tools: {
              kdp_spine_calc: 'https://kdp-spine-calc.pages.dev/',
              kdp_autofixer: 'https://kdp.useaitools.net/',
              llms_txt_generator: 'https://useaitools.me/tools/llms-txt-generator/',
              article50_inspector: 'https://useaiimage.com/',
            },
          });
        }

        if (request.method === 'GET' && url.pathname === '/openapi.yaml') {
          return new Response(OPENAPI_YAML, {
            status: 200,
            headers: {
              'Content-Type': 'application/yaml; charset=utf-8',
              ...CORS_HEADERS,
            },
          });
        }

        if (url.pathname === '/v1/public/geo-quick-check') {
          if (request.method !== 'POST' && request.method !== 'GET') {
            return jsonResponse({ ok: false, error: 'Method Not Allowed. Use POST or GET.' }, 405);
          }
          let domainInput = '';
          if (request.method === 'GET') {
            domainInput = url.searchParams.get('domain') || url.searchParams.get('url') || '';
          } else {
            const body = await readJsonBody(request);
            domainInput = body.domain || body.url || '';
          }
          if (!String(domainInput).trim()) {
            return jsonResponse({ ok: false, error: 'domain is required (e.g. {"domain":"acme.ai"}).' }, 400);
          }

          const rl = await checkAndIncrementPublicRateLimit(request, env);
          const rlHeaders = {
            'X-RateLimit-Limit': String(rl.limit),
            'X-RateLimit-Remaining': String(rl.remaining),
            'X-RateLimit-Reset': rl.resetAt,
          };
          if (!rl.allowed) {
            return jsonResponse(
              {
                ok: false,
                error: 'RATE_LIMIT_EXCEEDED',
                message: `Daily free GEO quick-check limit (${rl.limit}/day) reached. Resets at ${rl.resetAt}. Need a full B2B GEO Sprint audit? Visit https://useaitools.me/advertise/`,
                rateLimit: { limit: rl.limit, remaining: 0, resetAt: rl.resetAt },
              },
              429,
              rlHeaders,
            );
          }

          const report = await runPublicGeoQuickCheck(domainInput, {
            fetchImpl,
            maxBytes: Math.min(Number(env?.MAX_FETCH_BYTES) || 524288, 262144),
          });
          return jsonResponse(
            {
              ok: true,
              ...report,
              rateLimit: { limit: rl.limit, remaining: rl.remaining, resetAt: rl.resetAt },
            },
            200,
            rlHeaders,
          );
        }

        if (url.pathname.startsWith('/v1/')) {
          const allowed = await isAuthorized(request, env);
          if (!allowed) {
            return jsonResponse({ ok: false, error: 'Unauthorized: valid X-RapidAPI-Proxy-Secret required.' }, 401);
          }
          if (request.method !== 'POST') {
            return jsonResponse({ ok: false, error: 'Method Not Allowed. Use POST with application/json.' }, 405);
          }
        }

        const maxBytes = Number(env?.MAX_FETCH_BYTES) > 0 ? Number(env.MAX_FETCH_BYTES) : 524288;

        if (url.pathname === '/v1/kdp/cover-wrap-spec') {
          const body = await readJsonBody(request);
          return jsonResponse({ ok: true, data: computeCoverWrapSpec(body) });
        }

        if (url.pathname === '/v1/kdp/bleed-gutter-audit') {
          const body = await readJsonBody(request);
          if (body.actualWidthIn === undefined || body.actualHeightIn === undefined) {
            return jsonResponse({ ok: false, error: 'actualWidthIn and actualHeightIn are required.' }, 400);
          }
          return jsonResponse({ ok: true, ...auditPdfBleedAndGutter(body) });
        }

        if (url.pathname === '/v1/kdp/royalty-estimate') {
          const body = await readJsonBody(request);
          if (body.listPriceUsd === undefined) {
            return jsonResponse({ ok: false, error: 'listPriceUsd is required.' }, 400);
          }
          return jsonResponse({ ok: true, data: estimateUsPaperbackRoyalty(body) });
        }

        if (url.pathname === '/v1/geo/audit-url') {
          const body = await readJsonBody(request);
          if (!body.url) {
            return jsonResponse({ ok: false, error: 'url is required.' }, 400);
          }
          const report = await auditSiteGeo(body, { fetchImpl, maxBytes });
          return jsonResponse({ ok: true, ...report });
        }

        if (url.pathname === '/v1/geo/article50-audit') {
          const body = await readJsonBody(request);
          if (!body.url) {
            return jsonResponse({ ok: false, error: 'url is required.' }, 400);
          }
          const report = await auditArticle50Compliance(body, { fetchImpl, maxBytes });
          return jsonResponse({ ok: true, ...report });
        }

        if (url.pathname === '/v1/geo/structured-extract') {
          const body = await readJsonBody(request);
          if (!body.url) {
            return jsonResponse({ ok: false, error: 'url is required.' }, 400);
          }
          const extracted = await extractStructuredSignals(body, { fetchImpl, maxBytes });
          return jsonResponse({ ok: true, ...extracted });
        }

        return jsonResponse({ ok: false, error: 'Not Found' }, 404);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const isClientError =
          /Invalid|Unsupported|must be|required|exceeds|private|Port|not allowed|Missing/i.test(message);
        if (!isClientError) {
          console.error(JSON.stringify({ message: 'request_failed', path: url.pathname, error: message }));
        }
        return jsonResponse({ ok: false, error: message }, isClientError ? 400 : 500);
      }
    },
  };
}

export default createHandler();
