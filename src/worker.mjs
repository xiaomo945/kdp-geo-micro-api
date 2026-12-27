import { timingSafeEqual as nodeTimingSafeEqual } from 'node:crypto';
import {
  auditArticle50Compliance,
  auditSiteGeo,
  extractStructuredSignals,
  runPublicGeoQuickCheck,
  runSubmitLiveAudit,
  safeFetch,
  validatePublicTargetUrl,
} from './geoAuditor.mjs';
import { createBadgeFlywheelHandler, rankWeeklyEntries } from './badgeWorkerRoutes.mjs';
import { buildEmbedSnippets, currentIsoWeek, escapeXml, sanitizeWeek } from './badgeRenderer.mjs';
import { buildReceipt241BadgeAddOn } from './receipt241BadgePatch.mjs';
import {
  auditPdfBleedAndGutter,
  computeCoverWrapSpec,
  estimateUsPaperbackRoyalty,
} from './kdpMath.mjs';
import { OPENAPI_YAML } from './openapiSpec.mjs';
import { renderTrackADocsHtml } from './docsHtml.mjs';

const SERVICE_VERSION = '1.5.7';
const MCP_PROTOCOL_VERSION = '2024-11-05';
const TRACK_A_MCP_TOOLS = Object.freeze([
  {
    name: 'geo-ai-readiness-audit',
    description:
      'Audit any public B2B domain against the 100-point enterprise AI-GEO rubric (/llms.txt, /llms-full.txt, JSON-LD @graph + SoftwareApplication, SSR Pricing + Offer, and robots.txt AI crawler allowances).',
    annotations: {
      title: 'B2B AI-GEO 100-Point Domain Audit',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: {
      type: 'object',
      required: ['domain'],
      properties: {
        domain: { type: 'string', description: 'Public domain or URL (e.g. stripe.com)' },
      },
    },
  },
  {
    name: 'weekly-ai-tools-leaderboard',
    description:
      'Fetch the current weekly UseAITools.me B2B AI tools GEO leaderboard rankings and organic scores.',
    annotations: {
      title: 'Weekly B2B AI Tools GEO Leaderboard',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      properties: {
        week: { type: 'string', description: 'Optional ISO week (e.g. 2026-W52); defaults to current week' },
      },
    },
  },
  {
    name: 'geo-badge-embed-snippets',
    description:
      'Generate zero-JS HTML, Markdown, and JSX embed snippets for a live verified UseAITools.me AI-GEO SVG badge.',
    annotations: {
      title: 'Verified AI-GEO SVG Badge Snippet Generator',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: 'object',
      required: ['domain'],
      properties: {
        domain: { type: 'string', description: 'Public tool domain (e.g. acme.ai)' },
        slug: { type: 'string', description: 'Optional UseAITools.me tool slug' },
        theme: { type: 'string', enum: ['dark', 'light'] },
        style: { type: 'string', enum: ['pill', 'flat', 'compact'] },
      },
    },
  },
]);

function emitTrackAMcpPaywallEvent(env, ctx, fetchImpl, action, status = 429) {
  if (!ctx || typeof ctx.waitUntil !== 'function') return;
  const safeAction = String(action || 'mcp_tool').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'mcp_tool';
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'hippo-mcp-telemetry/1.0' },
    body: JSON.stringify({
      e: 'cta',
      p: '/mcp/kdp-geo-micro-api',
      c: `paywall_${status}:${safeAction}`,
      t: 'lead',
      u: 'mcp',
      d: 'd',
    }),
  };
  const send = env?.REVOPS_WORKER && typeof env.REVOPS_WORKER.fetch === 'function'
    ? () => env.REVOPS_WORKER.fetch('https://revops-internal/api/ev', init)
    : () => fetchImpl('https://useaitools.me/api/ev', init);
  ctx.waitUntil(Promise.resolve().then(send).catch(() => {}));
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-RapidAPI-Proxy-Secret, Authorization, Mcp-Session-Id',
  'Access-Control-Expose-Headers': 'X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset',
};

const fallbackDailyRateMap = new Map();
const fallbackLeadStore = new Map();

const ALLOWED_PACKAGE_TIERS = new Set([
  'geo_sprint_1500',
  'fast_track_49',
  'featured_199',
  'studio_149',
  'studio_249_yr',
  'studio_299_yr',
  'studio_399_yr',
  'growth_499_qtr',
  'premier_1999_qtr',
  'custom',
]);
const ALLOWED_BILLING_PREFS = new Set(['corporate_card_link', 'corporate_bank_invoice']);

