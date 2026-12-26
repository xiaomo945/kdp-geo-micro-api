import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildEmbedSnippets,
  computeSvgEtag,
  escapeXml,
  renderBadgeErrorFallbackSvg,
  renderVerifiedGeoBadgeSvg,
} from '../src/badgeRenderer.mjs';
import { createBadgeFlywheelHandler, detectUseAiToolsBadgeInHtml } from '../src/badgeWorkerRoutes.mjs';
import { buildReceipt241BadgeAddOn } from '../src/receipt241BadgePatch.mjs';
import { createHandler } from '../src/worker.mjs';

const BANNED_TERM_RX = new RegExp(`\\b(${['perm' + 'anent', 'life' + 'time', 'for' + 'ever'].join('|')})\\b|\\u6c38\\u4e45`, 'i');
const FORBIDDEN_DASH_RX = /[\u2014\u2013]/;
const CROSS_DOMAIN_RX = new RegExp(['try' + 'ouraitools', 'shou' + 'you'].join('|'), 'i');

function makeMockValidatePublic() {
  return (rawUrl) => {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Invalid protocol');
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname.startsWith('169.254.')) {
      throw new Error('Private or loopback host blocked');
    }
    return u;
  };
}

function makeMockSafeFetch(routes) {
  return async (url) => {
    const key = String(url);
    const hit = routes[key];
    if (!hit) return { response: new Response('Not Found', { status: 404 }), text: 'Not Found' };
    if (hit.throwErr) throw new Error(hit.throwErr);
    return {
      response: new Response(hit.body || '', { status: hit.status || 200, headers: hit.headers || {} }),
      text: hit.body || '',
    };
  };
}

test('badgeRenderer escapes XML/XSS payloads and renders all 3 styles x 2 themes', () => {
  const xss = '<script>alert("xss")</script>&\'';
  const escaped = escapeXml(xss);
  assert.ok(!escaped.includes('<script>'));
  assert.ok(escaped.includes('&lt;script&gt;'));
  assert.ok(escaped.includes('&quot;'));
  assert.ok(escaped.includes('&#39;'));

  for (const theme of ['dark', 'light']) {
    for (const style of ['pill', 'flat', 'compact']) {
      const svg = renderVerifiedGeoBadgeSvg({
        kind: 'geo',
        score: 92,
        grade: 'A',
        label: xss,
        theme,
        style,
      });
      assert.ok(svg.startsWith('<svg '));
      assert.ok(svg.endsWith('</svg>'));
      assert.ok(!svg.includes('<script>'));
      assert.ok(!BANNED_TERM_RX.test(svg));
      assert.ok(!FORBIDDEN_DASH_RX.test(svg));
      assert.ok(!CROSS_DOMAIN_RX.test(svg));
    }
  }

  const rankSvg = renderVerifiedGeoBadgeSvg({ kind: 'rank', rank: 1, week: '2026-W52', theme: 'dark', style: 'pill' });
  assert.ok(rankSvg.includes('WEEKLY #1'));
  assert.ok(rankSvg.includes('2026-W52'));

  const fb = renderBadgeErrorFallbackSvg({ theme: 'light', style: 'flat' });
  assert.ok(fb.includes('2027 LISTED'));
  assert.notEqual(computeSvgEtag(rankSvg), computeSvgEtag(fb));
});

test('buildEmbedSnippets produces zero-JS compliant HTML, Markdown, JSX, and fallback', () => {
  const embed = buildEmbedSnippets({
    slug: 'promptbench-ai',
    domain: 'promptbench.ai',
    toolName: 'PromptBench AI',
    theme: 'dark',
    style: 'pill',
  });
  assert.equal(embed.badgeUrl, 'https://api.useaitools.me/v1/badge/geo/promptbench.ai.svg?theme=dark&style=pill');
  assert.equal(embed.targetUrl, 'https://useaitools.me/tool/promptbench-ai/');
  assert.ok(embed.snippets.html.includes('<img src='));
  assert.ok(!embed.snippets.html.includes('<script'));
  assert.ok(embed.snippets.markdown.startsWith('[!['));
  assert.ok(embed.snippets.jsx.includes('height={44}'));
  assert.ok(!BANNED_TERM_RX.test(JSON.stringify(embed)));
  assert.ok(!CROSS_DOMAIN_RX.test(JSON.stringify(embed)));
});

