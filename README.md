# KDP Preflight, Spine, AI-GEO & EU AI Act Article 50 Auditor Micro-API

Zero-dependency **Cloudflare Workers**, **RapidAPI** (OpenAPI 3.1), and **Apify Pay-Per-Result Actor** Micro-API built from verified production engines:

- **Live Edge API (`v1.1.0`)**: [`https://kdp-geo-micro-api.f76560453.workers.dev`](https://kdp-geo-micro-api.f76560453.workers.dev)
- **Live OpenAPI 3.1 Spec**: [`https://kdp-geo-micro-api.f76560453.workers.dev/openapi.yaml`](https://kdp-geo-micro-api.f76560453.workers.dev/openapi.yaml)

1. **Amazon KDP Preflight, Cover Spine & US Royalty API** (`/v1/kdp/*`):
   - `POST /v1/kdp/cover-wrap-spec` — Spine thickness (`in`/`mm`), `0.125"` bleed full-wrap dimensions (`in` & `300 DPI px`), required inside gutter (`24–828` pages), barcode safe zone.
   - `POST /v1/kdp/bleed-gutter-audit` — Deterministic `PASS`/`FAIL` PDF trim & inside gutter rejection detector linking to [kdp.useaitools.net](https://kdp.useaitools.net/).
   - `POST /v1/kdp/royalty-estimate` — US `amazon.com` print cost, 60% minimum list price, and 60% / 40% net royalty calculator.
2. **Streaming `llms.txt`, AI-GEO, AdSense CSP & EU AI Act Article 50 Auditor API** (`/v1/geo/audit-url` & `/v1/geo/article50-audit`):
   - SSRF-hardened (`redirect: 'manual'` + per-hop private IP/loopback/port checks) and memory-bounded streaming reader (`MAX_FETCH_BYTES = 524288`).
   - Audits `/llms.txt` (`H1` + Markdown link count), `/robots.txt` (`GPTBot`, `ClaudeBot`, `PerplexityBot`), `<link rel="canonical">`, JSON-LD `@type` extraction, `ca-pub-` AdSense tags, blocking `Content-Security-Policy` headers, and **EU AI Act Article 50** machine-readable disclosure / IPTC `trainedAlgorithmicMedia` provenance markers — linking to [UseAITools llms.txt Generator](https://useaitools.me/tools/llms-txt-generator/) & [useaiimage.com](https://useaiimage.com/).

---

## Local Tests

```bash
npm test
```

## Deploy to Cloudflare Workers

```bash
npx wrangler deploy
# Optional for RapidAPI production gating:
npx wrangler secret put RAPIDAPI_PROXY_SECRET
```

## Apify Pay-Per-Result Actor Modes (`geo_audit` / `article50_audit` / `kdp_preflight`)

Configure input in `.actor/input_schema.json` (1–100 `maxUrls` cap per run, uniform dataset overview fields `mode`, `url`, `score`, `verdict`, `article50Detected`, `issues`):

```bash
# EU AI Act Article 50 transparency & provenance batch audit
node apify/main.mjs '{"mode":"article50_audit","maxUrls":25,"startUrls":[{"url":"https://useaitools.me/"}]}'

# Full AI-GEO / llms.txt / AdSense CSP batch audit
node apify/main.mjs '{"mode":"geo_audit","maxUrls":25,"startUrls":[{"url":"https://useaitools.me/"}]}'

# Amazon KDP paperback cover & royalty batch spec
node apify/main.mjs '{"mode":"kdp_preflight","kdpJobs":[{"trim":"6x9","pages":200,"paper":"cream","interiorBleed":true,"listPriceUsd":14.99}]}'
```

## OpenAPI 3.1

Ready for RapidAPI / Postman import: [`openapi.yaml`](./openapi.yaml) (`GET /openapi.yaml`).

## Related Open-Core & Tools

- **WordPress Plugin (`/llms.txt` + `[ai_disclosure]` Article 50 Shortcode)**: [`xiaomo945/useaitools-llms-txt-geo`](https://github.com/xiaomo945/useaitools-llms-txt-geo)
- **EU AI Act Article 50 Provenance Inspector**: [useaiimage.com/article-50-ai-provenance/](https://useaiimage.com/article-50-ai-provenance/)
- **EU GPSR Compliance Label & Manual Generator**: [useaitools.me/tools/eu-gpsr-label-generator/](https://useaitools.me/tools/eu-gpsr-label-generator/)
- **MCP Server (zero-config)**: `npx -y github:xiaomo945/kdp-preflight-mcp` ([GitHub](https://github.com/xiaomo945/kdp-preflight-mcp))
- **Free KDP Spine Web Blueprint**: [kdp-spine-calc.pages.dev](https://kdp-spine-calc.pages.dev/)
- **Browser PDF Bleed Auto-Fixer & Creator Portal**: [kdp.useaitools.net](https://kdp.useaitools.net/) · [tryouraitools.com](https://tryouraitools.com/)

## License

MIT — see [LICENSE](LICENSE).
