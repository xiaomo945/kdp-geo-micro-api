const DEFAULT_MAX_FETCH_BYTES = 524288;
const DEFAULT_TIMEOUT_MS = 5000;

function isPrivateOrReservedIpv4(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const parts = m.slice(1).map(Number);
  if (parts.some((n) => n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && (b === 0 || b === 2)) return true;
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true;
  if (a >= 224) return true;
  return false;
}

function isDisallowedHostname(rawHost) {
  const host = String(rawHost || '').toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain') ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }
  if (host.startsWith('[') || host.includes(':')) return true;
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host) || /^0[0-7]+$/.test(host)) return true;
  if (isPrivateOrReservedIpv4(host)) return true;
  return !host.includes('.');
}

export function validatePublicTargetUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Invalid URL format. Provide an explicit http:// or https:// URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}". Only http and https are allowed.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed.');
  }
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    throw new Error(`Port "${parsed.port}" is not allowed; only standard HTTP/HTTPS ports are permitted.`);
  }
  if (isDisallowedHostname(parsed.hostname)) {
    throw new Error(`Target host "${parsed.hostname}" is private, loopback, or non-public.`);
  }
  return parsed;
}

export async function readTextBounded(response, maxBytes = DEFAULT_MAX_FETCH_BYTES) {
  if (!response?.body || typeof response.body.getReader !== 'function') {
    const raw = typeof response?.text === 'function' ? await response.text() : '';
    const encoder = new TextEncoder();
    const bytes = encoder.encode(raw);
    const truncated = bytes.byteLength > maxBytes;
    const sliced = truncated ? new TextDecoder().decode(bytes.subarray(0, maxBytes)) : raw;
    return { text: sliced, byteSize: Math.min(bytes.byteLength, maxBytes), truncated };
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - total;
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        truncated = true;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    if (truncated) {
      try {
        await reader.cancel();
      } catch {
        // Best-effort cancellation on capped streams.
      }
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    text: new TextDecoder().decode(merged),
    byteSize: total,
    truncated,
  };
}

export async function safeFetch(urlInput, { timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_FETCH_BYTES, fetchImpl = fetch, headers = {} } = {}) {
  let currentUrl = validatePublicTargetUrl(urlInput);
  const clampedTimeout = Math.max(500, Math.min(8000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

  for (let hop = 0; hop <= 3; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), clampedTimeout);
    let response;
    try {
      response = await fetchImpl(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'HippoGeoAuditor/1.0 (+https://useaitools.me/tools/llms-txt-generator/)',
          ...headers,
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location || hop === 3) {
        return { response, finalUrl: currentUrl.toString(), ...(await readTextBounded(response, maxBytes)) };
      }
      currentUrl = validatePublicTargetUrl(new URL(location, currentUrl).toString());
      continue;
    }

    const bodyInfo = await readTextBounded(response, maxBytes);
    return {
      response,
      finalUrl: response.url || currentUrl.toString(),
      ...bodyInfo,
    };
  }
  throw new Error('Too many redirects');
}

export function parseLlmsTxt(rawText, byteSize, url, ok) {
  if (!ok) {
    return {
      present: false,
      url,
      hasH1: false,
      linkCount: 0,
      byteSize: 0,
    };
  }
  const text = String(rawText || '');
  const hasH1 = /^#\s+\S+/m.test(text);
  const linkMatches = text.match(/\[[^\]]+\]\(https?:\/\/[^)\s]+\)/g) || [];
  return {
    present: text.trim().length > 0,
    url,
    hasH1,
    linkCount: linkMatches.length,
    byteSize,
  };
}