test('GET /v1/badge/geo/:domain.svg caches in memory KV, supports 304 ETag, and falls back on error', async () => {
  let scanCalls = 0;
  const handler = createBadgeFlywheelHandler({
    runPublicGeoQuickCheck: async (domain) => {
      scanCalls++;
      if (domain === 'timeout.example.com') throw new Error('AbortError');
      return { score: 85, grade: 'B', checks: { llmsFullTxt: { present: true } } };
    },
    validatePublicTargetUrl: makeMockValidatePublic(),
  });

  const req1 = new Request('https://api.useaitools.me/v1/badge/geo/acme.ai.svg?theme=dark&style=pill');
  const res1 = await handler(req1, {});
  assert.equal(res1.status, 200);
  assert.equal(res1.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.equal(res1.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(res1.headers.get('content-security-policy').includes('sandbox'));
  assert.equal(res1.headers.get('x-badge-status'), 'live-scan');
  const body1 = await res1.text();
  assert.ok(body1.includes('85/100'));
  const etag = res1.headers.get('etag');

  // Second request MUST hit cache (scanCalls stays 1)
  const req2 = new Request('https://api.useaitools.me/v1/badge/geo/acme.ai.svg?theme=dark&style=pill', {
    headers: { 'If-None-Match': etag },
  });
  const res2 = await handler(req2, {});
  assert.equal(res2.status, 304);
  assert.equal(scanCalls, 1);

  // Target error returns valid HTTP 200 fallback SVG (never breaks founder homepage)
  const resErr = await handler(new Request('https://api.useaitools.me/v1/badge/geo/timeout.example.com.svg'), {});
  assert.equal(resErr.status, 200);
  assert.equal(resErr.headers.get('x-badge-status'), 'error-fallback');
  const errSvg = await resErr.text();
  assert.ok(errSvg.startsWith('<svg '));

  // Malformed percent-encoding never triggers HTTP 500
  const resMalformedGeo = await handler(new Request('https://api.useaitools.me/v1/badge/geo/%E0%A4%A.svg'), {});
  assert.equal(resMalformedGeo.status, 200);
  assert.equal(resMalformedGeo.headers.get('x-badge-status'), 'invalid-domain');
  const resMalformedTool = await handler(new Request('https://api.useaitools.me/v1/badge/tool/%ZZ.svg'), {});
  assert.equal(resMalformedTool.status, 200);
  assert.equal(resMalformedTool.headers.get('x-badge-status'), 'invalid-slug');
});

test('POST /v1/badge/verify-backlink detects real badge, blocks SSRF, and awards leaderboard bonus', async () => {
  const routes = {
    'https://goodsaas.ai/': {
      status: 200,
      body: '<footer><a href="https://useaitools.me/tool/goodsaas/" rel="noopener"><img src="https://api.useaitools.me/v1/badge/geo/goodsaas.ai.svg"></a></footer>',
    },
    'https://nobadge.ai/': {
      status: 200,
      body: '<footer>Mentioning useaitools.me in plain text is not a real link.</footer>',
    },
  };
  const handler = createBadgeFlywheelHandler({
    safeFetch: makeMockSafeFetch(routes),
    validatePublicTargetUrl: makeMockValidatePublic(),
    isAdminAuthorized: async (req) => req.headers.get('authorization') === 'Bearer admin-ok',
  });

  // Seed tool on leaderboard
  const seedRes = await handler(
    new Request('https://api.useaitools.me/v1/admin/leaderboard/upsert', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-ok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'goodsaas',
        name: 'GoodSaaS AI',
        domain: 'goodsaas.ai',
        geoScore: 80,
        hasLlmsFullTxt: true,
        badgeVerified: false,
      }),
    }),
    {},
  );
  assert.equal(seedRes.status, 200);

  // SSRF check blocked
  const ssrfRes = await handler(
    new Request('https://api.useaitools.me/v1/badge/verify-backlink', {
      method: 'POST',
      body: JSON.stringify({ pageUrl: 'http://127.0.0.1/admin', domain: 'goodsaas.ai' }),
    }),
    {},
  );
  assert.equal(ssrfRes.status, 400);

  // Plain text without anchor/img fails verification
  const noBadgeRes = await handler(
    new Request('https://api.useaitools.me/v1/badge/verify-backlink', {
      method: 'POST',
      body: JSON.stringify({ pageUrl: 'https://nobadge.ai/', domain: 'nobadge.ai' }),
    }),
    {},
  );
  const noBadgeJson = await noBadgeRes.json();
  assert.equal(noBadgeJson.verified, false);

  // Real anchor + SVG badge passes & upgrades leaderboard
  const goodRes = await handler(
    new Request('https://api.useaitools.me/v1/badge/verify-backlink', {
      method: 'POST',
      body: JSON.stringify({ pageUrl: 'https://goodsaas.ai/', domain: 'goodsaas.ai', slug: 'goodsaas' }),
    }),
    {},
  );
  const goodJson = await goodRes.json();
  assert.equal(goodJson.verified, true);
  assert.equal(goodJson.isDofollowAnchor, true);
  assert.equal(goodJson.foundSvgBadge, true);

  const detNf = detectUseAiToolsBadgeInHtml('<a href="https://useaitools.me/" rel="nofollow noopener">x</a>');
  assert.equal(detNf.isDofollowAnchor, false);

  const lbRes = await handler(new Request('https://api.useaitools.me/v1/leaderboard/weekly'), {});
  const lbJson = await lbRes.json();
  assert.equal(lbJson.organic[0].badgeVerified, true);
  assert.equal(lbJson.organic[0].organicScore, 80 + 25 + 15);
});

