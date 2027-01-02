import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runApifyActor } from '../apify/main.mjs';
import { OPENAPI_YAML } from '../src/openapiSpec.mjs';
import { createHandler } from '../src/worker.mjs';

function makeMockFetch(routes) {
  return async (url) => {
    const key = String(url);
    if (!routes[key]) {
      return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
    }
    const spec = routes[key];
    return new Response(spec.body || '', {
      status: spec.status || 200,
      headers: spec.headers || {},
    });
  };
}

test('GET /health and /openapi.yaml match repo openapi.yaml exactly', async () => {
  const worker = createHandler();
  const resHealth = await worker.fetch(new Request('https://api.example.com/health'), {
    ALLOW_UNAUTHENTICATED_DEMO: 'true',
  });
  assert.equal(resHealth.status, 200);
  const hJson = await resHealth.json();
  assert.equal(hJson.ok, true);
  assert.ok(hJson.endpoints.includes('POST /v1/geo/audit-url'));
  assert.ok(hJson.endpoints.includes('POST /v1/geo/article50-audit'));
  assert.equal(hJson.endpoints.some((e) => e.includes('/v1/admin/')), false);

  const resYaml = await worker.fetch(new Request('https://api.example.com/openapi.yaml'));
  assert.equal(resYaml.status, 200);
  const servedYaml = (await resYaml.text()).trim();
  const diskYaml = fs.readFileSync(path.resolve('openapi.yaml'), 'utf8').trim();
  assert.equal(servedYaml, OPENAPI_YAML.trim());
  assert.equal(servedYaml, diskYaml);
});

test('POST KDP routes return deterministic wrap specs, bleed audit verdicts, and royalties', async () => {
  const worker = createHandler();
  const env = { ALLOW_UNAUTHENTICATED_DEMO: 'true' };

  const specRes = await worker.fetch(
    new Request('https://api.example.com/v1/kdp/cover-wrap-spec', {
      method: 'POST',
      body: JSON.stringify({ trim: '6x9', pages: 200, paper: 'cream', interiorBleed: true }),
    }),
    env
  );
  assert.equal(specRes.status, 200);
  const specJson = await specRes.json();
  assert.equal(specJson.data.spine_in, 0.5);
  assert.deepEqual(specJson.data.cover_wrap_px_300dpi, { width: 3825, height: 2775 });

  const auditRes = await worker.fetch(
    new Request('https://api.example.com/v1/kdp/bleed-gutter-audit', {
      method: 'POST',
      body: JSON.stringify({
        actualWidthIn: 6.0,
        actualHeightIn: 9.0,
        trim: '6x9',
        pages: 200,
        interiorBleed: true,
        insideMarginIn: 0.375,
      }),
    }),
    env
  );
  assert.equal(auditRes.status, 200);
  const auditJson = await auditRes.json();
  assert.equal(auditJson.verdict, 'FAIL');
  assert.equal(auditJson.issues.length, 2);

  const royalRes = await worker.fetch(
    new Request('https://api.example.com/v1/kdp/royalty-estimate', {
      method: 'POST',
      body: JSON.stringify({ trim: '6x9', pages: 200, paper: 'cream', listPriceUsd: 14.99 }),
    }),
    env
  );
  assert.equal(royalRes.status, 200);
  const royalJson = await royalRes.json();
  assert.equal(royalJson.data.print_cost_usd, 3.4);
  assert.equal(royalJson.data.royalty_60pct_usd, 5.59);
});

test('POST /v1/geo/audit-url scores high on compliant sites and catches bot/CSP/llms issues', async () => {
  const goodFetch = makeMockFetch({
    'https://good.example.com/': {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
      body: `<html><head><link rel="canonical" href="https://good.example.com/"><script type="application/ld+json">{"@type":"SoftwareApplication"}</script></head><body>ca-pub-2700548653982928</body></html>`,
    },
    'https://good.example.com/llms.txt': {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
      body: '# Good Site\n\n- [Home](https://good.example.com/)\n- [Tools](https://good.example.com/tools/)\n- [Submit](https://good.example.com/submit/)\n',
    },
    'https://good.example.com/robots.txt': {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
      body: 'User-agent: *\nAllow: /\n',
    },
  });

  const goodWorker = createHandler({ fetchImpl: goodFetch });
  const env = { ALLOW_UNAUTHENTICATED_DEMO: 'true' };

  const resGood = await goodWorker.fetch(
    new Request('https://api.example.com/v1/geo/audit-url', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://good.example.com/' }),
    }),
    env
  );
  assert.equal(resGood.status, 200);
  const goodJson = await resGood.json();
  assert.equal(goodJson.score, 100);
  assert.equal(goodJson.htmlSignals.detectedAdsenseTag, true);
  assert.equal(goodJson.llmsTxt.linkCount, 3);

  const badFetch = makeMockFetch({
    'https://bad.example.com/': {
      status: 200,
      headers: {
        'Content-Type': 'text/html',
        'Content-Security-Policy': "script-src 'self'",
      },
      body: '<html><head></head><body>No schema</body></html>',
    },
    'https://bad.example.com/robots.txt': {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
      body: 'User-agent: GPTBot\nDisallow: /\n',
    },
  });
  const badWorker = createHandler({ fetchImpl: badFetch });
  const resBad = await badWorker.fetch(
    new Request('https://api.example.com/v1/geo/audit-url', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://bad.example.com/' }),
    }),
    env
  );
  assert.equal(resBad.status, 200);
  const badJson = await resBad.json();
  assert.equal(badJson.score, 20);
  assert.equal(badJson.robotsTxt.allowsGPTBot, false);
  assert.equal(badJson.htmlSignals.hasBlockingCspHeader, true);
  assert.equal(badJson.llmsTxt.present, false);
});

test('SSRF protection blocks loopback, metadata IP, non-HTTP protocols, private redirects, and oversized streams', async () => {
  const redirectFetch = async (url) => {
    if (String(url).startsWith('https://redir.example.com/')) {
      return new Response('', {
        status: 302,
        headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
      });
    }
    return new Response('ok', { status: 200 });
  };
  const worker = createHandler({ fetchImpl: redirectFetch });
  const env = { ALLOW_UNAUTHENTICATED_DEMO: 'true', MAX_FETCH_BYTES: '64' };

  for (const blocked of [
    'http://127.0.0.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1:8080/',
    'http://[::1]/',
    'file:///etc/passwd',
    'https://redir.example.com/',
  ]) {
    const res = await worker.fetch(
      new Request('https://api.example.com/v1/geo/audit-url', {
        method: 'POST',
        body: JSON.stringify({ url: blocked }),
      }),
      env
    );
    assert.equal(res.status, 400, `Expected 400 for ${blocked}, got ${res.status}`);
  }

  // Test bounded streaming cap
  const bigStreamWorker = createHandler({
    fetchImpl: async () => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('<html>' + 'A'.repeat(256) + '</html>'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/html' } });
    },
  });
  const bigRes = await bigStreamWorker.fetch(
    new Request('https://api.example.com/v1/geo/audit-url', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://big.example.com/', checkLlmsTxt: false, checkRobots: false }),
    }),
    { ALLOW_UNAUTHENTICATED_DEMO: 'true', MAX_FETCH_BYTES: '64' }
  );
  assert.equal(bigRes.status, 200);
  const bigJson = await bigRes.json();
  assert.equal(bigJson.truncatedHtml, true);
});