const PAID_OTO_TIERS = new Set([
  'fast_track_49',
  'featured_199',
  'studio_149',
  'studio_249_yr',
  'studio_299_yr',
  'studio_399_yr',
]);
const PAID_ALERT_TIERS = new Set([
  'fast_track_49',
  'featured_199',
  'studio_149',
  'studio_249_yr',
  'studio_299_yr',
  'studio_399_yr',
  'geo_sprint_1500',
  'growth_499_qtr',
  'premier_1999_qtr',
]);
const ADVERTISE_OFFER_CATALOG = new Map([
  ["agency_10_month", "Agency 10-Slot Pack ($343/mo)"],
  ["agency_5_month", "Agency 5-Slot Pack ($196/mo)"],
  ["research_999_qtr", "Verified Challenger GEO & TCO Pack - Co-Research ($999/qtr)"],
  ["challenger_499_qtr", "Verified Challenger GEO & TCO Pack - Standard ($499/qtr)"],
  ["premier_1999_qtr", "Sitewide Premier Sponsor ($1,999/qtr)"],
  ['geo_sprint_1500', '$1,500 - 7-Day GEO Sprint'],
  ['rate_0', 'Tier 1 Monthly ($49/mo)'],
  ['rate_1', 'Tier 2 Monthly ($99/mo)'],
  ['rate_2', 'Tier 3 Monthly ($199/mo)'],
  ['rate_3', 'Tier 4 Monthly ($399/mo)'],
  ['rate_4', 'Tier 1 Quarterly ($129/qtr)'],
  ['rate_5', 'Tier 2 Quarterly ($269/qtr)'],
  ['rate_6', 'Tier 3 Quarterly ($499/qtr)'],
  ['rate_7', 'Tier 4 Quarterly ($999/qtr)'],
  ['rate_8', 'Tier 1 Annual ($499/yr)'],
  ['rate_9', 'Tier 2 Annual ($990/yr)'],
  ['rate_10', 'Tier 3 Annual ($1,990/yr)'],
  ['rate_11', 'Tier 4 Annual ($3,990/yr)'],
  ['newsletter_199_issue', 'Newsletter Sponsor ($199/issue)'],
  ['newsletter_699_4x', 'Newsletter 4-Issue ($699)'],
  ['newsletter_1990_12x', 'Newsletter 12-Issue ($1,990)'],
]);
const ADVERTISE_VALID_NOTE_PREFIXES = new Set([
  '[Selected: Multi-tool quote only]',
  ...Array.from(ADVERTISE_OFFER_CATALOG.values()).map((lbl) => `[Selected: ${lbl}]`),
  '[Newsletter Sponsor $199/issue]',
  '[Newsletter 4-Issue Flight $699]',
  '[Newsletter 12-Issue Flight $1,990]',
  '[Selected: Co-Research ($999/qtr) / Agency]',
  '[Selected: Verified Challenger GEO & TCO Pack - Co-Research ($999/qtr)]',
  '[Selected: Co-Research Challenger ($999/qtr)]',
  '[Selected: Agency 5-Slot Pack ($196/mo)]',
  '[Selected: Agency 10-Slot Pack ($343/mo)]',
]);
const ADVERTISE_SOURCE_RX = /^\/advertise(?:\/|$|\?|#)/i;
const ORIG_REF_RX = /\bGEO-\d{8}-[A-F0-9]{6}\b/i;

function isFixPackInquiry(tier, source, note) {
  return tier === 'custom' && source === '/submit/' &&
    note.startsWith('[1-CLICK OTO: $19 Self-Serve GEO Fix Pack + 72h Review | Tool: ');
}

// These buckets are shared between several prices. Never use them as invoices.
const SPONSOR_BUCKETS = new Map([
  ["agency_10_month", "custom"],
  ["agency_5_month", "custom"],
  ["research_999_qtr", "custom"],
  ["challenger_499_qtr", "growth_499_qtr"],
  ["premier_1999_qtr", "premier_1999_qtr"],
  ['rate_0', 'fast_track_49'], ['rate_1', 'featured_199'], ['rate_2', 'featured_199'], ['rate_3', 'custom'],
  ['rate_4', 'fast_track_49'], ['rate_5', 'featured_199'], ['rate_6', 'growth_499_qtr'], ['rate_7', 'custom'],
  ['rate_8', 'fast_track_49'], ['rate_9', 'custom'], ['rate_10', 'custom'], ['rate_11', 'custom'],
  ['newsletter_199_issue', 'featured_199'], ['newsletter_699_4x', 'custom'], ['newsletter_1990_12x', 'custom'],
  ['geo_sprint_1500', 'geo_sprint_1500'],
]);
const SPONSOR_ALIASES = new Map([
  ['rate_0', '[Selected: Tier 1 Mention ($49/mo)]'],
  ['rate_2', '[Selected: Growth Exposure Pack ($199/mo)]'],
  ['newsletter_199_issue', '[Newsletter Sponsor $199/issue]'],
  ['newsletter_699_4x', '[Newsletter 4-Issue Flight $699]'],
  ['newsletter_1990_12x', '[Newsletter 12-Issue Flight $1,990]'],
]);
// Exact display variants from the booking cards and planner. Never infer a code from prose.
const DESK_LABELS = new Map([
  ["[Selected: Newsletter Single Issue ($199/issue)]", "newsletter_199_issue"],
  ["[Selected: Newsletter 4-Issue Flight ($699 / 4 issues)]", "newsletter_699_4x"],
  ["[Selected: Newsletter 12-Issue Flight ($1,990 / 12 issues)]", "newsletter_1990_12x"],
  ["[Selected: Q1 2027 Jan Week 1 (Jan 5) - $199]", "newsletter_199_issue"],
  ["[Selected: Q1 2027 Jan Week 2 (Jan 12) - $199]", "newsletter_199_issue"],
  ["[Selected: Q1 2027 Jan Week 3 (Jan 19) - $199]", "newsletter_199_issue"],
  ["[Selected: Q1 2027 Jan Week 4 (Jan 26) - $199]", "newsletter_199_issue"],
  ["[Selected: Sitewide Premier Sponsor ($1,999/qtr)]", "premier_1999_qtr"],
  ["[Selected: Verified Challenger GEO & TCO Pack - Standard ($499/qtr)]", "challenger_499_qtr"],
  ["[Selected: Verified Challenger GEO & TCO Pack - Co-Research ($999/qtr)]", "research_999_qtr"],
  ["[Selected: $1,500 7-Day GEO Citation Sprint (6 Verifiable Deliverables)]", "geo_sprint_1500"],
  ["[Selected: Agency 5-Slot Pack ($196/mo)]", "agency_5_month"],
  ["[Selected: Agency 10-Slot Pack ($343/mo)]", "agency_10_month"],
  ["[Selected: Verified Challenger Pack ($499/qtr)]", "challenger_499_qtr"],
  ["[Selected: Co-Research Challenger ($999/qtr)]", "research_999_qtr"],
  ["[Selected: 7-Day GEO Citation Sprint ($1,500)]", "geo_sprint_1500"],
  ["[Selected: Newsletter Sponsor ($199/issue)]", "newsletter_199_issue"],
  ["[Selected: Newsletter 4-Issue ($699)]", "newsletter_699_4x"],
  ["[Selected: Newsletter 12-Issue ($1,990)]", "newsletter_1990_12x"],
  ["[Selected: Sitewide Premier ($1,999/qtr)]", "premier_1999_qtr"]
]);
function sponsorSummary({ sourcePage, packageTier, offerCode, note }) {
  const sponsorPage = /^\/advertise\/?(?:[?#]|$)/i.test(sourcePage);
  if (!offerCode) return sponsorPage ? { offerCode: null, offerReview: 'manual' } : {};
  const selectors = note.match(/\[(?:Selected:|Newsletter\b)[^\]]*\]/gi) || [];
  const prefix = SPONSOR_ALIASES.get(offerCode);
  const expected = '[Selected: ' + ADVERTISE_OFFER_CATALOG.get(offerCode) + ']';
  const matches = token => token === expected || DESK_LABELS.get(token) === offerCode;
  // The newsletter form adds both a product prefix and one selection (a date or a flight).
  const pair = offerCode.startsWith('newsletter_') && selectors.length === 2 &&
    selectors[0] === prefix && matches(selectors[1]) && note.startsWith(selectors.join(' '));
  const single = selectors.length === 1 && (selectors[0] === prefix || matches(selectors[0]));
  if (!sponsorPage || SPONSOR_BUCKETS.get(offerCode) !== packageTier ||
      (selectors.length && !single && !pair)) {
    return { offerCode: null, offerReview: 'conflict' };
  }
  return { offerCode, offerReview: 'catalog_inquiry' };
}

function classifyLeadNotification(leadRecord) {
  const tier = String(leadRecord?.packageTier || '').trim();
  const sourcePage = String(leadRecord?.sourcePage || '').trim().toLowerCase();
  const offerCode = String(leadRecord?.offerCode || '').trim();
  const note = String(leadRecord?.note || '').trim();

  if (isFixPackInquiry(tier, sourcePage, note)) {
    return { kind: 'advertise_inquiry', sendAdminAlert: true, subjectTag: 'AD INQUIRY', matchedOffer: '$19 GEO Fix Pack inquiry' };
  }
  if (PAID_ALERT_TIERS.has(tier)) {
    return {
      kind: 'paid_tier',
      sendAdminAlert: true,
      subjectTag: 'PAID LEAD',
      matchedOffer: offerCode && ADVERTISE_OFFER_CATALOG.has(offerCode) ? ADVERTISE_OFFER_CATALOG.get(offerCode) : null,
    };
  }

  // Strictly scoped to /advertise/ + validated offerCode or bracketed catalog prefix.
  // Never globally remap free /submit/ packageTier=custom as paid intent.
  if (ADVERTISE_SOURCE_RX.test(sourcePage)) {
    if (offerCode && ADVERTISE_OFFER_CATALOG.has(offerCode)) {
      return {
        kind: 'advertise_inquiry',
        sendAdminAlert: true,
        subjectTag: 'AD INQUIRY',
        matchedOffer: ADVERTISE_OFFER_CATALOG.get(offerCode),
      };
    }
    for (const prefix of ADVERTISE_VALID_NOTE_PREFIXES) {
      if (note.startsWith(prefix)) {
        return {
          kind: 'advertise_inquiry',
          sendAdminAlert: true,
          subjectTag: 'AD INQUIRY',
          matchedOffer: prefix,
        };
      }
    }
  }

  return { kind: 'free_submit', sendAdminAlert: false, subjectTag: 'LEAD', matchedOffer: null };
}

const BLOCKED_RECEIPT_LOCAL_RX = /^(no-?reply|mailer-daemon|postmaster|bounce|donotreply|admin@localhost)$/i;
const BLOCKED_RECEIPT_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'test.com',
  'localhost',
  'invalid',
  'mailinator.com',
  'guerrillamail.com',
  '10minutemail.com',
]);

function isSafeFounderReceiptEmail(email) {
  const clean = String(email || '').trim().toLowerCase();
  const at = clean.lastIndexOf('@');
  if (at <= 0 || at >= clean.length - 3) return false;
  const local = clean.slice(0, at);
  const dom = clean.slice(at + 1);
  if (BLOCKED_RECEIPT_LOCAL_RX.test(local)) return false;
  if (BLOCKED_RECEIPT_DOMAINS.has(dom) || dom.endsWith('.invalid') || dom.endsWith('.local') || dom.endsWith('.example')) {
    return false;
  }
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean);
}