function isBotDisallowed(robotsText, targetAgent) {
  const lines = String(robotsText || '').split(/\r?\n/);
  const rulesByAgent = new Map();
  let activeAgents = [];
  let seenRuleSinceAgents = false;

  for (const rawLine of lines) {
    const clean = rawLine.replace(/#.*$/, '').trim();
    if (!clean) continue;
    const idx = clean.indexOf(':');
    if (idx === -1) continue;
    const key = clean.slice(0, idx).trim().toLowerCase();
    const val = clean.slice(idx + 1).trim();

    if (key === 'user-agent') {
      if (seenRuleSinceAgents) {
        activeAgents = [];
        seenRuleSinceAgents = false;
      }
      activeAgents.push(val.toLowerCase());
      if (!rulesByAgent.has(val.toLowerCase())) rulesByAgent.set(val.toLowerCase(), []);
    } else if ((key === 'disallow' || key === 'allow') && activeAgents.length > 0) {
      seenRuleSinceAgents = true;
      for (const agent of activeAgents) {
        rulesByAgent.get(agent).push({ key, path: val });
      }
    }
  }

  const specific = rulesByAgent.get(targetAgent.toLowerCase());
  const applicable = specific && specific.length > 0 ? specific : rulesByAgent.get('*') || [];
  let rootBlocked = false;
  for (const rule of applicable) {
    if (rule.key === 'disallow' && rule.path === '/') rootBlocked = true;
    if (rule.key === 'allow' && rule.path === '/') rootBlocked = false;
  }
  return rootBlocked;
}

export function parseRobotsTxt(robotsText, present) {
  if (!present) {
    return {
      present: false,
      allowsGPTBot: true,
      allowsClaudeBot: true,
      allowsPerplexityBot: true,
    };
  }
  return {
    present: true,
    allowsGPTBot: !isBotDisallowed(robotsText, 'gptbot'),
    allowsClaudeBot: !isBotDisallowed(robotsText, 'claudebot'),
    allowsPerplexityBot: !isBotDisallowed(robotsText, 'perplexitybot'),
  };
}

export function parseHtmlSignals(html, finalUrl, responseHeaders) {
  const body = String(html || '');
  const canonicalMatch = body.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i)
    || body.match(/<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i);
  const canonical = canonicalMatch ? canonicalMatch[1].trim() : null;

  let canonicalMatchesOrigin = false;
  if (canonical) {
    try {
      canonicalMatchesOrigin = new URL(canonical).origin === new URL(finalUrl).origin;
    } catch {
      canonicalMatchesOrigin = false;
    }
  }

  const jsonLdTypes = [];
  for (const match of body.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(match[1]);
      const items = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed['@graph'])
          ? parsed['@graph']
          : [parsed];
      for (const item of items) {
        if (item && item['@type']) {
          if (Array.isArray(item['@type'])) jsonLdTypes.push(...item['@type'].map(String));
          else jsonLdTypes.push(String(item['@type']));
        }
      }
    } catch {
      // Ignore malformed third-party JSON-LD blocks cleanly.
    }
  }

  const cspHeader = responseHeaders?.get?.('content-security-policy') || '';
  const hasBlockingCspHeader = Boolean(
    cspHeader &&
      /script-src/i.test(cspHeader) &&
      !/googlesyndication\.com|\*/i.test(cspHeader)
  );
  const detectedAdsenseTag = /ca-pub-\d{10,}/i.test(body);

  return {
    canonical,
    canonicalMatchesOrigin,
    jsonLdTypes: [...new Set(jsonLdTypes)],
    hasBlockingCspHeader,
    detectedAdsenseTag,
  };
}

