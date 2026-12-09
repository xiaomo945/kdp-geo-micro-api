# KDP Preflight, Spine, AI-GEO & EU AI Act Article 50 Auditor Micro-API

Zero-dependency **Cloudflare Workers**, **RapidAPI** (OpenAPI 3.1), and **Apify Pay-Per-Result Actor** Micro-API built from verified production engines:

- **Live Edge API (`v1.1.0`)**: [`https://kdp-geo-micro-api.f76560453.workers.dev`](https://kdp-geo-micro-api.f76560453.workers.dev)
- **Live OpenAPI 3.1 Spec**: [`https://kdp-geo-micro-api.f76560453.workers.dev/openapi.yaml`](https://kdp-geo-micro-api.f76560453.workers.dev/openapi.yaml)
- **Official Chrome Web Store Extensions**: **[#1 PodProfit & Resize Guard](https://chromewebstore.google.com/detail/eenoeaknlidiefhnhkejkbecoekdgooe)** · **[#2 KDP Preflight & Bleed Auto-Fixer](https://chromewebstore.google.com/detail/kdp-preflight-bleed-auto/mlffdogenooamahblpjmikmamajhdhdd)** ([Web App](https://kdp.useaitools.net/))
- **Live Compliance, SaaS & Creator Studios (`useaitools.me`)**: **[#26 AI SaaS Margin & Prompt-Cache Calculator](https://useaitools.me/tools/ai-saas-pricing-margin-calculator/)** · **[#25 Chargeback Evidence Generator](https://useaitools.me/tools/chargeback-dispute-evidence-generator/)** ([Pro `$19`](https://www.creem.io/product/prod_1F6zM5oEDHunAvbg6JcEsc)) · **[#27 YouTube/TikTok Hook & RPM Studio](https://useaitools.me/tools/youtube-tiktok-hook-title-calculator/)** · **[#28 Etsy 13-Tag Optimizer](https://useaitools.me/tools/etsy-seo-title-tag-optimizer/)** · **[#29 Cozy OBS Pomodoro HTML Maker](https://useaitools.me/tools/cozy-obs-pomodoro-widget-generator/)** · **[#30 Printable Party Mystery A4 Maker](https://useaitools.me/tools/printable-party-mystery-trivia-maker/)** · **[#31 Photo to Perler Bead & Cross-Stitch Maker](https://useaitools.me/tools/photo-to-perler-cross-stitch-pattern/)** ([Guide](https://useaitools.me/guides/photo-to-perler-cross-stitch-pattern-guide/)) · **[#32 Zero-Fluff Recipe Cleaner & Scaler](https://useaitools.me/tools/recipe-scaler-grocery-list-cleaner/)** ([Guide](https://useaitools.me/guides/recipe-scaler-grocery-aisle-prep-guide/)) · **[#24 US Sales Tax Nexus](https://useaitools.me/tools/us-sales-tax-nexus-calculator/)** · **[#23 EU PPWR Packaging & 27-Country EPR](https://useaitools.me/tools/eu-ppwr-packaging-epr-calculator/)** ([Seller Pro `$19`](https://www.creem.io/product/prod_2LkSx9q8QS7YBafa070BkU)) · **[#21 EAA WCAG 2.2 Checker](https://useaitools.me/tools/eaa-wcag-accessibility-checker/)** ([Patch Kit `$49`](https://www.creem.io/product/prod_5MGIC4tr37F8UicjaXZNRg) · [B2B Tiers](https://custom.useaitools.net/pricing/#b2b-compliance)) · **[#22 XRechnung 3.0 XML](https://useaitools.me/tools/eu-xrechnung-einvoice-checker/)** ([Batch `$19`](https://www.creem.io/product/prod_2xOPgTvHQBB6O3Y2VA1qz)) · [#18 EU GPSR Labels](https://useaitools.me/tools/eu-gpsr-label-generator/) · [#19 Article 50 Provenance](https://useaiimage.com/article-50-ai-provenance/)
- **Gumroad Digital Toolkits (`$9–$19` · [Showcase](https://tryouraitools.com/kit/))**: [Agent Ops Vault ($19)](https://9062378722276.gumroad.com/l/solo-founder-agent-ops-vault) · [Etsy + KDP Seller Launch Kit ($19)](https://9062378722276.gumroad.com/l/etsy-kdp-seller-launch-kit) · [Rules Pack ($9)](https://9062378722276.gumroad.com/l/solo-founder-rules-pack) · [Kids Habit Vault ($9)](https://9062378722276.gumroad.com/l/kids-habit-coloring-vault)
- **Free Offline Web H5 Mini-Games ([Hippo Arcade](https://hippo-arcade-en.pages.dev/) · itch.io `8/8`)**: **[Aqua Scrap Bastion (Free Act 1 Demo)](https://xiaomo945.itch.io/aqua-scrap-bastion)** ([Arcade](https://tryouraitools.com/arcade/aqua-scrap-bastion/)) · [Pack Defense](https://xiaomo945.itch.io/pack-defense) · [Dice Gambit](https://xiaomo945.itch.io/dice-gambit) · [Block Crown](https://xiaomo945.itch.io/block-crown) · [Neon Screw Master](https://xiaomo945.itch.io/neon-screw-master) · [Hippo Drink Sort](https://xiaomo945.itch.io/hippo-drink-sort) · [Pinball Evolution](https://xiaomo945.itch.io/pinball-evolution) · [Shard Breaker](https://xiaomo945.itch.io/shard-breaker)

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