function buildFounderReceiptEmail(leadRecord) {
  const audit = leadRecord.liveAudit || null;
  const llmsLine = audit
    ? audit.llmsTxtOk
      ? `PASS (HTTP ${audit.llmsTxtStatus})`
      : audit.llmsTxtSoft404
        ? `FAIL (HTTP ${audit.llmsTxtStatus} Soft-404 HTML instead of Markdown)`
        : audit.llmsTxtStatus > 0
          ? `FAIL (HTTP ${audit.llmsTxtStatus})`
          : 'UNREACHABLE (timeout >3.5s)'
    : 'Not scanned';
  const llmsFullLine = audit
    ? audit.llmsFullTxtOk
      ? `PASS (HTTP ${audit.llmsFullTxtStatus})`
      : audit.llmsFullTxtSoft404
        ? `FAIL (HTTP ${audit.llmsFullTxtStatus} Soft-404 HTML instead of Markdown)`
        : 'FAIL (Missing /llms-full.txt deep AI context)'
    : 'Not scanned';
  const ldLine = audit
    ? audit.hasJsonLd && audit.hasJsonLdGraph && audit.hasSoftwareAppSchema
      ? 'PASS (JSON-LD @graph + SoftwareApplication verified)'
      : audit.hasJsonLd
        ? 'WARN (Incomplete JSON-LD: missing @graph or SoftwareApplication binding)'
        : 'FAIL (Missing Schema.org JSON-LD @graph + SoftwareApplication)'
    : 'Not scanned';
  const pricingLine = audit
    ? audit.hasSsrPricing && audit.hasOfferSchema
      ? 'PASS (SSR pricing + Offer schema verified)'
      : audit.hasSsrPricing
        ? 'WARN (SSR pricing found, missing Offer schema)'
        : 'FAIL (No explicit SSR pricing or Offer schema detected in raw HTML)'
    : 'Not scanned';
  const robotsLine = audit
    ? audit.robotsBlockedCrawlers && audit.robotsBlockedCrawlers.length > 0
      ? `FAIL (Blocks ${audit.robotsBlockedCrawlers.join(', ')})`
      : audit.robotsExplicitAiAllow
        ? 'PASS (Explicit AI crawler allowances verified)'
        : 'WARN (Missing explicit Allow rules for GPTBot/OAI-SearchBot/PerplexityBot)'
    : 'Not scanned';

  const gapLines =
    audit && Array.isArray(audit.gaps) && audit.gaps.length > 0
      ? audit.gaps.map((g, i) => `  ${i + 1}. ${g}`).join('\n')
      : '  None detected on initial 3.5s edge scan.';

  if (['fast_track_49','featured_199'].includes(leadRecord.packageTier) && leadRecord.sourcePage === '/submit/') {
    const plan = leadRecord.packageTier === 'fast_track_49' ? 'Fast-Track ($49)' : 'Same-Day Spotlight ($199)';
    const method = leadRecord.billingPref === 'corporate_bank_invoice' ? 'bank transfer and invoice' : 'card link and invoice';
    const subject = `${plan} request received for ${leadRecord.domain} (${leadRecord.leadId})`;
    const lines = [
      `We received your ${plan} inquiry for ${leadRecord.domain}. Reference: ${leadRecord.leadId}.`,
      'This is not a payment confirmation. No charge was made through this form.',
      `Your preference is ${method}. We will confirm the scope and billing details separately.`,
      'If an invoice is needed, please provide the billing name when the editorial desk contacts you. Do not email card or bank credentials.',
      'UseAITools.me Editorial Desk',
    ];
    return { subject, text: lines.join('\n\n'), html: '<!doctype html><html lang="en"><body>' +
      lines.map(line => '<p>' + escapeXml(line) + '</p>').join('') + '</body></html>' };
  }
  const badgeAddOn = buildReceipt241BadgeAddOn(leadRecord);
  const isStudioBatch = leadRecord.receiptMode === 'studio_batch';
  const batchDomains =
    Array.isArray(leadRecord.submittedDomains24h) && leadRecord.submittedDomains24h.length > 0
      ? leadRecord.submittedDomains24h
      : [leadRecord.domain];

  const subject = isStudioBatch && !PAID_ALERT_TIERS.has(leadRecord.packageTier)
    ? `Multi-tool submission received (${batchDomains.length} domains) + Studio Batch Pass options (${leadRecord.leadId})`
    : `Submission received + live AI search check for ${leadRecord.domain} (${leadRecord.leadId})`;

  const displayDomains =
    batchDomains.length > 10
      ? `${batchDomains.slice(0, 10).join(', ')} (+${batchDomains.length - 10} more)`
      : batchDomains.join(', ');

  const paidRequest = PAID_ALERT_TIERS.has(leadRecord.packageTier);
  const closing = paidRequest
    ? 'Your request is recorded. This is not a payment confirmation. We will confirm scope and billing separately.'
    : 'No action needed if you prefer to remain in the standard free editorial queue.';
  const offerLinesText = paidRequest ? [] : isStudioBatch
    ? [
        'Submissions associated with this email in the last 24 hours: ' + displayDomains,
        'Optional studio plans, subject to eligibility and availability:',
        'Reply "149" for up to 5 tools ($149/yr, 12-month term).',
        'Reply "249" for up to 10 tools ($249/yr, 12-month term).',
        'Reply "399" for up to 15 tools ($399/yr, 12-month term).',
        'Request a written scope first. Billing options include formal PDF Invoice, Payoneer, or corporate card link.',
      ]
    : [
        'Standard review is free and normally takes 14-30 business days.',
        'Reply "49" for a one-time $49 Fast-Track Review in 24-48 hours. Full refund if not approved.',
        'Reply "199" to ask about the $199 homepage Spotlight for 30 days, subject to availability.',
        'We can send a formal PDF invoice after confirming the scope. Neither option guarantees search rankings or AI citations.',
      ];

  const text = [
    `Hi ${leadRecord.domain} team,`,
    '',
    `Your submission on UseAITools.me is confirmed and logged in our editorial queue (Ref: ${leadRecord.leadId}).`,
    '',
    `Live 3.5s AI Search & Citation Check for https://${leadRecord.domain}:`,
    `- /llms.txt: ${llmsLine}`,
    `- /llms-full.txt: ${llmsFullLine}`,
    `- Schema.org JSON-LD: ${ldLine}`,
    `- SSR Pricing & Offer: ${pricingLine}`,
    `- robots.txt AI Crawlers: ${robotsLine}`,
    audit ? `- Enterprise GEO Score: ${audit.score}/100 (Grade ${audit.grade})` : '',
    '',
    'Detected gaps:',
    gapLines,
    '',
    ...offerLinesText,
    '',
    badgeAddOn.textBlock,
    '',
    closing,
    '',
    'Best regards,',
    'UseAITools.me Editorial Desk',
    'https://useaitools.me/submit/',
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  const htmlGapItems =
    audit && Array.isArray(audit.gaps) && audit.gaps.length > 0
      ? audit.gaps.map((g) => `<li style="margin:4px 0;">${escapeXml(g)}</li>`).join('')
      : '<li>None detected on initial 3.5s edge scan.</li>';

  const offerBoxHtml = offerLinesText.map((line) => '<p>' + escapeXml(line) + '</p>').join('');

  const html = `<!doctype html>
<html lang="en">
<body style="margin:0;padding:20px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#0f172a;line-height:1.55;">
  <div style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:24px;">
    <p style="margin:0 0 12px;">Hi <strong>${escapeXml(leadRecord.domain)}</strong> team,</p>
    <p style="margin:0 0 14px;">Your submission on <strong>UseAITools.me</strong> is confirmed and logged in our editorial queue (Ref: <code>${escapeXml(leadRecord.leadId)}</code>).</p>
    <div style="padding:14px 16px;border-radius:10px;background:#f8fafc;border:1px solid #cbd5e1;margin-bottom:14px;font-size:13.5px;">
      <div style="font-weight:700;margin-bottom:6px;">Live 3.5s AI Search &amp; Citation Check for https://${escapeXml(leadRecord.domain)}</div>
      <div>&bull; <strong>/llms.txt:</strong> ${escapeXml(llmsLine)}</div>
      <div>&bull; <strong>/llms-full.txt:</strong> ${escapeXml(llmsFullLine)}</div>
      <div>&bull; <strong>Schema.org JSON-LD:</strong> ${escapeXml(ldLine)}</div>
      <div>&bull; <strong>SSR Pricing &amp; Offer:</strong> ${escapeXml(pricingLine)}</div>
      <div>&bull; <strong>robots.txt AI Crawlers:</strong> ${escapeXml(robotsLine)}</div>
      ${audit ? `<div>&bull; <strong>Enterprise GEO Score:</strong> ${escapeXml(audit.score)}/100 (Grade ${escapeXml(audit.grade)})</div>` : ''}
    </div>
    <div style="font-size:13.5px;margin-bottom:14px;">
      <strong>Detected gaps:</strong>
      <ul style="margin:6px 0 0;padding-left:20px;">${htmlGapItems}</ul>
    </div>
    ${offerBoxHtml}
    ${badgeAddOn.htmlBlock}
    <p style="margin:16px 0 0;font-size:13px;color:#475569;">${escapeXml(closing)}<br/>UseAITools.me Editorial Desk &middot; <a href="https://useaitools.me/submit/" style="color:#047857;">https://useaitools.me/submit/</a></p>
  </div>
</body>
</html>`;

  return { subject, text, html };
}

async function isEligiblePaidOtoUpgrade({ packageTier, workEmail, note }, env) {
  if (!PAID_OTO_TIERS.has(packageTier)) return false;
  if (ORIG_REF_RX.test(String(note || ''))) return true;
  const emailHash = await sha256ShortHex(String(workEmail || '').trim().toLowerCase());
  const seen = await kvGetJson(env, `geolead:email:${emailHash}`);
  if (seen) return true;
  const latest = (await kvGetJson(env, 'geolead:index:latest')) || [];
  return latest.some((x) => x && String(x.workEmail || '').toLowerCase() === workEmail);
}

async function checkAndIncrementLeadRateLimit(request, env, { now = new Date(), otoUpgrade = false, rateMap = fallbackDailyRateMap } = {}) {
  const baseLimit = Math.max(1, Number.parseInt(env?.PUBLIC_LEAD_HOURLY_LIMIT || '15', 10) || 15);
  const limit = otoUpgrade ? Math.max(10, baseLimit) : baseLimit;
  const ip =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'anonymous';
  const ipHash = await sha256ShortHex(ip);
  const hourBucket = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}T${String(now.getUTCHours()).padStart(2, '0')}`;
  const resetAt = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours() + 1, 0, 0),
  ).toISOString();
  const key = `${otoUpgrade ? 'geoleadoto' : 'geoleadrl'}:${ipHash}:${hourBucket}`;

  // Use isolate memory Map to avoid burning Cloudflare KV daily write quota (1,000/day free tier)
  const current = rateMap.get(key) || 0;
  if (current >= limit) {
    return { allowed: false, limit, remaining: 0, used: current, resetAt, ipHash, hourBucket, otoExempt: otoUpgrade };
  }

  const next = current + 1;
  if (rateMap.size > 2000) rateMap.clear();
  rateMap.set(key, next);
  return { allowed: true, limit, remaining: Math.max(0, limit - next), used: next, resetAt, ipHash, hourBucket, otoExempt: otoUpgrade };
}

function normalizeLeadDomain(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[/?#]/)[0]
    .replace(/:\d+$/, '');
  if (!cleaned || cleaned.length < 3 || cleaned.length > 253 || !cleaned.includes('.') || /\s/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

async function kvGetJson(env, key) {
  if (env?.RATE_LIMIT_KV) {
    const raw = await env.RATE_LIMIT_KV.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return fallbackLeadStore.has(key) ? JSON.parse(fallbackLeadStore.get(key)) : null;
}

async function kvPutJson(env, key, value, expirationTtl) {
  const serialized = JSON.stringify(value);
  if (env?.RATE_LIMIT_KV) {
    const opts = expirationTtl ? { expirationTtl } : undefined;
    await env.RATE_LIMIT_KV.put(key, serialized, opts);
  } else {
    fallbackLeadStore.set(key, serialized);
  }
}

function queueFounderReceipt(record, env) {
  return Boolean(String(env?.RESEND_API_KEY || '').trim() &&
    String(env?.ENABLE_FOUNDER_RECEIPT || 'true').trim().toLowerCase() !== 'false' &&
    record.sendFounderReceipt && isSafeFounderReceiptEmail(record.workEmail));
}

async function notifyLeadChannels(leadRecord, env, fetchImpl) {
  const tasks = [];
  const webhookUrl = String(env?.LEAD_NOTIFY_WEBHOOK_URL || '').trim();
  if (webhookUrl && /^https:\/\//i.test(webhookUrl)) {
    tasks.push(
      fetchImpl(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'geo_sprint_lead_captured', lead: leadRecord }),
      }).catch(() => null),
    );
  }
  const resendKey = String(env?.RESEND_API_KEY || '').trim();
  const notifyTo = String(env?.LEAD_NOTIFY_EMAIL || '').trim();
  const classification = classifyLeadNotification(leadRecord);
  const allowFreeAdminEmail = String(env?.SEND_FREE_ADMIN_EMAIL || 'false').trim().toLowerCase() === 'true';
  if (resendKey && notifyTo && (classification.sendAdminAlert || allowFreeAdminEmail)) {
    const notifyFrom = String(env?.LEAD_NOTIFY_FROM || 'alerts@useaitools.me').trim();
    const { offerReview } = sponsorSummary(leadRecord);
    // Legacy routing buckets can include a different amount from the selected rate.
    // Leave the subject intact until inbox filters support the inquiry-only format.
    const selected = offerReview === 'catalog_inquiry' && ADVERTISE_OFFER_CATALOG.get(leadRecord.offerCode);
    const brief = selected ? 'INQUIRY ONLY | ' + selected
      : offerReview === 'conflict' ? 'HOLD | Conflicting selection'
      : offerReview === 'manual' ? 'HOLD | No catalog code' : '';
    const routing = brief && env?.SPONSOR_INQUIRY_SUBJECT === 'true'
      ? '[NEW AD INQUIRY] ' + brief + ' |'
      : `[NEW ${classification.subjectTag} ${leadRecord.packageTier}]`;
    const subject = `${routing} ${leadRecord.domain} (${leadRecord.leadId})`;
    const text = [
      ...(brief ? [brief + ' | No payment verified. Do not invoice from the routing bucket.'] : []),
      `Lead ID: ${leadRecord.leadId}`,
      `Classification: ${classification.kind}`,
      ...(classification.kind === 'paid_tier' ? [
        'INQUIRY ONLY. No payment verified. Confirm scope, billing and ownership before invoicing.',
        'Use only the current request. Never infer a portfolio from IP, timing or an unverified email.',
      ] : []),
      `Received: ${leadRecord.receivedAt}`,
      `Email: ${leadRecord.workEmail}`,
      `Domain: ${leadRecord.domain}`,
      `Package Tier (routing bucket only): ${leadRecord.packageTier}`,
      ...(offerReview === 'conflict' ? ['HOLD: conflicting offer, route or selection. Inspect the full inquiry before quoting. No payment verified.'] : []),
      ...(offerReview === 'manual' ? ['No catalog code. Requires manual review of the original inquiry before quoting.'] : []),
      ...(offerReview === 'catalog_inquiry' && classification.matchedOffer ? [`Validated Offer: ${classification.matchedOffer}`] : []),
      ...(leadRecord.offerCode ? [`Offer Code: ${leadRecord.offerCode}`] : []),
      `Billing Pref: ${leadRecord.billingPref}`,
      `Source Page: ${leadRecord.sourcePage}`,
      `Country: ${leadRecord.country || 'unknown'}`,
      `Note: ${leadRecord.note || '(none)'}`,
      ...(classification.kind === 'advertise_inquiry'
        ? ['WARNING: Inquiry only. Reconcile sourcePage + full note against rate card before invoicing; NEVER auto-invoice from packageTier alone.']
        : []),
    ].join('\n');
    tasks.push(
      fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${resendKey}`,
        },
        body: JSON.stringify({ from: notifyFrom, to: [notifyTo], subject, text }),
      })
        .then((res) => {
          if (res?.ok) {
            console.log(JSON.stringify({ event: 'lead_resend_accepted', channel: 'admin_alert', leadId: leadRecord.leadId, status: res.status }));
          } else if (res) {
            console.warn(JSON.stringify({ event: 'lead_resend_non_2xx', channel: 'admin_alert', leadId: leadRecord.leadId, status: res.status }));
          }
          return res;
        })
        .catch(() => {
          console.warn(JSON.stringify({ event: 'lead_resend_error', channel: 'admin_alert', leadId: leadRecord.leadId, status: 'network_error' }));
          return null;
        }),
    );
  }
  const shouldSendFounderReceipt = queueFounderReceipt(leadRecord, env);
  if (!shouldSendFounderReceipt) {
    console.log(JSON.stringify({ event: 'lead_receipt_skipped', channel: 'founder_receipt', leadId: leadRecord.leadId }));
  }
  if (shouldSendFounderReceipt) {
    const receiptFrom = String(env?.LEAD_RECEIPT_FROM || 'UseAITools Editorial Desk <brief@mail.useaitools.me>').trim();
    const replyTo = String(env?.LEAD_RECEIPT_REPLY_TO || 'support@useaitools.me').trim();
    const { subject, text, html } = buildFounderReceiptEmail(leadRecord);
    tasks.push(
      fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${resendKey}`,
        },
        body: JSON.stringify({
          from: receiptFrom,
          to: [leadRecord.workEmail],
          reply_to: replyTo,
          subject,
          text,
          html,
        }),
      })
        .then((res) => {
          if (res?.ok) {
            console.log(JSON.stringify({ event: 'lead_resend_accepted', channel: 'founder_receipt', leadId: leadRecord.leadId, status: res.status }));
          } else if (res) {
            console.warn(JSON.stringify({ event: 'lead_resend_non_2xx', channel: 'founder_receipt', leadId: leadRecord.leadId, status: res.status }));
          }
          return res;
        })
        .catch(() => {
          console.warn(JSON.stringify({ event: 'lead_resend_error', channel: 'founder_receipt', leadId: leadRecord.leadId, status: 'network_error' }));
          return null;
        }),
    );
  }
  const revopsToken = String(env?.REVOPS_ADMIN_TOKEN || '').trim();
  const revopsUrl = String(env?.REVOPS_INGEST_URL || 'https://useaitools.me/api/revops/ingest').trim();
  const safePath = String(leadRecord.sourcePage || '/submit/').trim();
  const hasRevopsService = Boolean(env?.REVOPS_WORKER && typeof env.REVOPS_WORKER.fetch === 'function');
  if (
    revopsToken &&
    safePath.startsWith('/') &&
    !safePath.startsWith('//') &&
    (hasRevopsService || /^https:\/\//i.test(revopsUrl))
  ) {
    const revopsInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${revopsToken}`,
      },
      body: JSON.stringify({
        e: 'lead',
        p: safePath.slice(0, 120),
        c: `f:${String(leadRecord.packageTier || 'custom').slice(0, 44)}`,
        t: 'lead',
        u: 'direct',
        d: 'd',
        order_ref: leadRecord.leadId,
      }),
    };
    const transport = hasRevopsService ? 'service_binding' : 'https_fallback';
    const dispatchRevops = hasRevopsService
      ? () => env.REVOPS_WORKER.fetch('https://revops-internal/api/revops/ingest', revopsInit)
      : () => fetchImpl(revopsUrl, revopsInit);
    tasks.push(
      Promise.resolve()
        .then(dispatchRevops)
        .then((res) => {
          if (!res || !res.ok) {
            console.error(
              JSON.stringify({
                message: 'revops_lead_ingest_non_2xx',
                transport,
                status: res ? res.status : 0,
                order_ref: leadRecord.leadId,
                tier: String(leadRecord.packageTier || 'custom').slice(0, 44),
              }),
            );
          }
          return res;
        })
        .catch((err) => {
          console.error(
            JSON.stringify({
              message: 'revops_lead_ingest_error',
              transport,
              error: err instanceof Error ? err.message.slice(0, 160) : 'fetch_failed',
              order_ref: leadRecord.leadId,
              tier: String(leadRecord.packageTier || 'custom').slice(0, 44),
            }),
          );
          return null;
        }),
    );
  }
  if (tasks.length > 0) await Promise.allSettled(tasks);
}