function extractMetaTagContent(html, attrName, attrValue) {
  const escaped = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reA = new RegExp(`<meta[^>]+${attrName}=["']${escaped}["'][^>]*content=["']([^"']*)["']`, 'i');
  const reB = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*${attrName}=["']${escaped}["']`, 'i');
  const match = html.match(reA) || html.match(reB);
  return match ? match[1].trim() : null;
}

export function parseArticle50Signals(html, responseHeaders) {
  const body = String(html || '');
  const metaDisclosure =
    extractMetaTagContent(body, 'name', 'ai-disclosure') ||
    extractMetaTagContent(body, 'property', 'article:ai_disclosure') ||
    null;
  const provenanceStandard =
    extractMetaTagContent(body, 'name', 'ai-provenance-standard') ||
    extractMetaTagContent(body, 'name', 'c2pa') ||
    null;

  const domDisclosure = /data-article-50=["']true["']|class=["'][^"']*uat-ai-disclosure[^"']*["']|EU AI Act Art\.?\s*50/i.test(body);
  const iptcTrainedAlgorithmicMedia = /trainedAlgorithmicMedia|digitalSourceType/i.test(body);
  const c2paReference = /\bc2pa\b|ContentCredentials|contentcredentials\.org/i.test(body);

  const robotsHeader = responseHeaders?.get?.('x-robots-tag') || '';
  const robotsMeta = extractMetaTagContent(body, 'name', 'robots') || '';
  const noaiDirective = /\bnoai\b|\bnoimageai\b/i.test(`${robotsHeader} ${robotsMeta}`);

  const signals = [];
  if (metaDisclosure) signals.push(`meta:ai-disclosure=${metaDisclosure}`);
  if (provenanceStandard) signals.push(`meta:ai-provenance-standard=${provenanceStandard}`);
  if (domDisclosure) signals.push('dom:article-50-disclosure');
  if (iptcTrainedAlgorithmicMedia) signals.push('iptc:trainedAlgorithmicMedia');
  if (c2paReference) signals.push('provenance:c2pa');
  if (noaiDirective) signals.push('robots:noai');

  return {
    detected: signals.length > 0,
    metaDisclosure,
    provenanceStandard,
    domDisclosure,
    iptcTrainedAlgorithmicMedia,
    c2paReference,
    noaiDirective,
    signals,
    inspector_url: 'https://useaiimage.com/',
  };
}

export async function auditSiteGeo(
  {
    url,
    checkLlmsTxt = true,
    checkRobots = true,
    checkAdsenseCsp = true,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  },
  { fetchImpl = fetch, maxBytes = DEFAULT_MAX_FETCH_BYTES } = {}
) {
  const target = validatePublicTargetUrl(url);
  const origin = target.origin;

  const pageFetch = await safeFetch(target.toString(), { timeoutMs, maxBytes, fetchImpl });
  const llmsUrl = `${origin}/llms.txt`;
  const robotsUrl = `${origin}/robots.txt`;

  const [llmsFetch, robotsFetch] = await Promise.all([
    checkLlmsTxt
      ? safeFetch(llmsUrl, { timeoutMs, maxBytes, fetchImpl }).catch(() => null)
      : Promise.resolve(null),
    checkRobots
      ? safeFetch(robotsUrl, { timeoutMs, maxBytes, fetchImpl }).catch(() => null)
      : Promise.resolve(null),
  ]);

  const llmsTxt = checkLlmsTxt
    ? parseLlmsTxt(
        llmsFetch?.text,
        llmsFetch?.byteSize || 0,
        llmsUrl,
        Boolean(llmsFetch && llmsFetch.response.ok && !/text\/html/i.test(llmsFetch.response.headers.get('content-type') || ''))
      )
    : null;

  const robotsTxt = checkRobots
    ? parseRobotsTxt(robotsFetch?.text || '', Boolean(robotsFetch && robotsFetch.response.ok))
    : null;

  const htmlSignals = parseHtmlSignals(pageFetch.text, pageFetch.finalUrl, pageFetch.response.headers);
  const article50 = parseArticle50Signals(pageFetch.text, pageFetch.response.headers);

  let score = 0;
  const recommendations = [];

  if (pageFetch.response.status >= 200 && pageFetch.response.status < 300) score += 20;
  else recommendations.push(`Target URL returned HTTP ${pageFetch.response.status}; ensure 200 OK before indexing.`);

  if (checkLlmsTxt && llmsTxt) {
    if (llmsTxt.present) {
      score += 20;
      if (llmsTxt.hasH1) score += 5;
      else recommendations.push('Add a top-level "# Site Name" H1 heading to /llms.txt.');
      if (llmsTxt.linkCount >= 3) score += 5;
      else recommendations.push('Include at least 3 Markdown resource links in /llms.txt for AI crawlers.');
    } else {
      recommendations.push('Missing /llms.txt (generate a compliant spec at https://useaitools.me/tools/llms-txt-generator/).');
    }
  } else {
    score += 30;
  }

  if (checkRobots && robotsTxt) {
    if (robotsTxt.allowsGPTBot && robotsTxt.allowsClaudeBot && robotsTxt.allowsPerplexityBot) {
      score += 20;
    } else {
      const blocked = [];
      if (!robotsTxt.allowsGPTBot) blocked.push('GPTBot');
      if (!robotsTxt.allowsClaudeBot) blocked.push('ClaudeBot');
      if (!robotsTxt.allowsPerplexityBot) blocked.push('PerplexityBot');
      recommendations.push(`robots.txt blocks AI crawlers: ${blocked.join(', ')}.`);
    }
  } else {
    score += 20;
  }

  if (htmlSignals.canonicalMatchesOrigin) score += 10;
  else recommendations.push('Add a self-referencing <link rel="canonical" href="..."> matching the site origin.');

  if (htmlSignals.jsonLdTypes.length > 0) score += 10;
  else recommendations.push('Add Schema.org JSON-LD (<script type="application/ld+json">) metadata.');

  if (checkAdsenseCsp) {
    if (!htmlSignals.hasBlockingCspHeader) score += 10;
    else recommendations.push('Content-Security-Policy header omits googlesyndication.com in script-src and may block AdSense.');
  } else {
    score += 10;
  }

  if (recommendations.length === 0) {
    recommendations.push('All core GEO, llms.txt, and AdSense checks passed.');
  }

  return {
    auditedUrl: pageFetch.finalUrl,
    httpStatus: pageFetch.response.status,
    score: Math.max(0, Math.min(100, score)),
    truncatedHtml: pageFetch.truncated,
    ...(llmsTxt ? { llmsTxt } : {}),
    ...(robotsTxt ? { robotsTxt } : {}),
    htmlSignals,
    article50,
    recommendations,
    generator_tool_url: 'https://useaitools.me/tools/llms-txt-generator/',
  };
}

export async function auditArticle50Compliance(
  { url, timeoutMs = DEFAULT_TIMEOUT_MS },
  { fetchImpl = fetch, maxBytes = DEFAULT_MAX_FETCH_BYTES } = {}
) {
  const target = validatePublicTargetUrl(url);
  const pageFetch = await safeFetch(target.toString(), { timeoutMs, maxBytes, fetchImpl });
  const htmlSignals = parseHtmlSignals(pageFetch.text, pageFetch.finalUrl, pageFetch.response.headers);
  const article50 = parseArticle50Signals(pageFetch.text, pageFetch.response.headers);

  let score = 0;
  const recommendations = [];

  if (pageFetch.response.status >= 200 && pageFetch.response.status < 300) score += 20;
  else recommendations.push(`Target URL returned HTTP ${pageFetch.response.status}; ensure 200 OK before auditing.`);

  if (article50.metaDisclosure || article50.provenanceStandard) {
    score += 30;
  } else {
    recommendations.push('Missing machine-readable <meta name="ai-disclosure"> or <meta name="ai-provenance-standard"> tag for EU AI Act Article 50.');
  }

  if (article50.domDisclosure) {
    score += 25;
  } else {
    recommendations.push('Add a visible Article 50 transparency block (e.g. WordPress shortcode [ai_disclosure]) on AI-assisted/generated pages.');
  }

  if (article50.iptcTrainedAlgorithmicMedia || article50.c2paReference) {
    score += 15;
  } else {
    recommendations.push('Include IPTC DigitalSourceType (trainedAlgorithmicMedia) / C2PA provenance metadata; verify image bytes at https://useaiimage.com/.');
  }

  if (htmlSignals.canonicalMatchesOrigin || article50.noaiDirective) {
    score += 10;
  } else {
    recommendations.push('Add a canonical URL matching site origin or explicit AI crawler directives.');
  }

  const verdict = score >= 60 ? 'PASS' : score >= 30 ? 'REVIEW' : 'MISSING';
  if (recommendations.length === 0) {
    recommendations.push('EU AI Act Article 50 HTML, meta, and provenance signals verified.');
  }

  return {
    auditedUrl: pageFetch.finalUrl,
    httpStatus: pageFetch.response.status,
    score: Math.max(0, Math.min(100, score)),
    verdict,
    truncatedHtml: pageFetch.truncated,
    article50,
    canonicalMatchesOrigin: htmlSignals.canonicalMatchesOrigin,
    recommendations,
    inspector_tool_url: 'https://useaiimage.com/',
    wp_plugin_url: 'https://github.com/xiaomo945/useaitools-llms-txt-geo',
  };
}

function stripTags(raw) {
  return String(raw || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export async function extractStructuredSignals(
  { url, timeoutMs = DEFAULT_TIMEOUT_MS },
  { fetchImpl = fetch, maxBytes = DEFAULT_MAX_FETCH_BYTES } = {}
) {
  const target = validatePublicTargetUrl(url);
  const pageFetch = await safeFetch(target.toString(), { timeoutMs, maxBytes, fetchImpl });
  const body = String(pageFetch.text || '');
  const htmlSignals = parseHtmlSignals(body, pageFetch.finalUrl, pageFetch.response.headers);
  const article50 = parseArticle50Signals(body, pageFetch.response.headers);

  const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const langMatch = body.match(/<html[^>]+lang=["']([^"']+)["']/i);
  const h1 = [...body.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => stripTags(m[1])).filter(Boolean).slice(0, 5);
  const h2 = [...body.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => stripTags(m[1])).filter(Boolean).slice(0, 15);

  return {
    auditedUrl: pageFetch.finalUrl,
    httpStatus: pageFetch.response.status,
    title: titleMatch ? stripTags(titleMatch[1]) : null,
    metaDescription: extractMetaTagContent(body, 'name', 'description'),
    lang: langMatch ? langMatch[1].trim() : null,
    canonicalUrl: htmlSignals.canonical,
    canonicalMatchesOrigin: htmlSignals.canonicalMatchesOrigin,
    openGraph: {
      title: extractMetaTagContent(body, 'property', 'og:title'),
      description: extractMetaTagContent(body, 'property', 'og:description'),
      type: extractMetaTagContent(body, 'property', 'og:type'),
      image: extractMetaTagContent(body, 'property', 'og:image'),
    },
    headings: { h1, h2 },
    jsonLdTypes: htmlSignals.jsonLdTypes,
    article50Detected: article50.detected,
    detectedAdsenseTag: htmlSignals.detectedAdsenseTag,
    truncatedHtml: pageFetch.truncated,
  };
}

function isSoft404PlainText(fetchRes) {
  if (!fetchRes || !fetchRes.response?.ok) return false;
  const ct = (fetchRes.response.headers.get('content-type') || '').toLowerCase();
  const sample = String(fetchRes.text || '').trim().slice(0, 512).toLowerCase();
  if (ct.includes('text/html') || sample.startsWith('<!doctype html') || sample.startsWith('<html')) {
    return true;
  }
  return false;
}

function inspectJsonLdBlocks(html) {
  const body = String(html || '');
  const types = [];
  let hasGraph = false;
  for (const match of body.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed['@graph'])) {
        hasGraph = true;
      }
      const items = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.['@graph'])
          ? parsed['@graph']
          : [parsed];
      for (const item of items) {
        if (item && item['@type']) {
          if (Array.isArray(item['@type'])) types.push(...item['@type'].map(String));
          else types.push(String(item['@type']));
        }
      }
    } catch {
      // Ignore malformed third-party JSON-LD cleanly.
    }
  }
  return { hasGraph, types: [...new Set(types)] };
}