test('RapidAPI shared secret enforcement uses constant-time comparison and blocks unauthorized requests', async () => {
  const worker = createHandler();
  const env = { RAPIDAPI_PROXY_SECRET: 'super-secret-token-xyz' };

  const resNoHdr = await worker.fetch(
    new Request('https://api.example.com/v1/kdp/cover-wrap-spec', {
      method: 'POST',
      body: JSON.stringify({ pages: 200 }),
    }),
    env
  );
  assert.equal(resNoHdr.status, 401);

  const resWrong = await worker.fetch(
    new Request('https://api.example.com/v1/kdp/cover-wrap-spec', {
      method: 'POST',
      headers: { 'X-RapidAPI-Proxy-Secret': 'wrong-token' },
      body: JSON.stringify({ pages: 200 }),
    }),
    env
  );
  assert.equal(resWrong.status, 401);

  const resRight = await worker.fetch(
    new Request('https://api.example.com/v1/kdp/cover-wrap-spec', {
      method: 'POST',
      headers: { 'X-RapidAPI-Proxy-Secret': 'super-secret-token-xyz' },
      body: JSON.stringify({ pages: 200 }),
    }),
    env
  );
  assert.equal(resRight.status, 200);

  // Fail-closed checks when demo mode is disabled or secret is empty whitespace
  const resFailClosed = await worker.fetch(
    new Request('https://api.example.com/v1/kdp/cover-wrap-spec', {
      method: 'POST',
      body: JSON.stringify({ pages: 200 }),
    }),
    { ALLOW_UNAUTHENTICATED_DEMO: 'false', RAPIDAPI_PROXY_SECRET: '   ' }
  );
  assert.equal(resFailClosed.status, 401);
});

test('Apify Actor runner writes clean dataset output locally', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdp-geo-apify-'));
  const rows = await runApifyActor({
    input: { mode: 'kdp_preflight', kdpJobs: [{ trim: '6x9', pages: 200, paper: 'cream', listPriceUsd: 14.99 }] },
    storageDir: tmpDir,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].spec.spine_in, 0.5);
  assert.equal(rows[0].royalty.royalty_60pct_usd, 5.59);
  assert.ok(fs.existsSync(path.join(tmpDir, 'datasets', 'default', '000000001.json')));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('POST /v1/geo/article50-audit and Apify article50_audit/geo_audit modes evaluate EU AI Act Article 50 readiness', async () => {
  const fetchStub = makeMockFetch({
    'https://ai.example.com/': {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
      body: `<!doctype html><html><head>
        <link rel="canonical" href="https://ai.example.com/">
        <meta name="ai-disclosure" content="assisted" />
        <meta name="ai-provenance-standard" content="eu-ai-act-article-50;iptc-trainedAlgorithmicMedia" />
        <script type="application/ld+json">{"@type":"WebPage","digitalSourceType":"http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"}</script>
      </head><body>
        <aside class="uat-ai-disclosure" data-article-50="true">AI-Assisted Content</aside>
      </body></html>`,
    },
    'https://plain.example.com/': {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
      body: '<html><head></head><body>Plain HTML without AI provenance signals</body></html>',
    },
  });

  const worker = createHandler({ fetchImpl: fetchStub });
  const env = { ALLOW_UNAUTHENTICATED_DEMO: 'true' };

  const resCompliant = await worker.fetch(
    new Request('https://api.example.com/v1/geo/article50-audit', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://ai.example.com/' }),
    }),
    env
  );
  assert.equal(resCompliant.status, 200);
  const compliantJson = await resCompliant.json();
  assert.equal(compliantJson.score, 100);
  assert.equal(compliantJson.verdict, 'PASS');
  assert.equal(compliantJson.article50.detected, true);
  assert.equal(compliantJson.article50.metaDisclosure, 'assisted');
  assert.equal(compliantJson.article50.domDisclosure, true);
  assert.equal(compliantJson.article50.iptcTrainedAlgorithmicMedia, true);

  const resMissing = await worker.fetch(
    new Request('https://api.example.com/v1/geo/article50-audit', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://plain.example.com/' }),
    }),
    env
  );
  assert.equal(resMissing.status, 200);
  const missingJson = await resMissing.json();
  assert.equal(missingJson.score, 20);
  assert.equal(missingJson.verdict, 'MISSING');
  assert.equal(missingJson.article50.detected, false);

  const resBlocked = await worker.fetch(
    new Request('https://api.example.com/v1/geo/article50-audit', {
      method: 'POST',
      body: JSON.stringify({ url: 'http://127.0.0.1/' }),
    }),
    env
  );
  assert.equal(resBlocked.status, 400);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdp-article50-apify-'));
  const rows = await runApifyActor({
    input: {
      mode: 'article50_audit',
      maxUrls: 1,
      startUrls: [{ url: 'https://ai.example.com/' }, { url: 'https://plain.example.com/' }],
    },
    storageDir: tmpDir,
    fetchImpl: fetchStub,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].verdict, 'PASS');
  assert.equal(rows[0].article50Detected, true);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('POST /v1/geo/structured-extract and Apify PPE billing + eventChargeLimitReached guard', async () => {
  const fetchStub = makeMockFetch({
    'https://docs.example.com/guide': {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
      body: `<!doctype html><html lang="en"><head>
        <title>B2B GEO Indexing Guide</title>
        <meta name="description" content="Complete technical breakdown for AI search readiness." />
        <meta property="og:title" content="B2B GEO Guide OG" />
        <link rel="canonical" href="https://docs.example.com/guide" />
        <script type="application/ld+json">{"@type":"TechArticle","name":"GEO Guide"}</script>
      </head><body>
        <h1>GEO Indexing Playbook</h1>
        <h2>Step 1: Add llms.txt</h2>
      </body></html>`,
    },
    'https://docs.example.com/second': {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
      body: '<html><head><title>Second Page</title></head><body><h1>Second</h1></body></html>',
    },
  });

  const worker = createHandler({ fetchImpl: fetchStub });
  const env = { ALLOW_UNAUTHENTICATED_DEMO: 'true' };
  const extRes = await worker.fetch(
    new Request('https://api.example.com/v1/geo/structured-extract', {
      method: 'POST',
      body: JSON.stringify({ url: 'https://docs.example.com/guide' }),
    }),
    env
  );
  assert.equal(extRes.status, 200);
  const extJson = await extRes.json();
  assert.equal(extJson.title, 'B2B GEO Indexing Guide');
  assert.equal(extJson.openGraph.title, 'B2B GEO Guide OG');
  assert.deepEqual(extJson.headings.h1, ['GEO Indexing Playbook']);
  assert.deepEqual(extJson.jsonLdTypes, ['TechArticle']);

  // Verify Actor.charge calls & budget limit early stop
  const charged = [];
  const pushed = [];
  const stubSdk = {
    async init() {},
    async charge({ eventName, count }) {
      charged.push({ eventName, count });
      return { eventChargeLimitReached: eventName === 'structured-extract' && charged.length >= 3 };
    },
    async pushData(items) { pushed.push(...items); },
    async setValue() {},
    async exit() {},
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kdp-ppe-test-'));
  const rows = await runApifyActor({
    input: {
      mode: 'structured_extract',
      startUrls: [
        { url: 'https://docs.example.com/guide' },
        { url: 'https://docs.example.com/second' },
        { url: 'https://docs.example.com/guide' },
      ],
    },
    storageDir: tmpDir,
    fetchImpl: fetchStub,
    actorSdk: stubSdk,
  });

  assert.equal(rows.length, 1);
  assert.equal(pushed.length, 1);
  assert.deepEqual(charged.map((c) => c.eventName), ['actor-start', 'structured-extract', 'structured-extract']);
  const ppeSummary = JSON.parse(fs.readFileSync(path.join(tmpDir, 'key_value_stores', 'default', 'PPE_SUMMARY.json'), 'utf8'));
  assert.equal(ppeSummary.pricingModel, 'PAY_PER_EVENT');
  assert.equal(ppeSummary.haltedByChargeLimit, true);
  assert.ok(ppeSummary.totalEstimatedUsd > 0);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('POST & GET /v1/public/geo-quick-check runs 5 real GEO checks with Soft-404 detection and 10/day IP limit', async () => {
  const routes = {
    'https://acme.ai/': {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
      body: `<!doctype html><html><head>
        <script type="application/ld+json">{"@graph":[{"@type":"Organization","name":"Acme"},{"@type":"SoftwareApplication","name":"Acme AI","offers":{"@type":"Offer","price":"49","priceCurrency":"USD"}}]}</script>
      </head><body><h1>Acme AI</h1></body></html>`,
    },
    'https://acme.ai/robots.txt': {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
      body: 'User-agent: *\nAllow: /\nUser-agent: GPTBot\nAllow: /\nUser-agent: OAI-SearchBot\nAllow: /\nUser-agent: PerplexityBot\nAllow: /',
    },
    'https://acme.ai/llms.txt': {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
      body: '# Acme AI\n- [Docs](https://acme.ai/docs)\n- [Pricing](https://acme.ai/pricing)\n- [API](https://acme.ai/api)\n',
    },
    'https://acme.ai/llms-full.txt': {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
      body: '<!doctype html><html><body>404 Page Not Found SPA Fallback</body></html>',
    },
    'https://acme.ai/pricing': {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
      body: '<html><body><h1>Pricing</h1><p>Starter $49/mo · Team $149/month</p></body></html>',
    },
  };
  const fetchStub = async (url) => {
    const hit = routes[String(url)];
    if (!hit) return new Response('Not Found', { status: 404 });
    return new Response(hit.body, { status: hit.status, headers: hit.headers });
  };

  const kvStore = new Map();
  const mockKv = {
    async get(k) { return kvStore.has(k) ? kvStore.get(k) : null; },
    async put(k, v) { kvStore.set(k, String(v)); },
  };
  const env = {
    ALLOW_UNAUTHENTICATED_DEMO: 'false',
    PUBLIC_GEO_DAILY_LIMIT: '2',
    RATE_LIMIT_KV: mockKv,
  };

  const worker = createHandler({ fetchImpl: fetchStub });

  // 1. POST without RapidAPI secret succeeds publicly with CORS + 5 checks
  const r1 = await worker.fetch(
    new Request('https://api.example.com/v1/public/geo-quick-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.42' },
      body: JSON.stringify({ domain: 'acme.ai' }),
    }),
    env,
  );
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(r1.headers.get('X-RateLimit-Remaining'), '1');
  const b1 = await r1.json();
  assert.equal(b1.ok, true);
  assert.equal(b1.domain, 'acme.ai');
  assert.equal(b1.checks.robotsTxt.status, 'pass');
  assert.equal(b1.checks.llmsTxt.status, 'pass');
  assert.equal(b1.checks.llmsTxt.soft404, false);
  assert.equal(b1.checks.llmsFullTxt.status, 'fail');
  assert.equal(b1.checks.llmsFullTxt.soft404, true);
  assert.equal(b1.checks.jsonLdGraph.status, 'pass');
  assert.equal(b1.checks.jsonLdGraph.hasGraph, true);
  assert.equal(b1.checks.pricingSsr.status, 'pass');
  assert.equal(b1.score, 80);

  // 2. GET ?domain=acme.ai uses 2nd quota slot
  const r2 = await worker.fetch(
    new Request('https://api.example.com/v1/public/geo-quick-check?domain=acme.ai', {
      method: 'GET',
      headers: { 'cf-connecting-ip': '198.51.100.42' },
    }),
    env,
  );
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('X-RateLimit-Remaining'), '0');

  // 3. 3rd request same IP returns 429 RATE_LIMIT_EXCEEDED
  const r3 = await worker.fetch(
    new Request('https://api.example.com/v1/public/geo-quick-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.42' },
      body: JSON.stringify({ domain: 'acme.ai' }),
    }),
    env,
  );
  assert.equal(r3.status, 429);
  assert.equal((await r3.json()).error, 'RATE_LIMIT_EXCEEDED');

  // 4. SSRF private IP still blocked
  const rSsrf = await worker.fetch(
    new Request('https://api.example.com/v1/public/geo-quick-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.99' },
      body: JSON.stringify({ domain: '127.0.0.1' }),
    }),
    env,
  );
  assert.equal(rSsrf.status, 400);
});