async function isAdminAuthorized(request, env) {
  const adminToken = String(env?.LEAD_ADMIN_TOKEN || '').trim();
  const authHeader = request.headers.get('Authorization') || '';
  if (adminToken && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (await verifySecretTimingSafe(token, adminToken)) return true;
  }
  return isAuthorized(request, env);
}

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

async function checkAndIncrementPublicRateLimit(request, env, now = new Date(), rateMap = fallbackDailyRateMap) {
  const limit = Math.max(1, Number.parseInt(env?.PUBLIC_GEO_DAILY_LIMIT || '10', 10) || 10);
  const ip =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'anonymous';
  const ipHash = await sha256ShortHex(ip);
  const day = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
  const resetAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0)).toISOString();
  const key = `geoqc:${ipHash}:${day}`;

  // Keep read-only public scan counter in isolate memory to protect KV daily write quota (1,000/day free tier)
  const current = rateMap.get(key) || 0;
  if (current >= limit) {
    return { allowed: false, limit, remaining: 0, used: current, resetAt };
  }

  const next = current + 1;
  if (rateMap.size > 2000) rateMap.clear();
  rateMap.set(key, next);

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

export function createHandler({ fetchImpl = fetch, requireLeadStore = false } = {}) {
  const handlerRateMap = new Map();
  const ipReceiptTracker = new Map();
  const handleBadgeAndFlywheel = createBadgeFlywheelHandler({
    fetchImpl,
    runPublicGeoQuickCheck,
    safeFetch,
    validatePublicTargetUrl,
    isAdminAuthorized,
    readJsonBody,
  });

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
            version: SERVICE_VERSION,
            protocol: 'mcp-streamable-http',
            protocolVersion: MCP_PROTOCOL_VERSION,
            endpoints: [
              'GET /health',
              'GET /docs',
              'GET /openapi.yaml',
              'GET /.well-known/mcp.json',
              'POST /mcp',
              'POST /v1/public/geo-quick-check',
              'GET /v1/public/geo-quick-check?domain=example.com',
              'POST /v1/public/geo-sprint-lead',
              'POST /v1/public/geo-lead',
              'GET /v1/admin/geo-sprint-leads',
              'GET /v1/badge/geo/:domain.svg',
              'GET /v1/badge/tool/:slug.svg',
              'GET /v1/badge/rank/:week/:slug.svg',
              'GET /v1/badge/embed',
              'GET /api/badge/verify',
              'GET /v1/badge/verify',
              'POST /v1/badge/verify-backlink',
              'GET /v1/leaderboard/weekly',
              'POST /v1/leaderboard/vote',
              'POST /v1/admin/leaderboard/upsert',
              'POST /v1/claim/verify-badge',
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

        if (request.method === 'GET' && (url.pathname === '/docs' || url.pathname === '/docs/')) {
          return renderTrackADocsHtml(url.origin, { tools: TRACK_A_MCP_TOOLS });
        }

        if (request.method === 'GET' && url.pathname === '/robots.txt') {
          const robotsTxt = [
            'User-agent: *',
            'Allow: /',
            '',
            'User-agent: GPTBot',
            'Allow: /',
            '',
            'User-agent: OAI-SearchBot',
            'Allow: /',
            '',
            'User-agent: PerplexityBot',
            'Allow: /',
            '',
            'User-agent: ClaudeBot',
            'Allow: /',
            '',
          ].join('\n');
          return new Response(robotsTxt, {
            status: 200,
            headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600', ...CORS_HEADERS },
          });
        }

        if (request.method === 'GET' && url.pathname === '/llms.txt') {
          const llmsTxt = [
            '# UseAITools.me B2B AI-GEO Audit & Verified Badge API',
            '',
            '> Free 100-point AI-search readiness API and Streamable-HTTP MCP server scoring /llms.txt, /llms-full.txt, JSON-LD @graph, SSR pricing, and robots.txt AI crawler allowances.',
            '',
            '## Core Endpoints',
            `- [Interactive Docs](${url.origin}/docs): Quickstart curl and MCP configuration guides.`,
            `- [MCP Discovery Card](${url.origin}/.well-known/mcp.json): Machine-readable Streamable-HTTP tool manifest.`,
            `- [MCP Endpoint](${url.origin}/mcp): JSON-RPC 2.0 endpoint (5 free audits/day per IP, zero signup).`,
            `- [Live GEO Quick Check](${url.origin}/v1/public/geo-quick-check?domain=useaitools.me): Instant domain JSON report.`,
            `- [Verified SVG Badges](${url.origin}/v1/badge/embed?domain=useaitools.me): HTML, Markdown, and JSX badge snippets.`,
            '',
            '## Directory & Launch Plans (UseAITools.me)',
            '- [Live Web GEO Auditor](https://useaitools.me/audit/): Audit any B2B SaaS or AI domain online.',
            '- [Weekly AI Launch Leaderboard](https://useaitools.me/leaderboard/): Top verified AI tools ranked weekly.',
            '- [Fast-Track 48h Review ($49)](https://useaitools.me/submit/?tier=fast49): Express review plus custom /llms.txt & JSON-LD pack.',
            '- [Featured Launch Spotlight ($199 / 30d)](https://useaitools.me/submit/?tier=featured199): 30-day homepage spotlight and newsletter feature.',
            '',
          ].join('\n');
          return new Response(llmsTxt, {
            status: 200,
            headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600', ...CORS_HEADERS },
          });
        }

        if (request.method === 'GET' && url.pathname === '/.well-known/mcp.json') {
          return jsonResponse({
            schemaVersion: '1.0',
            name: 'useaitools-geo-audit-mcp',
            title: 'UseAITools.me B2B AI-GEO Audit, Leaderboard & Verified Badge MCP',
            version: SERVICE_VERSION,
            protocolVersion: MCP_PROTOCOL_VERSION,
            transport: { type: 'streamable-http', endpoint: `${url.origin}/mcp` },
            authentication: { type: 'optional', freeDailyQuota: 5 },
            tools: TRACK_A_MCP_TOOLS,
            homepage: 'https://useaitools.me/audit/',
          });
        }

        if (url.pathname === '/mcp') {
          if (request.method !== 'POST') {
            return jsonResponse({ ok: false, error: 'Method Not Allowed. Use POST JSON-RPC 2.0 on /mcp.' }, 405);
          }
          let rpc;
          try {
            rpc = await readJsonBody(request);
          } catch (err) {
            return jsonResponse(
              { jsonrpc: '2.0', id: null, error: { code: -32700, message: err instanceof Error ? err.message : 'Invalid JSON' } },
              400,
            );
          }
          if (!rpc || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
            return jsonResponse({ jsonrpc: '2.0', id: rpc?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' } }, 400);
          }
          const id = rpc.id ?? null;
          if (rpc.method === 'initialize') {
            return jsonResponse({
              jsonrpc: '2.0',
              id,
              result: {
                protocolVersion: MCP_PROTOCOL_VERSION,
                serverInfo: { name: 'useaitools-geo-audit-mcp', version: SERVICE_VERSION },
                capabilities: { tools: {} },
                instructions: 'Free tier: 5 live 100-pt B2B AI-GEO audits/day per IP. Fast-Track 48h Review + Custom /llms.txt & JSON-LD @graph pack ($49): https://useaitools.me/submit/?tier=fast49 | Docs: https://api.useaitools.me/docs',
              },
            });
          }
          if (rpc.method === 'notifications/initialized') {
            return new Response(null, { status: 202, headers: CORS_HEADERS });
          }
          if (rpc.method === 'ping') {
            return jsonResponse({ jsonrpc: '2.0', id, result: {} });
          }
          if (rpc.method === 'tools/list') {
            return jsonResponse({ jsonrpc: '2.0', id, result: { tools: TRACK_A_MCP_TOOLS } });
          }
          if (rpc.method !== 'tools/call') {
            return jsonResponse({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${rpc.method}` } });
          }

          const toolName = String(rpc?.params?.name || '');
          const args = rpc?.params?.arguments && typeof rpc.params.arguments === 'object' ? rpc.params.arguments : {};

          if (toolName === 'weekly-ai-tools-leaderboard') {
            const week = sanitizeWeek(args.week || '') || currentIsoWeek();
            const entries = (await kvGetJson(env, `lb:week:${week}`)) || [];
            const { organic, sponsored } = rankWeeklyEntries(entries);
            return jsonResponse({
              jsonrpc: '2.0',
              id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      ok: true,
                      week,
                      count: organic.length,
                      leaderboardUrl: 'https://useaitools.me/leaderboard/',
                      submitFastTrackUrl: 'https://useaitools.me/submit/?tier=fast49',
                      organic: organic.slice(0, 30),
                      sponsored,
                    }),
                  },
                ],
                isError: false,
              },
            });
          }

          if (toolName === 'geo-badge-embed-snippets') {
            const domain = String(args.domain || '').trim();
            if (!domain) {
              return jsonResponse({ jsonrpc: '2.0', id, error: { code: -32602, message: 'domain is required' } }, 400);
            }
            const embed = buildEmbedSnippets({
              domain,
              slug: args.slug || null,
              theme: args.theme || 'dark',
              style: args.style || 'pill',
            });
            return jsonResponse({
              jsonrpc: '2.0',
              id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify({
                      ok: true,
                      ...embed,
                      fastTrackUrl: 'https://useaitools.me/submit/?tier=fast49',
                    }),
                  },
                ],
                isError: false,
              },
            });
          }

          if (toolName === 'geo-ai-readiness-audit') {
            const domainInput = String(args.domain || args.url || '').trim();
            if (!domainInput) {
              return jsonResponse({ jsonrpc: '2.0', id, error: { code: -32602, message: 'domain is required' } }, 400);
            }
            const rl = await checkAndIncrementPublicRateLimit(
              request,
              { ...env, PUBLIC_GEO_DAILY_LIMIT: env?.MCP_GEO_DAILY_LIMIT || '5' },
              new Date(),
              handlerRateMap,
            );
            const rlHeaders = {
              'X-RateLimit-Limit': String(rl.limit),
              'X-RateLimit-Remaining': String(rl.remaining),
              'X-RateLimit-Reset': rl.resetAt,
            };
            if (!rl.allowed) {
              emitTrackAMcpPaywallEvent(env, ctx, fetchImpl, toolName, 429);
              return jsonResponse(
                {
                  jsonrpc: '2.0',
                  id,
                  error: {
                    code: -32029,
                    message: `Daily free GEO MCP audit limit (${rl.limit}/day) reached. Skip the queue & get custom /llms.txt + JSON-LD @graph delivery ($49 Express) at https://useaitools.me/submit/?tier=fast49 or book a full B2B GEO Sprint at https://useaitools.me/advertise/.`,
                    data: {
                      code: 'RATE_LIMIT_EXCEEDED',
                      limit: rl.limit,
                      remaining: 0,
                      resetAt: rl.resetAt,
                      fastTrackUrl: 'https://useaitools.me/submit/?tier=fast49',
                      enterpriseSprintUrl: 'https://useaitools.me/advertise/',
                    },
                  },
                },
                429,
                rlHeaders,
              );
            }
            const report = await runPublicGeoQuickCheck(domainInput, {
              fetchImpl,
              maxBytes: Math.min(Number(env?.MAX_FETCH_BYTES) || 524288, 262144),
            });
            const embed = buildEmbedSnippets({ domain: report.domain, theme: 'dark', style: 'pill' });
            return jsonResponse(
              {
                jsonrpc: '2.0',
                id,
                result: {
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        ok: true,
                        ...report,
                        verifiedBadgeSvgUrl: embed.badgeUrl,
                        fastTrackUrl: 'https://useaitools.me/submit/?tier=fast49',
                        badgesPortalUrl: 'https://useaitools.me/badges/',
                      }),
                    },
                  ],
                  isError: false,
                },
              },
              200,
              rlHeaders,
            );
          }

          return jsonResponse({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${toolName}` } });
        }

        const badgeRes = await handleBadgeAndFlywheel(request, env, ctx);
        if (badgeRes) return badgeRes;

        if (request.method === 'GET' && url.pathname === '/openapi.yaml') {
          return new Response(OPENAPI_YAML, {
            status: 200,
            headers: {
              'Content-Type': 'application/yaml; charset=utf-8',
              ...CORS_HEADERS,
            },
          });
        }

        if (request.method === 'GET' && url.pathname === '/openapi.json') {
          return jsonResponse({
            openapi: '3.1.0',
            info: {
              title: 'UseAITools.me B2B AI-GEO Audit, Verified Badge & KDP Preflight API',
              version: SERVICE_VERSION,
              description: 'Deterministic 100-point AI-GEO readiness audit (/llms.txt, /llms-full.txt, JSON-LD @graph, SSR pricing, robots.txt AI crawlers), live verified SVG badges, and KDP preflight calculations.',
            },
            servers: [{ url: url.origin }],
            paths: {
              '/health': { get: { summary: 'Service health check', responses: { '200': { description: 'OK' } } } },
              '/docs': { get: { summary: 'Interactive Track A HTML documentation', responses: { '200': { description: 'HTML docs' } } } },
              '/.well-known/mcp.json': { get: { summary: 'MCP discovery card', responses: { '200': { description: 'MCP manifest' } } } },
              '/mcp': { post: { summary: 'Streamable-HTTP MCP JSON-RPC 2.0 endpoint (5 free audits/day)', responses: { '200': { description: 'JSON-RPC response' }, '429': { description: 'Daily free quota reached' } } } },
              '/v1/public/geo-quick-check': { get: { summary: 'Live public 100-pt GEO audit for any domain', responses: { '200': { description: 'GEO audit JSON' } } } },
              '/v1/badge/embed': { get: { summary: 'HTML, Markdown, and JSX verified GEO SVG badge snippets', responses: { '200': { description: 'Embed snippets JSON' } } } },
              '/api/badge/verify': { get: { summary: 'Verify live backlink placement for queue-skip badge program', responses: { '200': { description: 'Verification JSON' } } } },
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

          const rl = await checkAndIncrementPublicRateLimit(request, env, new Date(), handlerRateMap);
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

        if (url.pathname === '/v1/public/geo-sprint-lead' || url.pathname === '/v1/public/geo-lead') {
          if (request.method !== 'POST') {
            return jsonResponse({ ok: false, error: 'Method Not Allowed. Use POST with application/json.' }, 405);
          }

          if (requireLeadStore && (!env?.RATE_LIMIT_KV?.get || !env.RATE_LIMIT_KV.put)) {
            return jsonResponse({ ok: false, error: 'Inquiry storage unavailable. Please contact support.' }, 503);
          }
          const body = await readJsonBody(request);
          const workEmail = String(body.workEmail || body.email || '').trim().toLowerCase();
          if (!workEmail || workEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(workEmail)) {
            return jsonResponse({ ok: false, error: 'Invalid workEmail. Provide a valid business email address.' }, 400);
          }

          const domain = normalizeLeadDomain(body.domain || body.url || '');
          if (!domain) {
            return jsonResponse({ ok: false, error: 'Invalid domain. Provide a valid domain name (e.g. acme.ai).' }, 400);
          }

          const packageTier = body.packageTier ? String(body.packageTier).trim() : 'geo_sprint_1500';
          if (!ALLOWED_PACKAGE_TIERS.has(packageTier)) {
            return jsonResponse(
              {
                ok: false,
                error: `Unsupported packageTier. Allowed values: ${Array.from(ALLOWED_PACKAGE_TIERS).join(', ')}.`,
              },
              400,
            );
          }

          const billingPref = body.billingPref ? String(body.billingPref).trim() : 'corporate_card_link';
          if (!ALLOWED_BILLING_PREFS.has(billingPref)) {
            return jsonResponse(
              {
                ok: false,
                error: `Unsupported billingPref. Allowed values: ${Array.from(ALLOWED_BILLING_PREFS).join(', ')}.`,
              },
              400,
            );
          }

          const note = body.note !== undefined ? String(body.note).trim().slice(0, 1000) : '';
          const sourcePage = body.sourcePage !== undefined ? String(body.sourcePage).trim().slice(0, 200) : '/advertise/';
          let offerCode = null;
          if (body.offerCode !== undefined && body.offerCode !== null && String(body.offerCode).trim() !== '') {
            const rawOfferCode = String(body.offerCode).trim();
            if (!ADVERTISE_OFFER_CATALOG.has(rawOfferCode)) {
              return jsonResponse(
                { ok: false, error: 'Unsupported offerCode.' },
                400,
              );
            }
            offerCode = rawOfferCode;
          }

          let auditSummary = null;
          if (body.auditSummary && typeof body.auditSummary === 'object' && !Array.isArray(body.auditSummary)) {
            const rawAudit = JSON.stringify(body.auditSummary);
            if (rawAudit.length > 16384) {
              return jsonResponse({ ok: false, error: 'auditSummary exceeds 16KB limit.' }, 400);
            }
            auditSummary = body.auditSummary;
          }

          // An unavailable history must never grant upgrade privileges or trigger duplicate receipts.
          let historyUnavailable = false;
          let otoUpgrade = false;
          try {
            otoUpgrade = await isEligiblePaidOtoUpgrade({ packageTier, workEmail, note }, env);
          } catch {
            historyUnavailable = true;
          }
          const rl = await checkAndIncrementLeadRateLimit(request, env, { otoUpgrade, rateMap: handlerRateMap });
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
                message: `Hourly booking submission limit (${rl.limit}/hour) reached. Please try again after ${rl.resetAt}.`,
                rateLimit: { limit: rl.limit, remaining: 0, resetAt: rl.resetAt },
              },
              429,
              rlHeaders,
            );
          }

          const fixInquiry = isFixPackInquiry(packageTier, sourcePage.toLowerCase(), note);
          const isSubmitFlow = !fixInquiry && sourcePage.toLowerCase().startsWith('/submit');
          let liveAudit = null;
          if (isSubmitFlow && !otoUpgrade) {
            liveAudit = await runSubmitLiveAudit(domain, { fetchImpl, timeoutMs: 3500 });
          }

          const now = new Date();
          const dateCompact = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}`;
          const dateDash = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
          const suffix = (await sha256ShortHex(`${workEmail}:${domain}:${now.toISOString()}:${Math.random()}`))
            .slice(0, 6)
            .toUpperCase();
          const leadId = `GEO-${dateCompact}-${suffix}`;
          const receivedAt = now.toISOString();

          const emailHash = await sha256ShortHex(workEmail);
          const emailStateKey = `geolead:email:${emailHash}`;
          let prevEmailState = null;
          try {
            prevEmailState = await kvGetJson(env, emailStateKey);
          } catch {
            historyUnavailable = true;
          }
          const prevDomains = Array.isArray(prevEmailState?.domains)
            ? prevEmailState.domains.filter((d) => typeof d === 'string' && d.trim())
            : prevEmailState?.domain
              ? [String(prevEmailState.domain)]
              : [];
          const alreadySentDomainReceipt = prevDomains.includes(domain);
          const submittedDomains24h = Array.from(new Set([...prevDomains, domain])).slice(0, 50);
          const studioReceiptAlreadySent = Boolean(prevEmailState?.studioReceiptSent);

          // Per-IP hourly free receipt guard (stops multi-email same-IP studios from burning Resend daily quota)
          const ipHourKey = `${rl.ipHash}:${rl.hourBucket}`;
          const prevIpState = ipReceiptTracker.get(ipHourKey) || { sentCount: 0 };
          const isFreeTier = !PAID_ALERT_TIERS.has(packageTier);

          let sendFounderReceipt = false;
          let receiptMode = 'none';
          if (isSubmitFlow && !otoUpgrade) {
            if (historyUnavailable) {
              receiptMode = 'suppressed_history_unavailable';
            } else if (alreadySentDomainReceipt) {
              sendFounderReceipt = false;
              receiptMode = 'suppressed_domain_dedupe';
            } else if (isFreeTier && (prevIpState.sentCount >= 2 || studioReceiptAlreadySent)) {
              sendFounderReceipt = false;
              receiptMode = 'suppressed_ip_quota_guard';
            } else if (submittedDomains24h.length >= 2) {
              if (!studioReceiptAlreadySent && (!isFreeTier || prevIpState.sentCount < 2)) {
                sendFounderReceipt = true;
                receiptMode = 'studio_batch';
              } else {
                sendFounderReceipt = false;
                receiptMode = 'suppressed_whale_dedupe';
              }
            } else {
              sendFounderReceipt = true;
              receiptMode = 'single';
            }
          }

          const leadRecord = {
            leadId,
            receivedAt,
            workEmail,
            domain,
            packageTier,
            offerCode,
            billingPref,
            note,
            sourcePage,
            auditSummary,
            liveAudit,
            sendFounderReceipt,
            receiptMode,
            // Only list domains belonging to the same emailHash in founder emails (prevents shared-NAT cross-email bleed)
            submittedDomains24h,
            ipHash: rl.ipHash,
            country: request.headers.get('cf-ipcountry') || null,
          };

          // Minimal KV writes (2-3 puts max, down from 6) to stay safely inside Cloudflare KV free daily write limit
          const leadTtl = 180 * 24 * 60 * 60;
          // One authoritative item per accepted request. Secondary caches are not the commit point.
          const reportAux = stage => console.warn(JSON.stringify({ event: 'lead_aux_failed', leadId, stage }));
          try {
            await kvPutJson(env, `geolead:item:${leadId}`, leadRecord, leadTtl);
          } catch {
            console.error(JSON.stringify({ event: 'lead_store_unconfirmed', leadId }));
            return jsonResponse({ ok: false, error: 'Could not confirm your inquiry. Please contact support with this reference.', leadId }, 503, rlHeaders);
          }
          if (historyUnavailable) reportAux('history');
          if (ipReceiptTracker.size > 2000) ipReceiptTracker.clear();
          if (!fixInquiry) ipReceiptTracker.set(ipHourKey, {
            sentCount: prevIpState.sentCount + (sendFounderReceipt && isFreeTier ? 1 : 0),
          });


          const nextStudioFlag = studioReceiptAlreadySent || (sendFounderReceipt && receiptMode === 'studio_batch');
          const emailStateChanged =
            !prevEmailState ||
            !alreadySentDomainReceipt ||
            nextStudioFlag !== studioReceiptAlreadySent;
          if (!historyUnavailable && !fixInquiry && emailStateChanged) {
            try {
              await kvPutJson(
                env,
                emailStateKey,
                {
                  leadId,
                  domain,
                  receivedAt,
                  domains: submittedDomains24h,
                  studioReceiptSent: nextStudioFlag,
                },
                24 * 60 * 60,
              );
            } catch {
              reportAux('dedupe');
              leadRecord.sendFounderReceipt = false;
              leadRecord.receiptMode = 'suppressed_dedupe_unavailable';
            }
          }

          const summaryEntry = {
            ...sponsorSummary(leadRecord),
            leadId,
            receivedAt,
            workEmail,
            domain,
            packageTier,
            billingPref,
            sourcePage,
            score: typeof auditSummary?.score === 'number' ? auditSummary.score : null,
            grade: typeof auditSummary?.grade === 'string' ? auditSummary.grade : null,
            failedCount: typeof auditSummary?.failedCount === 'number' ? auditSummary.failedCount : null,
          };

          try {
            const latest = (await kvGetJson(env, 'geolead:index:latest')) ?? [];
            if (!Array.isArray(latest)) throw new Error('Invalid lead index');
            const nextLatest = [summaryEntry, ...latest.filter((x) => x && x.leadId !== leadId)].slice(0, 200);
            await kvPutJson(env, 'geolead:index:latest', nextLatest, leadTtl);
          } catch {
            reportAux('index');
          }

          console.log(
            JSON.stringify({
              message: 'geo_sprint_lead_captured',
              leadId,
              domain,
              packageTier,
              billingPref,
              sourcePage,
            }),
          );

          const notifyPromise = notifyLeadChannels(leadRecord, env, fetchImpl);
          if (ctx && typeof ctx.waitUntil === 'function') {
            ctx.waitUntil(notifyPromise);
          } else {
            await notifyPromise;
          }

          return jsonResponse(
            {
              ok: true,
              leadId,
              receivedAt,
              sla: '24h',
              liveAudit,
              receiptQueued: queueFounderReceipt(leadRecord, env),
              receiptMode: leadRecord.receiptMode,
              submittedDomainsCount24h: fixInquiry ? 0 : submittedDomains24h.length,
              message: isSubmitFlow && isFreeTier
                ? 'Submission received for standard editorial review. No payment required.'
                : 'Inquiry received. We will confirm scope and billing separately within 24 hours.',
            },
            201,
            rlHeaders,
          );
        }

        if (url.pathname === '/v1/admin/geo-sprint-leads') {
          if (request.method !== 'GET') {
            return jsonResponse({ ok: false, error: 'Method Not Allowed. Use GET.' }, 405);
          }
          const allowed = await isAdminAuthorized(request, env);
          if (!allowed) {
            return jsonResponse({ ok: false, error: 'Unauthorized: valid admin token or proxy secret required.' }, 401);
          }
          const leadId = url.searchParams.get('leadId');
          if (leadId) {
            const item = await kvGetJson(env, `geolead:item:${leadId.trim()}`);
            if (!item) return jsonResponse({ ok: false, error: 'Lead not found.' }, 404);
            return jsonResponse({ ok: true, lead: item });
          }
          const dateParam = url.searchParams.get('date');
          if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
            const latest = (await kvGetJson(env, 'geolead:index:latest')) || [];
            const filtered = latest.filter((x) => x && String(x.receivedAt || '').startsWith(dateParam));
            const leads = filtered.length > 0 ? filtered : (await kvGetJson(env, `geolead:index:${dateParam}`)) || [];
            return jsonResponse({ ok: true, indexKey: `geolead:index:${dateParam}`, count: leads.length, leads });
          }
          const leads = (await kvGetJson(env, 'geolead:index:latest')) || [];
          return jsonResponse({ ok: true, indexKey: 'geolead:index:latest', count: leads.length, leads });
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

export default createHandler({ requireLeadStore: true });
