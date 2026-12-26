/**
 * UseAITools.me Dynamic SVG Badge Renderer & Embed Snippet Builder
 * Zero external dependencies, deterministic text width sizing, strict XML/XSS escaping.
 * Pure B2B useaitools.me property. Zero tracking scripts, zero cookies.
 */

export const SITE_ORIGIN = 'https://useaitools.me';
export const BADGE_API_ORIGIN = 'https://api.useaitools.me';

const DOMAIN_RX = /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const SLUG_RX = /^[a-z0-9][a-z0-9-]{0,95}$/i;
const WEEK_RX = /^20\d{2}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;

export function escapeXml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    // Strip ASCII control characters invalid in XML 1.0
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

export function sanitizeSlug(raw) {
  const clean = String(raw || '').trim().toLowerCase().replace(/\.svg$/i, '');
  return SLUG_RX.test(clean) ? clean : null;
}

export function sanitizeDomain(raw) {
  let clean = String(raw || '').trim().toLowerCase().replace(/\.svg$/i, '');
  clean = clean.replace(/^https?:\/\//, '').split(/[/?#]/)[0].replace(/:\d+$/, '');
  if (clean.startsWith('www.')) clean = clean.slice(4);
  if (!DOMAIN_RX.test(clean)) return null;
  if (clean === 'localhost' || clean.endsWith('.local') || clean.endsWith('.internal')) return null;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(clean)) return null;
  return clean;
}

export function sanitizeWeek(raw) {
  const clean = String(raw || '').trim().toUpperCase();
  return WEEK_RX.test(clean) ? clean : null;
}

export function currentIsoWeek(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function normalizeTheme(raw) {
  return String(raw || '').toLowerCase() === 'light' ? 'light' : 'dark';
}

export function normalizeStyle(raw) {
  const s = String(raw || '').toLowerCase();
  if (s === 'flat' || s === 'compact' || s === 'pill') return s;
  return 'pill';
}

/**
 * Approximate monospace/system-sans glyph width so SVG labels never clip or leave huge gaps
 * without requiring server-side font rasterizers.
 */
export function measureTextPx(text, fontSize = 11.5, bold = false) {
  const str = String(text || '');
  let em = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if ('ilIj1.,:;|!\'` '.includes(ch)) em += 0.30;
    else if ('frt-()[]{}/\\'.includes(ch)) em += 0.40;
    else if ('mwMW@%&'.includes(ch)) em += 0.86;
    else if (/[A-Z]/.test(ch)) em += 0.67;
    else if (/[0-9]/.test(ch)) em += 0.58;
    else em += 0.55;
  }
  const weightScale = bold ? 1.04 : 1.0;
  return Math.ceil(em * fontSize * weightScale);
}

export function resolveGradeMeta(score, explicitGrade) {
  const hasNum = typeof score === 'number' && Number.isFinite(score);
  const clamped = hasNum ? Math.max(0, Math.min(100, Math.round(score))) : null;
  const grade = explicitGrade
    ? String(explicitGrade).toUpperCase().slice(0, 2)
    : clamped === null
      ? '?'
      : clamped >= 90
        ? 'A'
        : clamped >= 75
          ? 'B'
          : clamped >= 55
            ? 'C'
            : clamped >= 35
              ? 'D'
              : 'F';

  if (clamped === null) {
    return { score: null, grade: '?', accentDark: '#94a3b8', accentLight: '#475569', bgDark: '#1e293b', bgLight: '#f1f5f9', statusText: 'PENDING' };
  }
  if (clamped >= 75) {
    return { score: clamped, grade, accentDark: '#10b981', accentLight: '#047857', bgDark: '#064e3b', bgLight: '#ecfdf5', statusText: `${clamped}/100 ${grade}` };
  }
  if (clamped >= 55) {
    return { score: clamped, grade, accentDark: '#f59e0b', accentLight: '#b45309', bgDark: '#451a03', bgLight: '#fffbeb', statusText: `${clamped}/100 ${grade}` };
  }
  return { score: clamped, grade, accentDark: '#f87171', accentLight: '#b91c1c', bgDark: '#450a0a', bgLight: '#fef2f2', statusText: `${clamped}/100 ${grade}` };
}

function getPalette(theme) {
  if (theme === 'light') {
    return {
      bg: '#ffffff',
      border: '#047857',
      divider: '#cbd5e1',
      textPrimary: '#0f172a',
      textBrand: '#047857',
      textMuted: '#475569',
      checkBg: '#047857',
      checkFg: '#ffffff',
    };
  }
  return {
    bg: '#0f172a',
    border: '#10b981',
    divider: '#334155',
    textPrimary: '#f8fafc',
    textBrand: '#6ee7b7',
    textMuted: '#cbd5e1',
    checkBg: '#10b981',
    checkFg: '#04130e',
  };
}