test('POST /v1/public/geo-sprint-lead & /v1/public/geo-lead validate, persist to KV, rate-limit, and support authenticated admin export', async () => {
  const kvStore = new Map();
  const mockKv = {
    async get(k) { return kvStore.has(k) ? kvStore.get(k) : null; },
    async put(k, v) { kvStore.set(k, String(v)); },
  };
  const env = {
    ALLOW_UNAUTHENTICATED_DEMO: 'false',
    PUBLIC_LEAD_HOURLY_LIMIT: '2',
    LEAD_ADMIN_TOKEN: 'admin-export-secret-999',
    RATE_LIMIT_KV: mockKv,
  };
  const worker = createHandler();

  // 1. Valid booking on /v1/public/geo-sprint-lead returns 201 + leadId
  const res1 = await worker.fetch(
    new Request('https://api.example.com/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.55' },
      body: JSON.stringify({
        workEmail: 'CTO@Acme.AI',
        domain: 'https://acme.ai/pricing',
        packageTier: 'geo_sprint_1500',
        billingPref: 'corporate_card_link',
        note: 'Target launch before Jan 15',
        sourcePage: '/advertise/',
        auditSummary: { score: 40, grade: 'D', passedCount: 2, failedCount: 3, gaps: ['Missing llms.txt'] },
      }),
    }),
    env,
  );
  assert.equal(res1.status, 201);
  assert.equal(res1.headers.get('Access-Control-Allow-Origin'), '*');
  const b1 = await res1.json();
  assert.equal(b1.ok, true);
  assert.match(b1.leadId, /^GEO-\d{8}-[A-F0-9]{6}$/);
  assert.equal(b1.sla, '24h');

  // 2. Alias /v1/public/geo-lead succeeds and consumes 2nd hourly slot
  const res2 = await worker.fetch(
    new Request('https://api.example.com/v1/public/geo-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.55' },
      body: JSON.stringify({
        workEmail: 'growth@beta.io',
        domain: 'beta.io',
        packageTier: 'featured_199',
        billingPref: 'corporate_bank_invoice',
      }),
    }),
    env,
  );
  assert.equal(res2.status, 201);
  assert.equal(res2.headers.get('X-RateLimit-Remaining'), '0');

  // 3. 3rd request from same IP hits 429 RATE_LIMIT_EXCEEDED
  const res3 = await worker.fetch(
    new Request('https://api.example.com/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.55' },
      body: JSON.stringify({ workEmail: 'spam@beta.io', domain: 'beta.io' }),
    }),
    env,
  );
  assert.equal(res3.status, 429);

  // 4. Invalid email returns 400
  const resBad = await worker.fetch(
    new Request('https://api.example.com/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.77' },
      body: JSON.stringify({ workEmail: 'not-an-email', domain: 'acme.ai' }),
    }),
    env,
  );
  assert.equal(resBad.status, 400);

  // 5. Admin export is fail-closed without token, succeeds with Bearer token
  const resUnauth = await worker.fetch(new Request('https://api.example.com/v1/admin/geo-sprint-leads'), env);
  assert.equal(resUnauth.status, 401);

  const resList = await worker.fetch(
    new Request('https://api.example.com/v1/admin/geo-sprint-leads', {
      headers: { Authorization: 'Bearer admin-export-secret-999' },
    }),
    env,
  );
  assert.equal(resList.status, 200);
  const listData = await resList.json();
  assert.equal(listData.count, 2);
  assert.equal(listData.leads[1].leadId, b1.leadId);
  assert.equal(listData.leads[1].domain, 'acme.ai');
  assert.equal(listData.leads[1].workEmail, 'cto@acme.ai');

  // 6. Admin single lead fetch returns full auditSummary
  const resItem = await worker.fetch(
    new Request(`https://api.example.com/v1/admin/geo-sprint-leads?leadId=${b1.leadId}`, {
      headers: { Authorization: 'Bearer admin-export-secret-999' },
    }),
    env,
  );
  assert.equal(resItem.status, 200);
  const itemData = await resItem.json();
  assert.equal(itemData.lead.auditSummary.score, 40);
  assert.equal(itemData.lead.note, 'Target launch before Jan 15');

  // 7. Paid OTO upgrade ($49/$199) matching prior workEmail or OrigRef bypasses standard hourly 429
  const otoRes = await worker.fetch(
    new Request('https://api.example.com/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.55' },
      body: JSON.stringify({
        workEmail: 'CTO@Acme.AI',
        domain: 'acme.ai',
        packageTier: 'featured_199',
        note: `1-Click OTO upgrade OrigRef: ${b1.leadId}`,
        sourcePage: '/submit/',
      }),
    }),
    env,
  );
  assert.equal(otoRes.status, 201);

  // 8. Instant lead alert hook + 5s founder Resend receipt + liveAudit + Track A RevOps ingest
  const alertCalls = [];
  const alertWorker = createHandler({
    fetchImpl: async (url, init) => {
      const u = String(url);
      alertCalls.push({ url: u, method: init?.method, headers: init?.headers, body: init?.body });
      if (u === 'https://newai.io/') {
        return new Response('', { status: 308, headers: { Location: 'https://www.newai.io/' } });
      }
      if (u === 'https://www.newai.io/') {
        return new Response('<html><head><title>NewAI</title></head><body><h1>NewAI Platform</h1></body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      if (u === 'https://newai.io/llms.txt' || u === 'https://newai.io/llms-full.txt' || u === 'https://newai.io/robots.txt') {
        return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
      }
      return new Response('{"id":"ok"}', { status: 200 });
    },
  });
  const alertRes = await alertWorker.fetch(
    new Request('https://api.example.com/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.88' },
      body: JSON.stringify({
        workEmail: 'buyer@newai.io',
        domain: 'newai.io',
        packageTier: 'custom',
        sourcePage: '/submit/',
      }),
    }),
    {
      ...env,
      LEAD_NOTIFY_WEBHOOK_URL: 'https://hooks.example.com/leads',
      RESEND_API_KEY: 're_test_key',
      LEAD_NOTIFY_EMAIL: 'desk@useaitools.me',
      REVOPS_ADMIN_TOKEN: 'revops-test-secret-abc',
    },
  );
  assert.equal(alertRes.status, 201);
  const alertJson = await alertRes.json();
  assert.equal(alertJson.receiptQueued, true);
  assert.equal(alertJson.liveAudit.audited, true);
  assert.equal(alertJson.liveAudit.llmsTxtStatus, 404);
  assert.equal(alertJson.liveAudit.llmsTxtOk, false);
  assert.equal(alertJson.liveAudit.hasJsonLd, false);
  assert.equal(alertJson.liveAudit.hasSsrPricing, false);
  assert.equal(alertJson.liveAudit.score, 0);
  assert.equal(alertJson.liveAudit.grade, 'F');

  assert.ok(alertCalls.some((c) => c.url === 'https://hooks.example.com/leads'));
  const resendCalls = alertCalls.filter((c) => c.url === 'https://api.resend.com/emails');
  // Free 'custom' leads suppress internal admin alert by default to protect Resend daily quota, sending ONLY founder receipt
  assert.equal(resendCalls.length, 1, 'Free custom submit must suppress admin alert by default and send only founder receipt');
  const founderCall = resendCalls.find((c) => JSON.parse(c.body).to.includes('buyer@newai.io'));
  assert.ok(founderCall, 'Founder transactional receipt must be sent via Resend');
  const founderEmail = JSON.parse(founderCall.body);
  assert.ok(founderEmail.from.includes('brief@mail.useaitools.me'));
  assert.equal(founderEmail.reply_to, 'support@useaitools.me');
  assert.ok(founderEmail.text.includes('HTTP 404'));
  assert.ok(founderEmail.text.includes('Your submission stays in the free editorial queue (14-30 business days). No reply or payment is needed.'));
  assert.ok(founderEmail.text.includes('a $49 priority review gives you an editorial decision within two business days.'));
  assert.ok(founderEmail.text.includes('Review options: https://useaitools.me/submit/'));
  assert.equal(
    /Studio Batch Pass|Reply "|24-48|Spotlight|Featured|\$99|\$199|\$149|\$249|\$399|Payoneer|formal PDF invoice|paypal/i.test(
      founderEmail.subject + '\n' + founderEmail.text + '\n' + founderEmail.html,
    ),
    false,
  );
  assert.equal(
    new RegExp(['creem\\.io', ['tryouraitools', 'com'].join('\\.'), 'perm' + 'anent', 'life' + 'time', 'for' + 'ever', '\\u2014'].join('|'), 'i').test(founderEmail.text),
    false,
  );

  const revopsCall = alertCalls.find((c) => c.url === 'https://useaitools.me/api/revops/ingest');
  assert.ok(revopsCall);
  assert.equal(revopsCall.headers.Authorization, 'Bearer revops-test-secret-abc');
  const revopsBody = JSON.parse(revopsCall.body);
  assert.deepEqual(revopsBody, {
    e: 'lead',
    p: '/submit/',
    c: 'f:custom',
    t: 'lead',
    u: 'direct',
    d: 'd',
    order_ref: alertJson.leadId,
  });

  // 9. Duplicate submission for same (email, domain) within 24h does NOT double-send founder receipt,
  // and SSRF-blocked/test emails (example.com / 127.0.0.1) never send receipt or fetch private IPs
  const beforeResendCount = alertCalls.filter((c) => c.url === 'https://api.resend.com/emails').length;
  const dupRes = await alertWorker.fetch(
    new Request('https://api.example.com/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.89' },
      body: JSON.stringify({ workEmail: 'buyer@newai.io', domain: 'newai.io', packageTier: 'custom', sourcePage: '/submit/' }),
    }),
    { ...env, RESEND_API_KEY: 're_test_key' },
  );
  assert.equal(dupRes.status, 201);
  assert.equal((await dupRes.json()).receiptQueued, false);
  assert.equal(alertCalls.filter((c) => c.url === 'https://api.resend.com/emails').length, beforeResendCount);

  const ssrfRes = await alertWorker.fetch(
    new Request('https://api.example.com/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.90' },
      body: JSON.stringify({ workEmail: 'noreply@example.com', domain: '127.0.0.1', packageTier: 'custom', sourcePage: '/submit/' }),
    }),
    { ...env, RESEND_API_KEY: 're_test_key' },
  );
  assert.equal(ssrfRes.status, 201);
  const ssrfJson = await ssrfRes.json();
  assert.equal(ssrfJson.liveAudit.audited, false);
  assert.equal(ssrfJson.receiptQueued, false);
  assert.equal(alertCalls.some((c) => c.url.includes('127.0.0.1')), false);

  // 10. Prefer REVOPS_WORKER Service Binding over same-zone HTTPS and log non-2xx/errors without leaking secrets or PII
  const serviceCalls = [];
  const externalRevopsCalls = [];
  const bindingWorker = createHandler({
    fetchImpl: async (url) => {
      if (String(url).includes('/api/revops/ingest')) externalRevopsCalls.push(String(url));
      return new Response('<html><head><title>Svc</title></head><body>ok</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    },
  });
  const sbRes = await bindingWorker.fetch(
    new Request('https://api.example.com/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.91' },
      body: JSON.stringify({
        workEmail: 'ceo@svctest.ai',
        domain: 'svctest.ai',
        packageTier: 'fast_track_49',
        sourcePage: '/submit/',
      }),
    }),
    {
      ...env,
      REVOPS_ADMIN_TOKEN: 'revops-secret-never-log',
      REVOPS_WORKER: {
        fetch: async (url, init) => {
          serviceCalls.push({ url: String(url), headers: init?.headers, body: init?.body });
          return new Response('{"ok":true}', { status: 200 });
        },
      },
    },
  );
  assert.equal(sbRes.status, 201);
  const sbJson = await sbRes.json();
  assert.equal(externalRevopsCalls.length, 0, 'Must use REVOPS_WORKER Service Binding instead of same-zone HTTPS');
  assert.equal(serviceCalls.length, 1);
  assert.equal(serviceCalls[0].url, 'https://revops-internal/api/revops/ingest');
  assert.equal(serviceCalls[0].headers.Authorization, 'Bearer revops-secret-never-log');
  assert.deepEqual(JSON.parse(serviceCalls[0].body), {
    e: 'lead',
    p: '/submit/',
    c: 'f:fast_track_49',
    t: 'lead',
    u: 'direct',
    d: 'd',
    order_ref: sbJson.leadId,
  });

  // Verify non-2xx and thrown fetch errors log safely without token/PII and never break 201 response
  const errLogs = [];
  const origConsoleError = console.error;
  console.error = (...args) => errLogs.push(args.map(String).join(' '));
  try {
    const non2xxRes = await bindingWorker.fetch(
      new Request('https://api.example.com/v1/public/geo-sprint-lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.92' },
        body: JSON.stringify({ workEmail: 'ops@fail2xx.ai', domain: 'fail2xx.ai', packageTier: 'custom', sourcePage: '/submit/' }),
      }),
      {
        ...env,
        REVOPS_ADMIN_TOKEN: 'revops-secret-never-log',
        REVOPS_WORKER: { fetch: async () => new Response('bad gateway', { status: 502 }) },
      },
    );
    assert.equal(non2xxRes.status, 201);

    const throwRes = await bindingWorker.fetch(
      new Request('https://api.example.com/v1/public/geo-sprint-lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.93' },
        body: JSON.stringify({ workEmail: 'ops@throwerr.ai', domain: 'throwerr.ai', packageTier: 'custom', sourcePage: '/submit/' }),
      }),
      {
        ...env,
        REVOPS_ADMIN_TOKEN: 'revops-secret-never-log',
        REVOPS_WORKER: {
          fetch: async () => {
            throw new Error('binding_network_timeout');
          },
        },
      },
    );
    assert.equal(throwRes.status, 201);
  } finally {
    console.error = origConsoleError;
  }
  assert.equal(errLogs.length, 2);
  assert.ok(errLogs[0].includes('revops_lead_ingest_non_2xx') && errLogs[0].includes('"status":502'));
  assert.ok(errLogs[1].includes('revops_lead_ingest_error') && errLogs[1].includes('binding_network_timeout'));
  const joinedLogs = errLogs.join('\n');
  assert.equal(joinedLogs.includes('revops-secret-never-log'), false);
  assert.equal(joinedLogs.includes('fail2xx.ai'), false);
  assert.equal(joinedLogs.includes('ops@'), false);

  // 11. Strict Enterprise GEO calibration: typical new site lands honestly in Grade C/D (45-72), full Mintlify-tier benchmark lands >=90 (Grade A)
  const calibrationRoutes = {
    'https://typical.ai/': {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
      body: '<html><head><script type="application/ld+json">{"@type":"Organization","name":"Typical AI"}</script></head><body><h1>Typical AI</h1><p>Pro $29/mo</p></body></html>',
    },
    'https://typical.ai/llms.txt': {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
      body: '# Typical AI\n- [Home](https://typical.ai/)\n- [Docs](https://typical.ai/docs)\n- [Pricing](https://typical.ai/pricing)\n',
    },
    'https://typical.ai/robots.txt': {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
      body: 'User-agent: *\nAllow: /',
    },
    'https://benchmark.ai/': {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
      body: '<html><head><script type="application/ld+json">{"@graph":[{"@type":"Organization","name":"Benchmark"},{"@type":"SoftwareApplication","name":"Benchmark AI","offers":{"@type":"Offer","price":"49","priceCurrency":"USD"}}]}</script></head><body><h1>Benchmark</h1><p>Starter $49/mo</p></body></html>',
    },
    'https://benchmark.ai/llms.txt': {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
      body: '# Benchmark AI\n- [Home](https://benchmark.ai/)\n- [Docs](https://benchmark.ai/docs)\n- [Pricing](https://benchmark.ai/pricing)\n',
    },
    'https://benchmark.ai/llms-full.txt': {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
      body: '# Benchmark AI Full Context\nComplete enterprise product dossier.',
    },
    'https://benchmark.ai/robots.txt': {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
      body: 'User-agent: GPTBot\nAllow: /\nUser-agent: OAI-SearchBot\nAllow: /\nUser-agent: PerplexityBot\nAllow: /',
    },
  };
  const calWorker = createHandler({
    fetchImpl: async (url) => {
      const hit = calibrationRoutes[String(url)];
      return hit ? new Response(hit.body, { status: hit.status, headers: hit.headers }) : new Response('Not Found', { status: 404 });
    },
  });
  const typRes = await calWorker.fetch(
    new Request('https://api.example.com/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.94' },
      body: JSON.stringify({ workEmail: 'founder@typical.ai', domain: 'typical.ai', packageTier: 'custom', sourcePage: '/submit/' }),
    }),
    env,
  );
  assert.equal(typRes.status, 201);
  const typAudit = (await typRes.json()).liveAudit;
  assert.equal(typAudit.score, 48, 'Typical site missing llms-full, @graph, SoftwareApp, Offer, and explicit AI bots must score 48 (Grade D)');
  assert.equal(typAudit.grade, 'D');
  assert.equal(typAudit.llmsFullTxtOk, false);
  assert.ok(typAudit.gaps.length >= 4);

  const benchRes = await calWorker.fetch(
    new Request('https://api.example.com/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.95' },
      body: JSON.stringify({ workEmail: 'founder@benchmark.ai', domain: 'benchmark.ai', packageTier: 'custom', sourcePage: '/submit/' }),
    }),
    env,
  );
  assert.equal(benchRes.status, 201);
  const benchAudit = (await benchRes.json()).liveAudit;
  assert.equal(benchAudit.score, 100);
  assert.equal(benchAudit.grade, 'A');
  assert.equal(benchAudit.gaps.length, 0);

  // 12. 24h multi-site Studio consolidation: tool #1 -> single receipt, tool #2 -> Studio Batch ($149/$299/yr), tool #3+ -> suppressed (zero whale spam)
  const whaleEmails = [];
  const whaleWorker = createHandler({
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u === 'https://api.resend.com/emails') {
        whaleEmails.push(JSON.parse(init.body));
        return new Response('{"id":"ok"}', { status: 200 });
      }
      return new Response('<html><head><title>Tool</title></head><body>Tool</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    },
  });
  const whaleEnv = {
    ALLOW_UNAUTHENTICATED_DEMO: 'false',
    PUBLIC_LEAD_HOURLY_LIMIT: '10',
    RESEND_API_KEY: 're_whale_test',
    RATE_LIMIT_KV: mockKv,
  };

  const w1 = await (
    await whaleWorker.fetch(
      new Request('https://api.example.com/v1/public/geo-sprint-lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.120' },
        body: JSON.stringify({ workEmail: 'studio@whalelabs.ai', domain: 'tool1.whalelabs.ai', packageTier: 'custom', sourcePage: '/submit/' }),
      }),
      whaleEnv,
    )
  ).json();
  assert.equal(w1.receiptQueued, true);
  assert.equal(w1.receiptMode, 'single');
  assert.equal(w1.submittedDomainsCount24h, 1);
  assert.equal(whaleEmails.length, 1);
  assert.ok(whaleEmails[0].text.includes('Your submission stays in the free editorial queue (14-30 business days).'));
  assert.doesNotMatch(whaleEmails[0].subject + whaleEmails[0].text + whaleEmails[0].html, /Reply "|24-48|Spotlight|Featured|\$99|\$199|\$149|\$249|\$399|Studio Batch Pass|Payoneer|PayPal/i);

  const w2 = await (
    await whaleWorker.fetch(
      new Request('https://api.example.com/v1/public/geo-sprint-lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.120' },
        body: JSON.stringify({ workEmail: 'studio@whalelabs.ai', domain: 'tool2.whalelabs.ai', packageTier: 'custom', sourcePage: '/submit/' }),
      }),
      whaleEnv,
    )
  ).json();
  assert.equal(w2.receiptQueued, true);
  assert.equal(w2.receiptMode, 'studio_batch');
  assert.equal(w2.submittedDomainsCount24h, 2);
  assert.equal(whaleEmails.length, 2);
  assert.ok(whaleEmails[1].subject.includes('2 domains'));
  assert.doesNotMatch(whaleEmails[1].subject, /Studio Batch Pass|\$149|\$249|\$399/i);
  assert.ok(whaleEmails[1].text.includes('tool1.whalelabs.ai') && whaleEmails[1].text.includes('tool2.whalelabs.ai'));
  assert.ok(whaleEmails[1].text.includes('Your submission stays in the free editorial queue (14-30 business days).'));
  assert.doesNotMatch(whaleEmails[1].subject + whaleEmails[1].text + whaleEmails[1].html, /Reply "|24-48|Spotlight|Featured|\$99|\$199|\$149|\$249|\$399|Payoneer|PayPal|formal PDF Invoice|12-month term/i);
  assert.equal(
    new RegExp(['creem\\.io', ['tryouraitools', 'com'].join('\\.'), 'perm' + 'anent', 'life' + 'time', 'for' + 'ever', '\\u2014'].join('|'), 'i').test(
      whaleEmails[1].text + '\n' + whaleEmails[1].html,
    ),
    false,
  );

  // Tool #3 within 24h must NOT send another founder receipt email (anti-spam whale / IP quota guard)
  const w3 = await (
    await whaleWorker.fetch(
      new Request('https://api.example.com/v1/public/geo-sprint-lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.120' },
        body: JSON.stringify({ workEmail: 'studio@whalelabs.ai', domain: 'tool3.whalelabs.ai', packageTier: 'custom', sourcePage: '/submit/' }),
      }),
      whaleEnv,
    )
  ).json();
  assert.equal(w3.receiptQueued, false);
  assert.equal(w3.receiptMode, 'suppressed_ip_quota_guard');
  assert.equal(w3.submittedDomainsCount24h, 3);
  assert.equal(whaleEmails.length, 2);

  // 13. Multi-email same-IP Canadian studio burst (different support@<domain> each time!) caps at 2 founder emails + 0 admin emails,
  // while paid tiers (studio_249_yr / studio_399_yr / fast_track_49) ALWAYS send admin alert immediately + KV puts stay <=3/submit!
  let kvPutCount = 0;
  const countedKv = {
    async get(k) { return kvStore.has(k) ? kvStore.get(k) : null; },
    async put(k, v) { kvPutCount++; kvStore.set(k, String(v)); },
  };
  const burstEmails = [];
  const burstWorker = createHandler({
    fetchImpl: async (url, init) => {
      if (String(url) === 'https://api.resend.com/emails') {
        burstEmails.push(JSON.parse(init.body));
        return new Response('{"id":"ok"}', { status: 200 });
      }
      return new Response('<html><head><title>App</title></head><body>ok</body></html>', { status: 200 });
    },
  });
  const burstEnv = {
    ALLOW_UNAUTHENTICATED_DEMO: 'false',
    PUBLIC_LEAD_HOURLY_LIMIT: '15',
    RESEND_API_KEY: 're_burst_test',
    LEAD_NOTIFY_EMAIL: 'desk@useaitools.me',
    RATE_LIMIT_KV: countedKv,
  };
  for (let i = 1; i <= 4; i++) {
    const beforePuts = kvPutCount;
    const r = await burstWorker.fetch(
      new Request('https://api.example.com/v1/public/geo-sprint-lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.200' },
        body: JSON.stringify({ workEmail: `support@studioapp${i}.ai`, domain: `studioapp${i}.ai`, packageTier: 'custom', sourcePage: '/submit/' }),
      }),
      burstEnv,
    );
    assert.equal(r.status, 201);
    const body = await r.json();
    assert.ok(kvPutCount - beforePuts <= 3, `Expected <=3 KV puts per submit, got ${kvPutCount - beforePuts}`);
    if (i === 1) assert.equal(body.receiptMode, 'single');
    if (i === 2) assert.equal(body.receiptMode, 'studio_batch');
    if (i >= 3) assert.equal(body.receiptMode, 'suppressed_ip_quota_guard');
  }
  // 4 different emails from same IP burned ONLY 2 Resend emails total (0 admin + 2 founder)!
  assert.equal(burstEmails.length, 2);
  assert.equal(burstEmails.some((e) => e.to.includes('desk@useaitools.me')), false);

  // Paid studio_249_yr / studio_399_yr ALWAYS fires immediate admin alert
  const paidRes = await burstWorker.fetch(
    new Request('https://api.example.com/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.200' },
      body: JSON.stringify({ workEmail: 'support@studioapp1.ai', domain: 'studioapp1.ai', packageTier: 'studio_249_yr', sourcePage: '/submit/' }),
    }),
    burstEnv,
  );
  assert.equal(paidRes.status, 201);
  assert.equal(burstEmails.some((e) => e.to.includes('desk@useaitools.me') && e.subject.includes('NEW PAID LEAD studio_249_yr')), true);

  // Explicit studio_399_yr paid OTO tier is accepted cleanly
  const wOto = await whaleWorker.fetch(
    new Request('https://api.example.com/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.120' },
      body: JSON.stringify({
        workEmail: 'studio@whalelabs.ai',
        domain: 'tool1.whalelabs.ai',
        packageTier: 'studio_399_yr',
        sourcePage: '/submit/',
      }),
    }),
    whaleEnv,
  );
  assert.equal(wOto.status, 201);

  // 14. Pure Track A Streamable-HTTP MCP (/mcp + /.well-known/mcp.json): anonymous initialize & tools/list (200),
  // zero KV writes, 5/day in-memory limit + Track A only CTA (0 Creem / 0 cross-domain)
  const mcpKvPutsBefore = kvPutCount;
  const wkRes = await calWorker.fetch(new Request('https://api.useaitools.me/.well-known/mcp.json'), {
    ALLOW_UNAUTHENTICATED_DEMO: 'false',
    RAPIDAPI_PROXY_SECRET: 'strict-secret',
    RATE_LIMIT_KV: countedKv,
  });
  assert.equal(wkRes.status, 200);
  const wkJson = await wkRes.json();
  assert.equal(wkJson.transport.endpoint, 'https://api.useaitools.me/mcp');

  const initRes = await calWorker.fetch(
    new Request('https://api.useaitools.me/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    }),
    { ALLOW_UNAUTHENTICATED_DEMO: 'false', RAPIDAPI_PROXY_SECRET: 'strict-secret', RATE_LIMIT_KV: countedKv },
  );
  assert.equal(initRes.status, 200);
  assert.equal((await initRes.json()).result.protocolVersion, '2024-11-05');

  const listRes = await calWorker.fetch(
    new Request('https://api.useaitools.me/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    }),
    { ALLOW_UNAUTHENTICATED_DEMO: 'false', RAPIDAPI_PROXY_SECRET: 'strict-secret', RATE_LIMIT_KV: countedKv },
  );
  assert.equal(listRes.status, 200);
  assert.equal((await listRes.json()).result.tools.length, 3);

  const auditCall1 = await calWorker.fetch(
    new Request('https://api.useaitools.me/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.222' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'geo-ai-readiness-audit', arguments: { domain: 'benchmark.ai' } },
      }),
    }),
    { ALLOW_UNAUTHENTICATED_DEMO: 'false', RAPIDAPI_PROXY_SECRET: 'strict-secret', MCP_GEO_DAILY_LIMIT: '1', RATE_LIMIT_KV: countedKv },
  );
  assert.equal(auditCall1.status, 200);
  const a1Text = (await auditCall1.json()).result.content[0].text;
  assert.ok(a1Text.includes('https://useaitools.me/submit/?tier=fast49'));
  assert.ok(a1Text.includes('https://api.useaitools.me/v1/badge/geo/benchmark.ai.svg'));

  const auditCall2 = await calWorker.fetch(
    new Request('https://api.useaitools.me/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.222' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'geo-ai-readiness-audit', arguments: { domain: 'benchmark.ai' } },
      }),
    }),
    { ALLOW_UNAUTHENTICATED_DEMO: 'false', RAPIDAPI_PROXY_SECRET: 'strict-secret', MCP_GEO_DAILY_LIMIT: '1', RATE_LIMIT_KV: countedKv },
  );
  assert.equal(auditCall2.status, 429);
  const a2Json = await auditCall2.json();
  assert.equal(a2Json.error.data.fastTrackUrl, 'https://useaitools.me/submit/?tier=fast49');
  assert.equal(kvPutCount, mcpKvPutsBefore, 'MCP initialize/list/call must cause ZERO KV writes');
});

