# KDP Preflight, Spine & AI-GEO Auditor Micro-API

Zero-dependency **Cloudflare Workers**, **RapidAPI** (OpenAPI 3.1), and **Apify Actor** Micro-API powering two monetization endpoints built from verified production engines:

- **Live Edge API**: [`https://kdp-geo-micro-api.f76560453.workers.dev`](https://kdp-geo-micro-api.f76560453.workers.dev)
- **Live OpenAPI 3.1 Spec**: [`https://kdp-geo-micro-api.f76560453.workers.dev/openapi.yaml`](https://kdp-geo-micro-api.f76560453.workers.dev/openapi.yaml)

1. **Amazon KDP Preflight, Cover Spine & US Royalty API** (`/v1/kdp/*`):
   - `POST /v1/kdp/cover-wrap-spec` — Spine thickness (`in`/`mm`), `0.125"` bleed full-wrap dimensions (`in` & `300 DPI px`), required inside gutter (`24–828` pages), barcode safe zone.
   - `POST /v1/kdp/bleed-gutter-audit` — Deterministic `PASS`/`FAIL` PDF trim & inside gutter rejection detector linking to [kdp.useaitools.net](https://kdp.useaitools.net/).
   - `POST /v1/kdp/royalty-estimate` — US `amazon.com` print cost, 60% minimum list price, and 60% / 40% net royalty calculator.
2. **Streaming `llms.txt` & AI-GEO / AdSense CSP Auditor API** (`/v1/geo/audit-url`):
   - SSRF-hardened (`redirect: 'manual'` + per-hop private IP/loopback/port checks) and memory-bounded streaming reader (`MAX_FETCH_BYTES = 524288`).
   - Audits `/llms.txt` (`H1` + Markdown link count), `/robots.txt` (`GPTBot`, `ClaudeBot`, `PerplexityBot`), `<link rel="canonical">`, JSON-LD `@type` extraction, `ca-pub-` AdSense tags, and blocking `Content-Security-Policy` headers, linking to [UseAITools llms.txt Generator](https://useaitools.me/tools/llms-txt-generator/).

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

## Apify Actor Batch Mode

```bash
node apify/main.mjs '{"mode":"kdp_preflight","kdpJobs":[{"trim":"6x9","pages":200,"paper":"cream","listPriceUsd":14.99}]}'
```

## OpenAPI 3.1

Ready for RapidAPI / Postman import: [`openapi.yaml`](./openapi.yaml) (`GET /openapi.yaml`).

## Related Open-Core & Tools

- **MCP Server (zero-config)**: `npx -y github:xiaomo945/kdp-preflight-mcp` ([GitHub](https://github.com/xiaomo945/kdp-preflight-mcp))
- **Free KDP Spine Web Blueprint**: [kdp-spine-calc.pages.dev](https://kdp-spine-calc.pages.dev/)
- **Browser PDF Bleed Auto-Fixer**: [kdp.useaitools.net](https://kdp.useaitools.net/)

## License

MIT — see [LICENSE](LICENSE).