/**
 * Render a crisp SVG verification badge for:
 * - GEO live score (`score` provided)
 * - Verified directory listing (`kind: 'verified'`)
 * - Weekly launch leaderboard rank (`kind: 'rank'`, `rank`, `week`)
 */
export function renderVerifiedGeoBadgeSvg({
  kind = 'geo',
  score = null,
  grade = null,
  rank = null,
  week = null,
  label = 'UseAITools.me',
  theme = 'dark',
  style = 'pill',
} = {}) {
  const safeTheme = normalizeTheme(theme);
  const safeStyle = normalizeStyle(style);
  const pal = getPalette(safeTheme);
  const meta = resolveGradeMeta(score, grade);

  let prefixText = 'Verified on';
  let brandText = String(label || 'UseAITools.me').slice(0, 24);
  let rightText = meta.score !== null ? `GEO ${meta.score}/100 (${meta.grade})` : 'GEO PENDING';
  let accentFg = safeTheme === 'light' ? meta.accentLight : meta.accentDark;
  let accentBg = safeTheme === 'light' ? meta.bgLight : meta.bgDark;

  if (kind === 'verified') {
    prefixText = 'Verified on';
    rightText = meta.score !== null ? `GEO ${meta.score} ${meta.grade}` : '2027 LISTED';
    if (meta.score === null) {
      accentFg = pal.textBrand;
      accentBg = safeTheme === 'light' ? '#ecfdf5' : '#064e3b';
    }
  } else if (kind === 'rank') {
    const safeWeek = sanitizeWeek(week) || currentIsoWeek();
    const numericRank = Number.isInteger(rank) && rank > 0 && rank <= 999 ? rank : null;
    prefixText = numericRank ? `Weekly #${numericRank}` : 'Weekly Launch';
    brandText = 'UseAITools.me';
    rightText = safeWeek;
    if (numericRank === 1) {
      accentFg = safeTheme === 'light' ? '#92400e' : '#fcd34d';
      accentBg = safeTheme === 'light' ? '#fef3c7' : '#451a03';
    } else if (numericRank === 2 || numericRank === 3) {
      accentFg = safeTheme === 'light' ? '#047857' : '#6ee7b7';
      accentBg = safeTheme === 'light' ? '#ecfdf5' : '#064e3b';
    } else {
      accentFg = pal.textBrand;
      accentBg = safeTheme === 'light' ? '#f0fdf4' : '#0f2922';
    }
  }

  const fontFam = '-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif';

  if (safeStyle === 'compact') {
    const height = 22;
    const leftText = kind === 'rank' && Number.isInteger(rank) ? `UseAITools #${rank}` : 'UseAITools GEO';
    const compactRight = kind === 'rank'
      ? (sanitizeWeek(week) || currentIsoWeek())
      : (meta.score !== null ? `${meta.score}/100 ${meta.grade}` : (kind === 'verified' ? 'VERIFIED' : 'PENDING'));
    const leftW = measureTextPx(leftText, 11, true) + 18;
    const rightW = measureTextPx(compactRight, 11, true) + 16;
    const totalW = leftW + rightW;
    const aria = escapeXml(`${leftText} ${compactRight}`);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${height}" viewBox="0 0 ${totalW} ${height}" role="img" aria-label="${aria}">`,
      `<title>${aria}</title>`,
      `<rect x="0.5" y="0.5" width="${totalW - 1}" height="${height - 1}" rx="4" fill="${pal.bg}" stroke="${pal.border}" stroke-width="1"/>`,
      `<path d="M${leftW} 1 H${totalW - 4} Q${totalW - 1} 1 ${totalW - 1} 4 V${height - 4} Q${totalW - 1} ${height - 1} ${totalW - 4} ${height - 1} H${leftW} Z" fill="${accentBg}"/>`,
      `<line x1="${leftW}" y1="1" x2="${leftW}" y2="${height - 1}" stroke="${pal.divider}" stroke-width="1"/>`,
      `<text x="${leftW / 2}" y="15" text-anchor="middle" fill="${pal.textPrimary}" font-family="${fontFam}" font-size="11" font-weight="700">${escapeXml(leftText)}</text>`,
      `<text x="${leftW + rightW / 2}" y="15" text-anchor="middle" fill="${accentFg}" font-family="${fontFam}" font-size="11" font-weight="800">${escapeXml(compactRight)}</text>`,
      `</svg>`,
    ].join('');
  }

  if (safeStyle === 'flat') {
    const height = 28;
    const leftLabel = `${prefixText} ${brandText}`;
    const iconPad = 24;
    const leftW = iconPad + measureTextPx(leftLabel, 11.5, true) + 12;
    const rightW = measureTextPx(rightText, 11.5, true) + 18;
    const totalW = leftW + rightW;
    const aria = escapeXml(`${leftLabel} - ${rightText}`);
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${height}" viewBox="0 0 ${totalW} ${height}" role="img" aria-label="${aria}">`,
      `<title>${aria}</title>`,
      `<rect x="0.5" y="0.5" width="${totalW - 1}" height="${height - 1}" rx="6" fill="${pal.bg}" stroke="${pal.border}" stroke-width="1.2"/>`,
      `<path d="M${leftW} 1 H${totalW - 6} Q${totalW - 1} 1 ${totalW - 1} 6 V${height - 6} Q${totalW - 1} ${height - 1} ${totalW - 6} ${height - 1} H${leftW} Z" fill="${accentBg}"/>`,
      `<line x1="${leftW}" y1="1" x2="${leftW}" y2="${height - 1}" stroke="${pal.divider}" stroke-width="1"/>`,
      `<circle cx="14" cy="${height / 2}" r="7" fill="${pal.checkBg}"/>`,
      `<path d="M10.7 14.2 L13.1 16.5 L17.6 11.6" fill="none" stroke="${pal.checkFg}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`,
      `<text x="26" y="18" fill="${pal.textPrimary}" font-family="${fontFam}" font-size="11.5" font-weight="600">${escapeXml(prefixText)} <tspan font-weight="800" fill="${pal.textBrand}">${escapeXml(brandText)}</tspan></text>`,
      `<text x="${leftW + rightW / 2}" y="18" text-anchor="middle" fill="${accentFg}" font-family="${fontFam}" font-size="11.5" font-weight="800">${escapeXml(rightText)}</text>`,
      `</svg>`,
    ].join('');
  }

  // Default: modern G2 / Product Hunt style two-line pill badge (height 44px)
  const height = 44;
  const topW = measureTextPx(prefixText.toUpperCase(), 9.2, true);
  const botW = measureTextPx(brandText, 13.5, true);
  const leftTextW = Math.max(topW, botW);
  const leftW = 38 + leftTextW + 14;
  const rightTopText = kind === 'rank' ? 'LEADERBOARD' : 'LIVE GEO SCORE';
  const rightBotText = kind === 'rank' ? rightText : (meta.score !== null ? `${meta.score}/100 · ${meta.grade}` : (kind === 'verified' ? '2027 LISTED' : 'PENDING'));
  const rightW = Math.max(measureTextPx(rightTopText, 8.8, true), measureTextPx(rightBotText, 12.5, true)) + 24;
  const totalW = leftW + rightW;
  const aria = escapeXml(`${prefixText} ${brandText} - ${rightTopText} ${rightBotText}`);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${height}" viewBox="0 0 ${totalW} ${height}" role="img" aria-label="${aria}">`,
    `<title>${aria}</title>`,
    `<rect x="0.75" y="0.75" width="${totalW - 1.5}" height="${height - 1.5}" rx="10" fill="${pal.bg}" stroke="${pal.border}" stroke-width="1.5"/>`,
    `<path d="M${leftW} 1.5 H${totalW - 10} Q${totalW - 1.5} 1.5 ${totalW - 1.5} 10 V${height - 10} Q${totalW - 1.5} ${height - 1.5} ${totalW - 10} ${height - 1.5} H${leftW} Z" fill="${accentBg}"/>`,
    `<line x1="${leftW}" y1="6" x2="${leftW}" y2="${height - 6}" stroke="${pal.divider}" stroke-width="1"/>`,
    `<circle cx="21" cy="${height / 2}" r="10.5" fill="${pal.checkBg}"/>`,
    `<path d="M16.2 22.3 L19.6 25.6 L26.0 18.6" fill="none" stroke="${pal.checkFg}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`,
    `<text x="38" y="17" fill="${pal.textMuted}" font-family="${fontFam}" font-size="9.2" font-weight="700" letter-spacing="0.6">${escapeXml(prefixText.toUpperCase())}</text>`,
    `<text x="38" y="33" fill="${pal.textBrand}" font-family="${fontFam}" font-size="13.5" font-weight="800">${escapeXml(brandText)}</text>`,
    `<text x="${leftW + rightW / 2}" y="17" text-anchor="middle" fill="${pal.textMuted}" font-family="${fontFam}" font-size="8.8" font-weight="700" letter-spacing="0.5">${escapeXml(rightTopText)}</text>`,
    `<text x="${leftW + rightW / 2}" y="33" text-anchor="middle" fill="${accentFg}" font-family="${fontFam}" font-size="12.5" font-weight="800">${escapeXml(rightBotText)}</text>`,
    `</svg>`,
  ].join('');
}