test('Weekly leaderboard enforces vote dedupe and separates sponsored spotlights from organic rank', async () => {
  const handler = createBadgeFlywheelHandler({
    isAdminAuthorized: async (req) => req.headers.get('authorization') === 'Bearer admin-ok',
  });

  await handler(
    new Request('https://api.useaitools.me/v1/admin/leaderboard/upsert', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-ok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        week: '2026-W52',
        items: [
          { slug: 'alpha-ai', name: 'Alpha AI', domain: 'alpha.ai', geoScore: 90, upvotes: 5, hasToolPage: true },
          { slug: 'beta-ai', name: 'Beta AI', domain: 'beta.ai', geoScore: 95, upvotes: 2, hasToolPage: false },
          { slug: 'sponsor-co', name: 'Sponsor Co', domain: 'sponsor.co', geoScore: 60, sponsored: true },
        ],
      }),
    }),
    {},
  );

  const lb1 = await (await handler(new Request('https://api.useaitools.me/v1/leaderboard/weekly?week=2026-W52'), {})).json();
  assert.equal(lb1.organic.length, 2);
  assert.equal(lb1.sponsored.length, 1);
  assert.equal(lb1.organic[0].slug, 'alpha-ai');
  assert.equal(lb1.organic[0].hasToolPage, true);
  assert.equal(lb1.organic[1].slug, 'beta-ai');
  assert.equal(lb1.organic[1].hasToolPage, false);
  assert.equal(lb1.sponsored[0].sponsored, true);
  assert.equal(lb1.sponsored[0].hasToolPage, true);

  // Vote once succeeds; duplicate vote returns 409
  const v1 = await handler(
    new Request('https://api.useaitools.me/v1/leaderboard/vote', {
      method: 'POST',
      headers: { 'cf-connecting-ip': '203.0.113.10', 'user-agent': 'TestBrowser/1.0' },
      body: JSON.stringify({ week: '2026-W52', slug: 'beta-ai' }),
    }),
    {},
  );
  assert.equal(v1.status, 200);
  const v2 = await handler(
    new Request('https://api.useaitools.me/v1/leaderboard/vote', {
      method: 'POST',
      headers: { 'cf-connecting-ip': '203.0.113.10', 'user-agent': 'TestBrowser/1.0' },
      body: JSON.stringify({ week: '2026-W52', slug: 'beta-ai' }),
    }),
    {},
  );
  assert.equal(v2.status, 409);

  // After beta-ai gets 1 upvote (95 + 3*2 = 101), beta-ai overtakes alpha-ai (90 + 5*2 = 100) for #1
  const betaRankSvg = await (
    await handler(new Request('https://api.useaitools.me/v1/badge/rank/2026-W52/beta-ai.svg'), {})
  ).text();
  assert.ok(betaRankSvg.includes('WEEKLY #1'));

  const alphaRankSvg = await (
    await handler(new Request('https://api.useaitools.me/v1/badge/rank/2026-W52/alpha-ai.svg'), {})
  ).text();
  assert.ok(alphaRankSvg.includes('WEEKLY #2'));
});