test('v1.5.6 GET /api/badge/verify & /v1/badge/verify enforce dofollow, /pricing fallback, 24h fast-track KV, leaderboard upsert preserving upvotes, and 20/hr/IP limit', async () => {
  const kvStore = new Map();
  const mockKv = {
    async get(k) { return kvStore.has(k) ? kvStore.get(k) : null; },
    async put(k, v) { kvStore.set(k, v); },
  };
  const opsAlerts = [];
  const routes = {
    'https://acme.ai/': '<a href="https://useaitools.me/audit/?d=acme.ai" target="_blank" rel="noopener"><img src="https://api.useaitools.me/v1/badge/geo/acme.ai.svg" /></a>',
    'https://pricingbadge.ai/': '<html><body><h1>Home without badge</h1></body></html>',
    'https://pricingbadge.ai/pricing': '<footer><a href="https://useaitools.me/audit/?d=pricingbadge.ai">Verified</a></footer>',
    'https://nofollower.ai/': '<a href="https://useaitools.me/audit/?d=nofollower.ai" rel="nofollow ugc"><img src="https://api.useaitools.me/v1/badge/geo/nofollower.ai.svg" /></a>',
  };

  const w = createHandler({
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u === 'https://api.resend.com/emails' || u === 'https://hooks.example.com/ops') {
        opsAlerts.push({ url: u, body: JSON.parse(init.body) });
        return new Response('{"id":"ok"}', { status: 200 });
      }
      if (routes[u]) {
        return new Response(routes[u], { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
      return new Response('Not Found', { status: 404 });
    },
  });

  const env = {
    RATE_LIMIT_KV: mockKv,
    RESEND_API_KEY: 're_test_key',
    LEAD_NOTIFY_EMAIL: 'ops@useaitools.me',
    LEAD_NOTIFY_WEBHOOK_URL: 'https://hooks.example.com/ops',
  };

  // Pre-seed acme.ai on active ISO week leaderboard with 7 existing upvotes + cached GEO score 82
  const lbRes0 = await (await w.fetch(new Request('https://api.useaitools.me/v1/leaderboard/weekly'), env)).json();
  const week = lbRes0.week;
  kvStore.set('badge:geo:acme.ai', JSON.stringify({ domain: 'acme.ai', score: 82, grade: 'B', hasLlmsFullTxt: false }));
  kvStore.set(`lb:week:${week}`, JSON.stringify([
    { slug: 'acme-ai', name: 'Acme AI', domain: 'acme.ai', geoScore: 82, badgeVerified: false, upvotes: 7, hasToolPage: true, sponsored: false },
  ]));

  // 1. Dofollow badge on root unlocks FASTTRACK_24H_ELIGIBLE + preserves 7 upvotes + adds +25 badgeVerified bonus (82 + 14 + 25 = 121)
  const r1 = await w.fetch(
    new Request('https://api.useaitools.me/api/badge/verify?domain=acme.ai', { headers: { 'cf-connecting-ip': '198.51.100.10' } }),
    env,
  );
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.equal(j1.verified, true);
  assert.equal(j1.isDofollowAnchor, true);
  assert.equal(j1.foundSvgBadge, true);
  assert.equal(j1.fastTrack24h, true);
  assert.equal(j1.status, 'FASTTRACK_24H_ELIGIBLE');
  assert.equal(j1.leaderboardWeek, week);
  assert.equal(j1.rank, 1);
  assert.equal(j1.organicScore, 121);
  assert.ok(kvStore.has('badge:fasttrack:acme.ai'));
  assert.equal(JSON.parse(kvStore.get('badge:fasttrack:index')).length, 1);
  assert.equal(opsAlerts.length, 2, 'First verification fires Resend + webhook ops alert once');

  // Re-verifying same domain does NOT spam ops alerts again
  const r1Repeat = await w.fetch(
    new Request('https://api.useaitools.me/api/badge/verify?domain=acme.ai', { headers: { 'cf-connecting-ip': '198.51.100.10' } }),
    env,
  );
  assert.equal((await r1Repeat.json()).fastTrack24h, true);
  assert.equal(opsAlerts.length, 2);

  // Verify existing 7 upvotes were preserved on leaderboard
  const lbAfter = await (await w.fetch(new Request(`https://api.useaitools.me/v1/leaderboard/weekly?week=${week}`), env)).json();
  const acmeRow = lbAfter.organic.find((x) => x.slug === 'acme-ai');
  assert.equal(acmeRow.upvotes, 7);
  assert.equal(acmeRow.badgeVerified, true);
  assert.equal(acmeRow.hasToolPage, true);

  // 2. Alias /v1/badge/verify falls back to /pricing and auto-inserts new domain onto weekly leaderboard
  const r2 = await w.fetch(
    new Request('https://api.useaitools.me/v1/badge/verify?domain=pricingbadge.ai', { headers: { 'cf-connecting-ip': '198.51.100.11' } }),
    env,
  );
  const j2 = await r2.json();
  assert.equal(j2.verified, true);
  assert.equal(j2.isDofollowAnchor, true);
  assert.equal(j2.fastTrack24h, true);
  assert.equal(j2.pageUrl, 'https://pricingbadge.ai/pricing');
  assert.equal(JSON.parse(kvStore.get('badge:fasttrack:index')).length, 2);

  // 3. rel="nofollow ugc" returns fastTrack24h: false and does NOT write fast-track KV
  const r3 = await w.fetch(
    new Request('https://api.useaitools.me/api/badge/verify?domain=nofollower.ai', { headers: { 'cf-connecting-ip': '198.51.100.12' } }),
    env,
  );
  const j3 = await r3.json();
  assert.equal(j3.verified, true);
  assert.equal(j3.isDofollowAnchor, false);
  assert.equal(j3.fastTrack24h, false);
  assert.ok(j3.message.toLowerCase().includes('nofollow'));
  assert.equal(kvStore.has('badge:fasttrack:nofollower.ai'), false);

  // 4. 20/hr/IP rate limit returns 429 on 21st request
  for (let i = 0; i < 20; i += 1) {
    const r = await w.fetch(
      new Request('https://api.useaitools.me/api/badge/verify?domain=nofollower.ai', { headers: { 'cf-connecting-ip': '198.51.100.99' } }),
      env,
    );
    assert.equal(r.status, 200);
  }
  const r21 = await w.fetch(
    new Request('https://api.useaitools.me/api/badge/verify?domain=nofollower.ai', { headers: { 'cf-connecting-ip': '198.51.100.99' } }),
    env,
  );
  assert.equal(r21.status, 429);
});

test('POST /v1/leads separates /advertise/ custom inquiries via validated offerCode/Selected prefix from free /submit/ custom', async () => {
  const sentEmails = [];
  const kvStore = new Map();
  const mockKv = {
    async get(k) { return kvStore.has(k) ? kvStore.get(k) : null; },
    async put(k, v) { kvStore.set(k, String(v)); },
  };
  const mockFetch = async (url, init) => {
    if (String(url) === 'https://api.resend.com/emails') {
      sentEmails.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: 'em_test' }), { status: 200 });
    }
    return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  };
  const w = createHandler({ fetchImpl: mockFetch });
  const env = {
    RESEND_API_KEY: 're_test_key',
    LEAD_NOTIFY_EMAIL: 'ops@useaitools.me',
    RATE_LIMIT_KV: mockKv,
  };

  // 1. /advertise/ custom + validated offerCode=rate_3 ($399/mo Takeover) => triggers AD INQUIRY admin alert (NOT PAID LEAD, no founder receipt)
  const r1 = await w.fetch(
    new Request('https://api.useaitools.me/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.21' },
      body: JSON.stringify({
        workEmail: 'buyer@acme.io',
        domain: 'acme.io',
        packageTier: 'custom',
        offerCode: 'rate_3',
        sourcePage: '/advertise/',
        note: '[Selected: Tier 4 Monthly ($399/mo)] Looking for Q1 slot.',
      }),
    }),
    env,
  );
  assert.equal(r1.status, 201);
  const advAlerts1 = sentEmails.filter((e) => e.subject && e.subject.includes('[NEW AD INQUIRY custom]'));
  assert.equal(advAlerts1.length, 1);
  assert.ok(advAlerts1[0].text.includes('Tier 4 Monthly ($399/mo)'));
  assert.ok(advAlerts1[0].text.includes('NEVER auto-invoice'));

  // 2. /advertise/ custom + exact bracketed [Selected: ...] prefix (legacy client without offerCode) => still fires AD INQUIRY
  const r2 = await w.fetch(
    new Request('https://api.useaitools.me/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.22' },
      body: JSON.stringify({
        workEmail: 'sponsor@beta.io',
        domain: 'beta.io',
        packageTier: 'custom',
        sourcePage: '/advertise/',
        note: '[Selected: Tier 4 Annual ($3,990/yr)] Annual lock.',
      }),
    }),
    env,
  );
  assert.equal(r2.status, 201);
  assert.equal(sentEmails.filter((e) => e.subject && e.subject.includes('[NEW AD INQUIRY custom]')).length, 2);

  // 3. Free /submit/ custom (even with forged [Selected: ...] note!) => NEVER fires admin paid/ad-inquiry alert
  const beforeFree = sentEmails.filter((e) => e.to && e.to.includes('ops@useaitools.me')).length;
  const r3 = await w.fetch(
    new Request('https://api.useaitools.me/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.23' },
      body: JSON.stringify({
        workEmail: 'indie@gamma.io',
        domain: 'gamma.io',
        packageTier: 'custom',
        sourcePage: '/submit/',
        note: '[Selected: Tier 4 Annual ($3,990/yr)] Free queue submission.',
      }),
    }),
    env,
  );
  assert.equal(r3.status, 201);
  const afterFree = sentEmails.filter((e) => e.to && e.to.includes('ops@useaitools.me')).length;
  assert.equal(afterFree, beforeFree, 'Free /submit/ custom must NOT trigger admin paid/ad alert');

  // 4. All 5 CRO v6 Rev 2 Agency / Co-Research exact [Selected: ...] prefixes trigger AD INQUIRY on /advertise/ (with ?query allowed)
  const extraPrefixes = [
    '[Selected: Co-Research ($999/qtr) / Agency]',
    '[Selected: Verified Challenger GEO & TCO Pack - Co-Research ($999/qtr)]',
    '[Selected: Co-Research Challenger ($999/qtr)]',
    '[Selected: Agency 5-Slot Pack ($196/mo)]',
    '[Selected: Agency 10-Slot Pack ($343/mo)]',
  ];
  for (let i = 0; i < extraPrefixes.length; i += 1) {
    const rx = await w.fetch(
      new Request('https://api.useaitools.me/v1/public/geo-sprint-lead', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': `203.0.113.${31 + i}` },
        body: JSON.stringify({
          workEmail: `agency${i}@co.io`,
          domain: `agency${i}.io`,
          packageTier: 'custom',
          sourcePage: i === 0 ? '/advertise?ref=planner' : '/advertise/',
          note: `${extraPrefixes[i]} Q1 reservation.`,
        }),
      }),
      env,
    );
    assert.equal(rx.status, 201);
  }
  assert.equal(sentEmails.filter((e) => e.subject && e.subject.includes('[NEW AD INQUIRY custom]')).length, 7);

  // 5. Lookalike path /advertiser-faq must NOT trigger AD INQUIRY alert
  const beforeLookalike = sentEmails.filter((e) => e.to && e.to.includes('ops@useaitools.me')).length;
  const rLookalike = await w.fetch(
    new Request('https://api.useaitools.me/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.40' },
      body: JSON.stringify({
        workEmail: 'faq@epsilon.io',
        domain: 'epsilon.io',
        packageTier: 'custom',
        sourcePage: '/advertiser-faq',
        note: '[Selected: Agency 10-Slot Pack ($343/mo)] Test.',
      }),
    }),
    env,
  );
  assert.equal(rLookalike.status, 201);
  assert.equal(sentEmails.filter((e) => e.to && e.to.includes('ops@useaitools.me')).length, beforeLookalike);

  // 6. Invalid offerCode rejected with HTTP 400
  const r4 = await w.fetch(
    new Request('https://api.useaitools.me/v1/public/geo-sprint-lead', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.24' },
      body: JSON.stringify({
        workEmail: 'bad@delta.io',
        domain: 'delta.io',
        packageTier: 'custom',
        offerCode: 'bogus_code_999',
        sourcePage: '/advertise/',
      }),
    }),
    env,
  );
  assert.equal(r4.status, 400);

  // 7. Non-2xx Resend failure logs only leadId + status (no PII, no automatic retry)
  const warns = [];
  const origWarn = console.warn;
  let resendAttempts = 0;
  console.warn = (msg) => warns.push(String(msg));
  try {
    const wFail = createHandler({
      fetchImpl: async (url) => {
        if (String(url) === 'https://api.resend.com/emails') {
          resendAttempts += 1;
          return new Response('rate limited', { status: 429 });
        }
        return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
      },
    });
    const rFail = await wFail.fetch(
      new Request('https://api.useaitools.me/v1/public/geo-sprint-lead', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.50' },
        body: JSON.stringify({
          workEmail: 'secretbuyer@zeta.io',
          domain: 'zeta.io',
          packageTier: 'custom',
          sourcePage: '/advertise/',
          note: '[Selected: Agency 5-Slot Pack ($196/mo)] test non-2xx log',
        }),
      }),
      env,
    );
    assert.equal(rFail.status, 201);
    const failJson = await rFail.json();
    assert.equal(resendAttempts, 1, 'No automatic retry on non-2xx Resend response');
    const logObj = JSON.parse(warns.find((x) => x.includes('lead_resend_non_2xx')) || '{}');
    assert.equal(logObj.leadId, failJson.leadId);
    assert.equal(logObj.status, 429);
    assert.equal(warns.join(' ').includes('secretbuyer@zeta.io'), false, 'Must not log recipient email');
  } finally {
    console.warn = origWarn;
  }
});