export function renderBadgeErrorFallbackSvg({ label = 'UseAITools.me', theme = 'dark', style = 'pill' } = {}) {
  return renderVerifiedGeoBadgeSvg({
    kind: 'verified',
    score: null,
    label,
    theme,
    style,
  });
}

export function getBadgeDimensions(style = 'pill') {
  const s = normalizeStyle(style);
  if (s === 'compact') return { height: 22 };
  if (s === 'flat') return { height: 28 };
  return { height: 44 };
}

/**
 * Deterministic weak ETag string derived from SVG payload (Web Crypto-free fast FNV-1a 64-bit style).
 */
export function computeSvgEtag(svgText) {
  let h1 = 0xdeadbeef ^ svgText.length;
  let h2 = 0x41c6ce57 ^ svgText.length;
  for (let i = 0; i < svgText.length; i++) {
    const ch = svgText.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `W/"${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}"`;
}

/**
 * Generate zero-JS embed snippets for founders (HTML, Markdown, React/JSX, Pure-HTML CSP-safe fallback).
 */
export function buildEmbedSnippets({
  slug = null,
  domain = null,
  toolName = null,
  theme = 'dark',
  style = 'pill',
  week = null,
  rank = null,
} = {}) {
  const safeSlug = sanitizeSlug(slug);
  const safeDomain = sanitizeDomain(domain);
  const safeTheme = normalizeTheme(theme);
  const safeStyle = normalizeStyle(style);
  const safeWeek = sanitizeWeek(week);
  const { height } = getBadgeDimensions(safeStyle);

  let badgeUrl;
  let targetUrl;
  let altText;

  if (safeWeek && safeSlug) {
    badgeUrl = `${BADGE_API_ORIGIN}/v1/badge/rank/${safeWeek}/${safeSlug}.svg?theme=${safeTheme}&style=${safeStyle}`;
    targetUrl = `${SITE_ORIGIN}/leaderboard/?week=${encodeURIComponent(safeWeek)}&tool=${encodeURIComponent(safeSlug)}`;
    altText = `${toolName || safeSlug} - Weekly #${Number.isInteger(rank) ? rank : ''} AI Launch on UseAITools.me (${safeWeek})`.replace(/\s+/g, ' ').trim();
  } else if (safeDomain) {
    badgeUrl = `${BADGE_API_ORIGIN}/v1/badge/geo/${safeDomain}.svg?theme=${safeTheme}&style=${safeStyle}`;
    targetUrl = safeSlug
      ? `${SITE_ORIGIN}/tool/${safeSlug}/`
      : `${SITE_ORIGIN}/audit/?d=${encodeURIComponent(safeDomain)}`;
    altText = `Verified on UseAITools.me - Live GEO Score for ${safeDomain}`;
  } else {
    const finalSlug = safeSlug || 'your-tool';
    badgeUrl = `${BADGE_API_ORIGIN}/v1/badge/tool/${finalSlug}.svg?theme=${safeTheme}&style=${safeStyle}`;
    targetUrl = `${SITE_ORIGIN}/tool/${finalSlug}/`;
    altText = `Verified 2027 Listing on UseAITools.me`;
  }

  const escAlt = escapeXml(altText);
  const escBadgeUrl = escapeXml(badgeUrl);
  const escTargetUrl = escapeXml(targetUrl);

  const html = `<a href="${escTargetUrl}" target="_blank" rel="noopener"><img src="${escBadgeUrl}" alt="${escAlt}" height="${height}" loading="lazy" decoding="async" style="border:0;height:${height}px;width:auto;" /></a>`;
  const markdown = `[![${altText.replace(/[\[\]]/g, '')}](${badgeUrl})](${targetUrl})`;
  const jsx = `<a href="${escTargetUrl}" target="_blank" rel="noopener">\n  <img src="${escBadgeUrl}" alt="${escAlt}" height={${height}} loading="lazy" decoding="async" style={{ border: 0, height: ${height}, width: 'auto' }} />\n</a>`;

  const pureHtmlFallback = safeTheme === 'light'
    ? `<a href="${escTargetUrl}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:8px;padding:7px 13px;border-radius:8px;background:#ffffff;color:#0f172a;font:700 12.5px/1 system-ui,sans-serif;text-decoration:none;border:1.5px solid #047857;"><span style="color:#047857;">&#10003;</span> Verified on UseAITools.me</a>`
    : `<a href="${escTargetUrl}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:8px;padding:7px 13px;border-radius:8px;background:#0f172a;color:#f8fafc;font:700 12.5px/1 system-ui,sans-serif;text-decoration:none;border:1px solid #10b981;"><span style="color:#10b981;">&#10003;</span> Verified on UseAITools.me</a>`;

  return {
    badgeUrl,
    targetUrl,
    altText,
    theme: safeTheme,
    style: safeStyle,
    height,
    snippets: {
      html,
      markdown,
      jsx,
      pureHtmlFallback,
    },
  };
}