test('POST /v1/claim/verify-badge and #241 receipt add-on obey compliance rules', async () => {
  const handler = createBadgeFlywheelHandler({
    safeFetch: makeMockSafeFetch({
      'https://mytool.ai/': {
        status: 200,
        body: '<a href="https://useaitools.me/tool/mytool/">Verified</a>',
      },
    }),
    validatePublicTargetUrl: makeMockValidatePublic(),
  });

  const claimBadge = await (
    await handler(
      new Request('https://api.useaitools.me/v1/claim/verify-badge', {
        method: 'POST',
        body: JSON.stringify({ slug: 'mytool', domain: 'mytool.ai', pageUrl: 'https://mytool.ai/' }),
      }),
      {},
    )
  ).json();
  assert.equal(claimBadge.claimed, true);
  assert.equal(claimBadge.method, 'live_badge');

  const claimEmail = await (
    await handler(
      new Request('https://api.useaitools.me/v1/claim/verify-badge', {
        method: 'POST',
        body: JSON.stringify({ slug: 'mytool', domain: 'mytool.ai', workEmail: 'founder@mytool.ai' }),
      }),
      {},
    )
  ).json();
  assert.equal(claimEmail.claimed, false);
  assert.equal(claimEmail.requiresEmailConfirm, true);

  const receipt = buildReceipt241BadgeAddOn({
    domain: 'mytool.ai',
    leadId: 'GEO-20261225-ABC123',
    liveAudit: { score: 67, grade: 'C' },
  });
  assert.ok(receipt.textBlock.includes('https://api.useaitools.me/v1/badge/geo/mytool.ai.svg'));
  assert.ok(receipt.htmlBlock.includes('67/100 (Grade C)'));
  assert.ok(!BANNED_TERM_RX.test(receipt.textBlock));
  assert.ok(!BANNED_TERM_RX.test(receipt.htmlBlock));
  assert.ok(!FORBIDDEN_DASH_RX.test(receipt.textBlock));
  assert.ok(!FORBIDDEN_DASH_RX.test(receipt.htmlBlock));
  assert.ok(!CROSS_DOMAIN_RX.test(receipt.textBlock));
  assert.ok(!CROSS_DOMAIN_RX.test(receipt.htmlBlock));
});

test('worker.mjs mounts public badge & leaderboard routes ahead of RapidAPI auth and includes HTML badge in founder Resend receipt', async () => {
  const sent = [];
  const worker = createHandler({
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u === 'https://api.resend.com/emails') {
        sent.push(JSON.parse(init.body));
        return new Response('{"id":"email_ok"}', { status: 200 });
      }
      if (u.startsWith('https://badgecheck.ai')) {
        return new Response('<html><head><title>BadgeCheck</title></head><body><h1>$29/mo</h1></body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      return new Response('Not Found', { status: 404 });
    },
  });
  const env = {
    ALLOW_UNAUTHENTICATED_DEMO: 'false',
    RAPIDAPI_PROXY_SECRET: 'strict-rapidapi-secret',
    LEAD_ADMIN_TOKEN: 'admin-lb-secret',
    RESEND_API_KEY: 're_test_key',
  };

  // Public SVG badge & weekly leaderboard work WITHOUT RapidAPI secret (never 401!)
  const svgRes = await worker.fetch(new Request('https://api.useaitools.me/v1/badge/geo/badgecheck.ai.svg'), env);
  assert.equal(svgRes.status, 200);
  assert.equal(svgRes.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.equal(svgRes.headers.get('access-control-allow-origin'), '*');

  const lbRes = await worker.fetch(new Request('https://api.useaitools.me/v1/leaderboard/weekly'), env);
  assert.equal(lbRes.status, 200);

  // Admin upsert stays fail-closed (401 without token, 200 with LEAD_ADMIN_TOKEN)
  const unauthUpsert = await worker.fetch(
    new Request('https://api.useaitools.me/v1/admin/leaderboard/upsert', { method: 'POST', body: '{}' }),
    env,
  );
  assert.equal(unauthUpsert.status, 401);

  // /submit/ founder receipt includes BOTH text & html with dynamic SVG badge
  const subRes = await worker.fetch(
    new Request('https://api.useaitools.me/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.201' },
      body: JSON.stringify({ workEmail: 'founder@badgecheck.ai', domain: 'badgecheck.ai', packageTier: 'custom', sourcePage: '/submit/' }),
    }),
    env,
  );
  assert.equal(subRes.status, 201);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes('https://api.useaitools.me/v1/badge/geo/badgecheck.ai.svg'));
  assert.ok(sent[0].html && sent[0].html.includes('https://api.useaitools.me/v1/badge/geo/badgecheck.ai.svg'));
  assert.equal(BANNED_TERM_RX.test(sent[0].html), false);
  assert.equal(FORBIDDEN_DASH_RX.test(sent[0].html), false);
  assert.equal(CROSS_DOMAIN_RX.test(sent[0].html), false);
});