function inspectPricingSsr(html, httpStatus) {
  const raw = String(html || '');
  const visibleText = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const priceMatches = visibleText.match(/(?:\$|USD\s*|€|£)\s?\d{1,4}(?:,\d{3})*(?:\.\d{2})?(?:\s*(?:\/|\bper\b)\s*(?:mo|month|yr|year|seat|user))?/gi) || [];
  const hasCadence = /\b(?:per month|\/mo|\/month|per year|\/yr|annually|monthly|starter|pro|enterprise|free tier)\b/i.test(visibleText);
  const hasExplicitPrice = priceMatches.length > 0;
  const hasContactSalesOnly = !hasExplicitPrice && /\b(?:contact sales|book a demo|request pricing|custom pricing)\b/i.test(visibleText);
  const hasJsOnlyShellRisk = visibleText.length < 250 && /<div[^>]+id=["'](?:root|app|__next)["']/i.test(raw);

  const signals = [];
  if (hasExplicitPrice) signals.push(`ssr_prices:${priceMatches.slice(0, 4).join(', ')}`);
  if (hasCadence) signals.push('billing_cadence_visible');
  if (hasContactSalesOnly) signals.push('opaque_contact_sales_only');
  if (hasJsOnlyShellRisk) signals.push('spa_empty_shell_risk');

  return {
    detected: Boolean(httpStatus >= 200 && httpStatus < 300 && hasExplicitPrice && hasCadence),
    partial: Boolean(httpStatus >= 200 && httpStatus < 300 && (hasExplicitPrice || hasCadence)),
    hasExplicitPrice,
    hasCadence,
    hasContactSalesOnly,
    hasJsOnlyShellRisk,
    signals,
  };
}

export function normalizeDomainToOrigin(rawInput) {
  let clean = String(rawInput || '').trim();
  if (!clean) {
    throw new Error('domain is required (e.g. "acme.ai").');
  }
  if (!/^https?:\/\//i.test(clean)) {
    clean = `https://${clean}`;
  }
  const parsed = validatePublicTargetUrl(clean);
  return {
    domain: parsed.hostname.toLowerCase(),
    origin: parsed.origin,
  };
}

export async function runPublicGeoQuickCheck(
  rawDomainOrUrl,
  { fetchImpl = fetch, timeoutMs = 4500, maxBytes = 262144 } = {}
) {
  const startedAt = Date.now();
  const { domain, origin } = normalizeDomainToOrigin(rawDomainOrUrl);

  const homeUrl = `${origin}/`;
  const robotsUrl = `${origin}/robots.txt`;
  const llmsUrl = `${origin}/llms.txt`;
  const llmsFullUrl = `${origin}/llms-full.txt`;
  const pricingUrl = `${origin}/pricing`;

  const [homeFetch, robotsFetch, llmsFetch, llmsFullFetch, pricingFetch] = await Promise.all([
    safeFetch(homeUrl, { timeoutMs, maxBytes, fetchImpl }).catch((err) => ({ error: err.message })),
    safeFetch(robotsUrl, { timeoutMs, maxBytes, fetchImpl }).catch(() => null),
    safeFetch(llmsUrl, { timeoutMs, maxBytes, fetchImpl }).catch(() => null),
    safeFetch(llmsFullUrl, { timeoutMs, maxBytes, fetchImpl }).catch(() => null),
    safeFetch(pricingUrl, { timeoutMs, maxBytes, fetchImpl }).catch(() => null),
  ]);

  // 1. robots.txt AI crawler allowances
  const robotsPresent = Boolean(robotsFetch && robotsFetch.response?.ok && !isSoft404PlainText(robotsFetch));
  const robotsParsed = parseRobotsTxt(robotsFetch?.text || '', robotsPresent);
  const blockedCrawlers = [];
  if (!robotsParsed.allowsGPTBot) blockedCrawlers.push('GPTBot');
  if (!robotsParsed.allowsClaudeBot) blockedCrawlers.push('ClaudeBot');
  if (!robotsParsed.allowsPerplexityBot) blockedCrawlers.push('PerplexityBot');

  const robotsScore = blockedCrawlers.length === 0 ? 20 : blockedCrawlers.length === 1 ? 10 : 0;
  const robotsCheck = {
    status: blockedCrawlers.length === 0 ? 'pass' : 'fail',
    score: robotsScore,
    maxScore: 20,
    present: robotsPresent,
    allowsGPTBot: robotsParsed.allowsGPTBot,
    allowsClaudeBot: robotsParsed.allowsClaudeBot,
    allowsPerplexityBot: robotsParsed.allowsPerplexityBot,
    blockedCrawlers,
    url: robotsUrl,
    detail:
      blockedCrawlers.length === 0
        ? robotsPresent
          ? 'robots.txt allows GPTBot, ClaudeBot, and PerplexityBot.'
          : 'No blocking robots.txt found; AI crawlers allowed by default.'
        : `robots.txt blocks AI crawlers: ${blockedCrawlers.join(', ')}.`,
  };

  // 2. /llms.txt check with Soft-404 detection
  const llmsSoft404 = isSoft404PlainText(llmsFetch);
  const llmsOk = Boolean(llmsFetch && llmsFetch.response?.ok && !llmsSoft404);
  const llmsParsed = parseLlmsTxt(llmsFetch?.text, llmsFetch?.byteSize || 0, llmsUrl, llmsOk);
  const llmsSizeKb = Math.round(((llmsParsed.byteSize || 0) / 1024) * 100) / 100;
  const llmsScore = llmsParsed.present ? (llmsParsed.hasH1 && llmsParsed.linkCount >= 3 ? 20 : 12) : 0;
  const llmsCheck = {
    status: llmsParsed.present ? (llmsScore === 20 ? 'pass' : 'warn') : 'fail',
    score: llmsScore,
    maxScore: 20,
    present: llmsParsed.present,
    soft404: llmsSoft404,
    httpStatus: llmsFetch?.response?.status || 0,
    sizeKb: llmsSizeKb,
    hasH1: llmsParsed.hasH1,
    linkCount: llmsParsed.linkCount,
    url: llmsUrl,
    detail: llmsSoft404
      ? 'Soft-404 detected: /llms.txt returned HTML instead of plain-text Markdown.'
      : llmsParsed.present
        ? `/llms.txt live (${llmsSizeKb} KB, ${llmsParsed.linkCount} Markdown links).`
        : 'Missing /llms.txt manifest for AI answer engines.',
  };

  // 3. /llms-full.txt check with Soft-404 detection
  const llmsFullSoft404 = isSoft404PlainText(llmsFullFetch);
  const llmsFullPresent = Boolean(
    llmsFullFetch && llmsFullFetch.response?.ok && !llmsFullSoft404 && String(llmsFullFetch.text || '').trim().length > 0
  );
  const llmsFullSizeKb = llmsFullPresent ? Math.round(((llmsFullFetch.byteSize || 0) / 1024) * 100) / 100 : 0;
  const llmsFullScore = llmsFullPresent ? 20 : 0;
  const llmsFullCheck = {
    status: llmsFullPresent ? 'pass' : 'fail',
    score: llmsFullScore,
    maxScore: 20,
    present: llmsFullPresent,
    soft404: llmsFullSoft404,
    httpStatus: llmsFullFetch?.response?.status || 0,
    sizeKb: llmsFullSizeKb,
    url: llmsFullUrl,
    detail: llmsFullSoft404
      ? 'Soft-404 detected: /llms-full.txt returned HTML instead of full Markdown context.'
      : llmsFullPresent
        ? `/llms-full.txt live (${llmsFullSizeKb} KB full AI ingestion context).`
        : 'Missing /llms-full.txt deep ingestion dossier for LLM citations.',
  };

  // 4. JSON-LD @graph structured data (Homepage + /pricing)
  const homeLd = homeFetch && !homeFetch.error ? inspectJsonLdBlocks(homeFetch.text) : { hasGraph: false, types: [] };
  const pricingLd = pricingFetch?.response?.ok ? inspectJsonLdBlocks(pricingFetch.text) : { hasGraph: false, types: [] };
  const combinedTypes = [...new Set([...homeLd.types, ...pricingLd.types])];
  const hasGraph = homeLd.hasGraph || pricingLd.hasGraph;
  const ldPresent = combinedTypes.length > 0;
  const ldScore = ldPresent ? (hasGraph && combinedTypes.length >= 2 ? 20 : 12) : 0;
  const jsonLdCheck = {
    status: ldScore === 20 ? 'pass' : ldPresent ? 'warn' : 'fail',
    score: ldScore,
    maxScore: 20,
    present: ldPresent,
    hasGraph,
    types: combinedTypes,
    checkedPages: [
      ...(homeFetch && !homeFetch.error ? [homeUrl] : []),
      ...(pricingFetch?.response?.ok ? [pricingUrl] : []),
    ],
    detail: ldScore === 20
      ? `JSON-LD @graph verified (${combinedTypes.slice(0, 5).join(', ')}).`
      : ldPresent
        ? `Basic JSON-LD found (${combinedTypes.slice(0, 4).join(', ')}), but missing unified @graph entity linking.`
        : 'No Schema.org JSON-LD detected on homepage or /pricing.',
  };

  // 5. SSR Pricing Clarity (check /pricing first, fallback to homepage)
  const pricingOk = Boolean(pricingFetch?.response?.ok);
  const pricingEval = pricingOk
    ? inspectPricingSsr(pricingFetch.text, pricingFetch.response.status)
    : homeFetch && !homeFetch.error
      ? inspectPricingSsr(homeFetch.text, homeFetch.response?.status || 0)
      : { detected: false, partial: false, hasExplicitPrice: false, hasCadence: false, hasContactSalesOnly: false, hasJsOnlyShellRisk: false, signals: [] };
  const pricingCheckedUrl = pricingOk ? pricingUrl : homeUrl;
  const pricingStatus = pricingOk ? pricingFetch.response.status : homeFetch?.response?.status || 0;
  const pricingScore = pricingEval.detected ? 20 : pricingEval.partial ? 10 : 0;
  const pricingCheck = {
    status: pricingEval.detected ? 'pass' : pricingEval.partial ? 'warn' : 'fail',
    score: pricingScore,
    maxScore: 20,
    detected: pricingEval.detected,
    hasExplicitPrice: pricingEval.hasExplicitPrice,
    hasJsOnlyShellRisk: pricingEval.hasJsOnlyShellRisk,
    hasContactSalesOnly: pricingEval.hasContactSalesOnly,
    checkedUrl: pricingCheckedUrl,
    httpStatus: pricingStatus,
    signals: pricingEval.signals,
    detail: pricingEval.detected
      ? `SSR pricing figures and billing cadence readable without JS on ${pricingCheckedUrl}.`
      : pricingEval.hasJsOnlyShellRisk
        ? 'Client-side JS shell detected: AI crawlers cannot read pricing tiers in raw HTML.'
        : pricingEval.hasContactSalesOnly
          ? 'Opaque "Contact Sales" pricing only; AI buyers skip vendors lacking transparent SSR tiers.'
          : 'No explicit SSR pricing numbers detected on /pricing or homepage.',
  };

  const checks = {
    robotsTxt: robotsCheck,
    llmsTxt: llmsCheck,
    llmsFullTxt: llmsFullCheck,
    jsonLdGraph: jsonLdCheck,
    pricingSsr: pricingCheck,
  };

  const allChecks = Object.values(checks);
  const score = allChecks.reduce((sum, c) => sum + c.score, 0);
  const passedCount = allChecks.filter((c) => c.status === 'pass').length;
  const failedCount = allChecks.filter((c) => c.status === 'fail').length;
  const grade = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 55 ? 'C' : score >= 35 ? 'D' : 'F';
  const gaps = allChecks.filter((c) => c.status !== 'pass').map((c) => c.detail);

  return {
    domain,
    auditedOrigin: origin,
    homepageHttpStatus: homeFetch?.response?.status || 0,
    homepageReachable: Boolean(homeFetch && !homeFetch.error && homeFetch.response?.status > 0),
    elapsedMs: Date.now() - startedAt,
    score,
    grade,
    passedCount,
    failedCount,
    checks,
    gaps,
    nextStepUrl: 'https://useaitools.me/advertise/',
  };
}
