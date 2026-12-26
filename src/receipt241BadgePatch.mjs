/**
 * Drop-in upgrade block for kdp-geo-micro-api/src/worker.mjs -> buildFounderReceiptEmail(leadRecord) (#241)
 * Adds the dynamic "Verified on UseAITools.me - Live GEO Score" SVG badge + copy-paste HTML embed
 * + Weekly AI Launch & GEO Leaderboard CTA inside every free /submit/ founder receipt email.
 *
 * Compliance:
 * - Fixed-term monthly/annual wording only
 * - Plain ASCII hyphens only
 * - Pure B2B useaitools.me links only
 * - Voluntary badge for free queue priority triage (never required for paid tiers)
 */

import { buildEmbedSnippets, currentIsoWeek, escapeXml, sanitizeDomain } from './badgeRenderer.mjs';

export function buildReceipt241BadgeAddOn(leadRecord) {
  const domain = sanitizeDomain(leadRecord?.domain || '') || 'yourtool.ai';
  const leadId = String(leadRecord?.leadId || 'PENDING').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 32);
  const score = typeof leadRecord?.liveAudit?.score === 'number' ? Math.round(leadRecord.liveAudit.score) : null;
  const grade = leadRecord?.liveAudit?.grade ? String(leadRecord.liveAudit.grade).slice(0, 2) : null;
  const week = currentIsoWeek();

  const embedDark = buildEmbedSnippets({ domain, theme: 'dark', style: 'pill' });
  const embedLight = buildEmbedSnippets({ domain, theme: 'light', style: 'pill' });
  const generatorUrl = `https://useaitools.me/badges/?domain=${encodeURIComponent(domain)}&ref=${encodeURIComponent(leadId)}`;
  const leaderboardUrl = `https://useaitools.me/leaderboard/?week=${encodeURIComponent(week)}&utm_source=receipt241&utm_medium=email`;

  const scorePhrase = score !== null ? `${score}/100 (Grade ${grade || '?'})` : 'pending live scan';

  const textLines = [
    '----------------------------------------------------------------',
    'FREE PRIORITY BOOST: Live GEO Score Badge (Zero JS / Zero Cost)',
    '----------------------------------------------------------------',
    `Your live badge is already generated for ${domain} (${scorePhrase}):`,
    `Preview SVG: ${embedDark.badgeUrl}`,
    '',
    'Paste this 1-line HTML on your homepage or footer to move ahead in our free editorial queue (100% optional, no obligations):',
    embedDark.snippets.html,
    '',
    `Switch to Light theme, Markdown, React JSX, or verify your badge live:`,
    generatorUrl,
    '',
    `WEEKLY AI LAUNCH & GEO LEADERBOARD (${week}):`,
    `Track this week's Top 3 Sprint & rally your team: ${leaderboardUrl}`,
    'Reply "49" to enter THIS week via 24-48h Fast-Track Review + llms.txt & JSON-LD starter pack.',
    'Reply "199" for the 30-day Featured Launch Spotlight + #1 Category Top Slot + /llms-full.txt index.',
  ];

  const htmlBlock = `
<div style="margin:20px 0;padding:18px;border:1.5px solid #047857;border-radius:12px;background:#f0fdf4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#0f172a;">
  <div style="font-size:11px;font-weight:800;letter-spacing:0.04em;color:#047857;text-transform:uppercase;margin-bottom:6px;">Free Queue Priority Boost &middot; Optional Zero-JS Badge</div>
  <h3 style="margin:0 0 8px;font-size:16px;color:#0f172a;">Embed Your Live GEO Score Badge (${escapeXml(scorePhrase)})</h3>
  <p style="margin:0 0 12px;font-size:13px;line-height:1.5;color:#334155;">Place this lightweight SVG badge on your homepage or footer for priority free-queue triage. Zero tracking scripts, zero cost, auto-updates from our edge cache every 6 hours.</p>
  <p style="margin:0 0 12px;">
    <a href="${escapeXml(embedDark.targetUrl)}" target="_blank" rel="noopener"><img src="${escapeXml(embedDark.badgeUrl)}" alt="${escapeXml(embedDark.altText)}" height="44" style="border:0;height:44px;width:auto;" /></a>
  </p>
  <div style="background:#0f172a;color:#e2e8f0;padding:10px 12px;border-radius:8px;font-family:Consolas,Menlo,monospace;font-size:11.5px;word-break:break-all;margin-bottom:10px;">${escapeXml(embedDark.snippets.html)}</div>
  <p style="margin:0 0 12px;font-size:12.5px;">
    <a href="${escapeXml(generatorUrl)}" style="color:#047857;font-weight:700;">Light theme / Markdown / JSX &amp; Verify Badge Live &rarr;</a>
  </p>
  <div style="border-top:1px solid #bbf7d0;padding-top:10px;font-size:12.5px;color:#334155;line-height:1.5;">
    <strong>Weekly AI Launch &amp; GEO Leaderboard (${escapeXml(week)}):</strong>
    <a href="${escapeXml(leaderboardUrl)}" style="color:#047857;font-weight:700;">View live rankings &amp; sprint rules &rarr;</a><br />
    Need to enter this week's sprint before Monday 00:00 UTC? Reply <strong>"49"</strong> (24-48h Fast-Track + llms.txt &amp; JSON-LD code) or <strong>"199"</strong> (30-day Featured Spotlight, fixed-term, cancel anytime).
  </div>
</div>`.trim();

  return {
    domain,
    week,
    badgeUrlDark: embedDark.badgeUrl,
    badgeUrlLight: embedLight.badgeUrl,
    generatorUrl,
    leaderboardUrl,
    textBlock: textLines.join('\n'),
    htmlBlock,
  };
}
