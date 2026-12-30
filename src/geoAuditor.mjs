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

function parseRobotsRulesByAgent(robotsText) {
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
  return rulesByAgent;
}

function isRuleListRootBlocked(rules) {
  let rootBlocked = false;
  for (const rule of rules || []) {
    if (rule.key === 'disallow' && rule.path === '/') rootBlocked = true;
    if (rule.key === 'allow' && rule.path === '/') rootBlocked = false;
  }
  return rootBlocked;
}

function isBotDisallowed(robotsText, targetAgent) {
  const rulesByAgent = parseRobotsRulesByAgent(robotsText);
  const specific = rulesByAgent.get(targetAgent.toLowerCase());
  const applicable = specific && specific.length > 0 ? specific : rulesByAgent.get('*') || [];
  return isRuleListRootBlocked(applicable);
}

function isBotExplicitlyAllowed(robotsText, targetAgent) {
  const rulesByAgent = parseRobotsRulesByAgent(robotsText);
  const specific = rulesByAgent.get(targetAgent.toLowerCase());
  if (!specific || specific.length === 0) return false;
  return !isRuleListRootBlocked(specific);
}

export function parseRobotsTxt(robotsText, present) {
  if (!present) {
    return {
      present: false,
      allowsGPTBot: true,
      allowsOaiSearchBot: true,
      allowsClaudeBot: true,
      allowsPerplexityBot: true,
      allowsAnthropicAi: true,
      allowsGoogleExtended: true,
      blockedAiBots: [],
      explicitAllowedCrawlers: [],
    };
  }
  const trackedBots = [
    ['GPTBot', 'gptbot'],
    ['OAI-SearchBot', 'oai-searchbot'],
    ['PerplexityBot', 'perplexitybot'],
    ['ClaudeBot', 'claudebot'],
    ['anthropic-ai', 'anthropic-ai'],
    ['Google-Extended', 'google-extended'],
  ];
  const explicitAllowedCrawlers = trackedBots
    .filter(([, key]) => isBotExplicitlyAllowed(robotsText, key))
    .map(([label]) => label);
  const allowsGPTBot = !isBotDisallowed(robotsText, 'gptbot');
  const allowsOaiSearchBot = !isBotDisallowed(robotsText, 'oai-searchbot');
  const allowsClaudeBot = !isBotDisallowed(robotsText, 'claudebot');
  const allowsPerplexityBot = !isBotDisallowed(robotsText, 'perplexitybot');
  const allowsAnthropicAi = !isBotDisallowed(robotsText, 'anthropic-ai');
  const allowsGoogleExtended = !isBotDisallowed(robotsText, 'google-extended');
  const blockedAiBots = [];
  if (!allowsGPTBot) blockedAiBots.push('GPTBot');
  if (!allowsOaiSearchBot) blockedAiBots.push('OAI-SearchBot');
  if (!allowsClaudeBot) blockedAiBots.push('ClaudeBot');
  if (!allowsPerplexityBot) blockedAiBots.push('PerplexityBot');
  if (!allowsAnthropicAi) blockedAiBots.push('anthropic-ai');
  if (!allowsGoogleExtended) blockedAiBots.push('Google-Extended');
  return {
    present: true,
    allowsGPTBot,
    allowsOaiSearchBot,
    allowsClaudeBot,
    allowsPerplexityBot,
    allowsAnthropicAi,
    allowsGoogleExtended,
    blockedAiBots,
    explicitAllowedCrawlers,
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

  const llmsSoft404 = Boolean(checkLlmsTxt && llmsFetch && llmsFetch.response?.ok && isSoft404PlainText(llmsFetch));
  const llmsTxt = checkLlmsTxt
    ? {
        ...parseLlmsTxt(
          llmsFetch?.text,
          llmsFetch?.byteSize || 0,
          llmsUrl,
          Boolean(llmsFetch && llmsFetch.response.ok && !llmsSoft404)
        ),
        soft404: llmsSoft404,
      }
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
    } else if (llmsTxt.soft404) {
      recommendations.push('Soft-404 detected: /llms.txt returned HTML instead of plain-text Markdown.');
    } else {
      recommendations.push('Missing /llms.txt (generate a compliant spec at https://useaitools.me/tools/llms-txt-generator/).');
    }
  } else {
    score += 30;
  }

  if (checkRobots && robotsTxt) {
    const blocked = robotsTxt.blockedAiBots || [];
    if (robotsTxt.allowsGPTBot && robotsTxt.allowsClaudeBot && robotsTxt.allowsPerplexityBot && robotsTxt.allowsOaiSearchBot) {
      score += 20;
    } else {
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

function collectJsonLdTypes(node, types, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 5) return;
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdTypes(item, types, state, depth + 1);
    return;
  }
  if (node['@type']) {
    const rawTypes = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
    for (const t of rawTypes) {
      const label = String(t);
      types.push(label);
      const low = label.toLowerCase();
      if (low === 'softwareapplication' || low === 'webapplication' || low === 'mobileapplication') {
        state.hasSoftwareApp = true;
      }
      if (low === 'offer' || low === 'aggregateoffer' || low === 'pricespecification' || low === 'unitpricespecification') {
        state.hasOffer = true;
      }
    }
  }
  if (node.offers && typeof node.offers === 'object') {
    collectJsonLdTypes(node.offers, types, state, depth + 1);
  }
  if (Array.isArray(node['@graph'])) {
    collectJsonLdTypes(node['@graph'], types, state, depth + 1);
  }
}

function inspectJsonLdBlocks(html) {
  const body = String(html || '');
  const types = [];
  let hasGraph = false;
  const state = { hasSoftwareApp: false, hasOffer: false };
  for (const match of body.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed['@graph'])) {
        hasGraph = true;
      }
      collectJsonLdTypes(parsed, types, state, 0);
    } catch {
      // Ignore malformed third-party JSON-LD cleanly.
    }
  }
  return {
    hasGraph,
    hasSoftwareApp: state.hasSoftwareApp,
    hasOffer: state.hasOffer,
    types: [...new Set(types)],
  };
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

  // 1. robots.txt AI crawler allowances (10 pts max; requires explicit GPTBot/OAI-SearchBot/PerplexityBot/ClaudeBot directives)
  const robotsPresent = Boolean(robotsFetch && robotsFetch.response?.ok && !isSoft404PlainText(robotsFetch));
  const robotsParsed = parseRobotsTxt(robotsFetch?.text || '', robotsPresent);
  const blockedCrawlers = [];
  if (!robotsParsed.allowsGPTBot) blockedCrawlers.push('GPTBot');
  if (!robotsParsed.allowsOaiSearchBot) blockedCrawlers.push('OAI-SearchBot');
  if (!robotsParsed.allowsClaudeBot) blockedCrawlers.push('ClaudeBot');
  if (!robotsParsed.allowsPerplexityBot) blockedCrawlers.push('PerplexityBot');
  const explicitAiCount = robotsParsed.explicitAllowedCrawlers.length;

  const robotsScore =
    blockedCrawlers.length > 0
      ? 0
      : !robotsPresent
        ? 0
        : explicitAiCount >= 2
          ? 10
          : explicitAiCount === 1
            ? 7
            : 4;
  const robotsCheck = {
    status: robotsScore === 10 ? 'pass' : robotsScore >= 4 ? 'warn' : 'fail',
    score: robotsScore,
    maxScore: 10,
    present: robotsPresent,
    allowsGPTBot: robotsParsed.allowsGPTBot,
    allowsOaiSearchBot: robotsParsed.allowsOaiSearchBot,
    allowsClaudeBot: robotsParsed.allowsClaudeBot,
    allowsPerplexityBot: robotsParsed.allowsPerplexityBot,
    explicitAllowedCrawlers: robotsParsed.explicitAllowedCrawlers,
    blockedCrawlers,
    url: robotsUrl,
    detail:
      blockedCrawlers.length > 0
        ? `robots.txt blocks AI crawlers: ${blockedCrawlers.join(', ')}.`
        : !robotsPresent
          ? 'Missing robots.txt with explicit AI crawler allowances (GPTBot, OAI-SearchBot, PerplexityBot).'
          : explicitAiCount >= 2
            ? `robots.txt explicitly allows AI crawlers (${robotsParsed.explicitAllowedCrawlers.join(', ')}).`
            : explicitAiCount === 1
              ? `robots.txt only explicitly allows ${robotsParsed.explicitAllowedCrawlers[0]}; add explicit Allow rules for GPTBot, OAI-SearchBot, and PerplexityBot.`
              : 'robots.txt lacks explicit Allow directives for GPTBot, OAI-SearchBot, and PerplexityBot.',
  };

  // 2. /llms.txt check with Soft-404 detection (30 pts max)
  const llmsSoft404 = isSoft404PlainText(llmsFetch);
  const llmsOk = Boolean(llmsFetch && llmsFetch.response?.ok && !llmsSoft404);
  const llmsParsed = parseLlmsTxt(llmsFetch?.text, llmsFetch?.byteSize || 0, llmsUrl, llmsOk);
  const llmsSizeKb = Math.round(((llmsParsed.byteSize || 0) / 1024) * 100) / 100;
  const llmsScore = llmsParsed.present ? (llmsParsed.hasH1 && llmsParsed.linkCount >= 3 ? 30 : 18) : 0;
  const llmsCheck = {
    status: llmsParsed.present ? (llmsScore === 30 ? 'pass' : 'warn') : 'fail',
    score: llmsScore,
    maxScore: 30,
    present: llmsParsed.present,
    soft404: llmsSoft404,
    httpStatus: llmsFetch?.response?.status || 0,
    sizeKb: llmsSizeKb,
    hasH1: llmsParsed.hasH1,
    linkCount: llmsParsed.linkCount,
    url: llmsUrl,
    detail: llmsSoft404
      ? 'Soft-404 detected: /llms.txt returned HTML instead of plain-text Markdown (-30 pts).'
      : llmsParsed.present
        ? llmsScore === 30
          ? `/llms.txt live (${llmsSizeKb} KB, ${llmsParsed.linkCount} Markdown links).`
          : `/llms.txt found (${llmsSizeKb} KB) but needs an H1 title and at least 3 canonical Markdown links.`
        : 'Missing /llms.txt manifest for AI answer engines (-30 pts).',
  };

  // 3. /llms-full.txt check with Soft-404 detection (20 pts max)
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
      ? 'Soft-404 detected: /llms-full.txt returned HTML instead of full Markdown context (-20 pts).'
      : llmsFullPresent
        ? `/llms-full.txt live (${llmsFullSizeKb} KB full AI ingestion context).`
        : 'Missing /llms-full.txt deep ingestion dossier for LLM citations (-20 pts).',
  };

  // 4. JSON-LD @graph + SoftwareApplication entity binding (25 pts max)
  const homeLd = homeFetch && !homeFetch.error ? inspectJsonLdBlocks(homeFetch.text) : { hasGraph: false, hasSoftwareApp: false, hasOffer: false, types: [] };
  const pricingLd = pricingFetch?.response?.ok ? inspectJsonLdBlocks(pricingFetch.text) : { hasGraph: false, hasSoftwareApp: false, hasOffer: false, types: [] };
  const combinedTypes = [...new Set([...homeLd.types, ...pricingLd.types])];
  const hasGraph = homeLd.hasGraph || pricingLd.hasGraph;
  const hasSoftwareApp = homeLd.hasSoftwareApp || pricingLd.hasSoftwareApp;
  const hasOfferSchema = homeLd.hasOffer || pricingLd.hasOffer;
  const ldPresent = combinedTypes.length > 0;
  const ldScore =
    hasGraph && hasSoftwareApp
      ? 25
      : hasGraph || hasSoftwareApp
        ? 12
        : ldPresent
          ? 5
          : 0;
  const jsonLdCheck = {
    status: ldScore === 25 ? 'pass' : ldPresent ? 'warn' : 'fail',
    score: ldScore,
    maxScore: 25,
    present: ldPresent,
    hasGraph,
    hasSoftwareApp,
    hasOfferSchema,
    types: combinedTypes,
    checkedPages: [
      ...(homeFetch && !homeFetch.error ? [homeUrl] : []),
      ...(pricingFetch?.response?.ok ? [pricingUrl] : []),
    ],
    detail:
      ldScore === 25
        ? `JSON-LD @graph + SoftwareApplication verified (${combinedTypes.slice(0, 5).join(', ')}).`
        : hasGraph || hasSoftwareApp
          ? `Partial JSON-LD found (${combinedTypes.slice(0, 4).join(', ')}), missing ${hasGraph ? 'SoftwareApplication entity' : 'unified @graph linking'}.`
          : ldPresent
            ? `Basic JSON-LD only (${combinedTypes.slice(0, 4).join(', ')}); missing SoftwareApplication + @graph entity binding (-20 pts).`
            : 'No Schema.org JSON-LD @graph + SoftwareApplication detected on homepage or /pricing (-25 pts).',
  };

  // 5. SSR Pricing Clarity + Offer Schema (15 pts max)
  const pricingOk = Boolean(pricingFetch?.response?.ok);
  const pricingEval = pricingOk
    ? inspectPricingSsr(pricingFetch.text, pricingFetch.response.status)
    : homeFetch && !homeFetch.error
      ? inspectPricingSsr(homeFetch.text, homeFetch.response?.status || 0)
      : { detected: false, partial: false, hasExplicitPrice: false, hasCadence: false, hasContactSalesOnly: false, hasJsOnlyShellRisk: false, signals: [] };
  const pricingCheckedUrl = pricingOk ? pricingUrl : homeUrl;
  const pricingStatus = pricingOk ? pricingFetch.response.status : homeFetch?.response?.status || 0;
  const pricingScore =
    pricingEval.detected && hasOfferSchema
      ? 15
      : pricingEval.detected
        ? 9
        : pricingEval.partial || hasOfferSchema
          ? 5
          : 0;
  const pricingCheck = {
    status: pricingScore === 15 ? 'pass' : pricingScore >= 5 ? 'warn' : 'fail',
    score: pricingScore,
    maxScore: 15,
    detected: pricingEval.detected,
    hasOfferSchema,
    hasExplicitPrice: pricingEval.hasExplicitPrice,
    hasJsOnlyShellRisk: pricingEval.hasJsOnlyShellRisk,
    hasContactSalesOnly: pricingEval.hasContactSalesOnly,
    checkedUrl: pricingCheckedUrl,
    httpStatus: pricingStatus,
    signals: pricingEval.signals,
    detail:
      pricingScore === 15
        ? `SSR pricing figures and Offer schema verified without JS on ${pricingCheckedUrl}.`
        : pricingEval.detected
          ? `SSR pricing text readable on ${pricingCheckedUrl}, but missing Schema.org Offer/PriceSpecification markup.`
          : pricingEval.hasJsOnlyShellRisk
            ? 'Client-side JS shell detected: AI crawlers cannot read pricing tiers in raw HTML (-15 pts).'
            : pricingEval.hasContactSalesOnly
              ? 'Opaque "Contact Sales" pricing only; AI buyers skip vendors lacking transparent SSR tiers (-15 pts).'
              : 'No explicit SSR pricing numbers or Offer schema detected on /pricing or homepage (-15 pts).',
  };

  const checks = {
    robotsTxt: robotsCheck,
    llmsTxt: llmsCheck,
    llmsFullTxt: llmsFullCheck,
    jsonLdGraph: jsonLdCheck,
    pricingSsr: pricingCheck,
  };

  const allChecks = Object.values(checks);
  const score = Math.max(0, Math.min(100, allChecks.reduce((sum, c) => sum + c.score, 0)));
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

/**
 * Ultra-fast (<=3.5s) SSRF-safe enterprise GEO live audit executed during /submit/ lead capture.
 * Fetches homepage + /llms.txt + /llms-full.txt + /robots.txt in parallel within the same 3.5s budget
 * and scores against the strict 100-point enterprise GEO rubric (30/20/25/15/10).
 */
export async function runSubmitLiveAudit(rawDomain, { fetchImpl = fetch, timeoutMs = 3500, maxBytes = 131072 } = {}) {
  const startedAt = Date.now();
  const clampedTimeout = Math.max(500, Math.min(3500, Number(timeoutMs) || 3500));
  let origin;
  let domain;
  try {
    const norm = normalizeDomainToOrigin(rawDomain);
    origin = norm.origin;
    domain = norm.domain;
  } catch (err) {
    return {
      audited: false,
      domain: String(rawDomain || '').trim().toLowerCase().slice(0, 120),
      homepageStatus: 0,
      llmsTxtStatus: 0,
      llmsTxtSoft404: false,
      llmsTxtOk: false,
      llmsFullTxtStatus: 0,
      llmsFullTxtSoft404: false,
      llmsFullTxtOk: false,
      hasJsonLd: false,
      hasJsonLdGraph: false,
      hasSoftwareAppSchema: false,
      hasOfferSchema: false,
      hasSsrPricing: false,
      robotsExplicitAiAllow: false,
      robotsBlockedCrawlers: [],
      score: 0,
      grade: 'F',
      gaps: ['Domain could not be validated as a public HTTP/HTTPS host.'],
      timedOut: false,
      elapsedMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : 'Invalid target host',
    };
  }

  const homeUrl = `${origin}/`;
  const llmsUrl = `${origin}/llms.txt`;
  const llmsFullUrl = `${origin}/llms-full.txt`;
  const robotsUrl = `${origin}/robots.txt`;

  async function trySafeGet(targetUrl) {
    try {
      return await safeFetch(targetUrl, { fetchImpl, timeoutMs: clampedTimeout, maxBytes });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAbort = err?.name === 'AbortError' || /abort|timeout/i.test(msg);
      return { error: msg, timedOut: isAbort, response: null, text: '', byteSize: 0 };
    }
  }

  const [homeFetch, llmsFetch, llmsFullFetch, robotsFetch] = await Promise.all([
    trySafeGet(homeUrl),
    trySafeGet(llmsUrl),
    trySafeGet(llmsFullUrl),
    trySafeGet(robotsUrl),
  ]);

  const timedOut = Boolean(homeFetch?.timedOut || llmsFetch?.timedOut || llmsFullFetch?.timedOut || robotsFetch?.timedOut);
  const homepageStatus = homeFetch?.response?.status || 0;
  const llmsTxtStatus = llmsFetch?.response?.status || 0;
  const llmsTxtSoft404 = Boolean(llmsFetch && !llmsFetch.error && isSoft404PlainText(llmsFetch));
  const llmsTxtOk = Boolean(
    llmsFetch &&
      !llmsFetch.error &&
      llmsTxtStatus >= 200 &&
      llmsTxtStatus < 300 &&
      !llmsTxtSoft404 &&
      String(llmsFetch.text || '').trim().length > 0,
  );
  const llmsParsed = parseLlmsTxt(llmsFetch?.text, llmsFetch?.byteSize || 0, llmsUrl, llmsTxtOk);

  const llmsFullTxtStatus = llmsFullFetch?.response?.status || 0;
  const llmsFullTxtSoft404 = Boolean(llmsFullFetch && !llmsFullFetch.error && isSoft404PlainText(llmsFullFetch));
  const llmsFullTxtOk = Boolean(
    llmsFullFetch &&
      !llmsFullFetch.error &&
      llmsFullTxtStatus >= 200 &&
      llmsFullTxtStatus < 300 &&
      !llmsFullTxtSoft404 &&
      String(llmsFullFetch.text || '').trim().length > 0,
  );

  const homeLd =
    homeFetch && !homeFetch.error
      ? inspectJsonLdBlocks(homeFetch.text)
      : { hasGraph: false, hasSoftwareApp: false, hasOffer: false, types: [] };
  const hasJsonLd = homeLd.types.length > 0;
  const hasJsonLdGraph = Boolean(homeLd.hasGraph);
  const hasSoftwareAppSchema = Boolean(homeLd.hasSoftwareApp);
  const hasOfferSchema = Boolean(homeLd.hasOffer);

  const pricingEval =
    homeFetch && !homeFetch.error
      ? inspectPricingSsr(homeFetch.text, homepageStatus)
      : { detected: false, partial: false };
  const hasSsrPricing = Boolean(pricingEval.detected);

  const robotsPresent = Boolean(robotsFetch && !robotsFetch.error && robotsFetch.response?.ok && !isSoft404PlainText(robotsFetch));
  const robotsParsed = parseRobotsTxt(robotsFetch?.text || '', robotsPresent);
  const robotsBlockedCrawlers = [];
  if (!robotsParsed.allowsGPTBot) robotsBlockedCrawlers.push('GPTBot');
  if (!robotsParsed.allowsOaiSearchBot) robotsBlockedCrawlers.push('OAI-SearchBot');
  if (!robotsParsed.allowsClaudeBot) robotsBlockedCrawlers.push('ClaudeBot');
  if (!robotsParsed.allowsPerplexityBot) robotsBlockedCrawlers.push('PerplexityBot');
  const explicitAiCount = robotsParsed.explicitAllowedCrawlers.length;
  const robotsExplicitAiAllow = robotsPresent && robotsBlockedCrawlers.length === 0 && explicitAiCount >= 2;

  const gaps = [];
  if (!llmsTxtOk) {
    if (llmsTxtSoft404) {
      gaps.push('/llms.txt returned HTML (Soft-404) instead of plain Markdown context (-30 pts)');
    } else if (llmsTxtStatus > 0) {
      gaps.push(`/llms.txt returned HTTP ${llmsTxtStatus}: AI answer engines cannot read your canonical product summary (-30 pts)`);
    } else {
      gaps.push('/llms.txt could not be fetched within 3.5s (-30 pts)');
    }
  } else if (!(llmsParsed.hasH1 && llmsParsed.linkCount >= 3)) {
    gaps.push('/llms.txt is sparse: add an H1 heading and at least 3 canonical Markdown links');
  }

  if (!llmsFullTxtOk) {
    if (llmsFullTxtSoft404) {
      gaps.push('/llms-full.txt returned HTML (Soft-404) instead of full Markdown ingestion context (-20 pts)');
    } else {
      gaps.push('Missing /llms-full.txt deep context dossier for ChatGPT & Perplexity citations (-20 pts)');
    }
  }

  if (!hasJsonLd) {
    gaps.push('Missing Schema.org JSON-LD @graph + SoftwareApplication entity binding on homepage (-25 pts)');
  } else if (!hasJsonLdGraph || !hasSoftwareAppSchema) {
    const missingParts = [
      !hasJsonLdGraph ? '@graph entity graph' : null,
      !hasSoftwareAppSchema ? 'SoftwareApplication entity' : null,
    ].filter(Boolean);
    gaps.push(`Incomplete JSON-LD schema: missing ${missingParts.join(' and ')}`);
  }

  if (!hasSsrPricing && !hasOfferSchema) {
    gaps.push('No explicit SSR pricing tiers or Offer schema detected in raw homepage HTML (-15 pts)');
  } else if (!hasSsrPricing) {
    gaps.push('Missing explicit SSR pricing numbers & billing cadence in raw homepage HTML');
  } else if (!hasOfferSchema) {
    gaps.push('SSR pricing found, but missing Schema.org Offer/PriceSpecification markup');
  }

  if (robotsBlockedCrawlers.length > 0) {
    gaps.push(`robots.txt blocks AI crawlers: ${robotsBlockedCrawlers.join(', ')} (-10 pts)`);
  } else if (!robotsPresent) {
    gaps.push('Missing robots.txt with explicit Allow directives for GPTBot, OAI-SearchBot, and PerplexityBot (-10 pts)');
  } else if (explicitAiCount < 2) {
    gaps.push('robots.txt lacks explicit Allow rules for GPTBot, OAI-SearchBot, and PerplexityBot');
  }

  const llmsScore = llmsTxtOk ? (llmsParsed.hasH1 && llmsParsed.linkCount >= 3 ? 30 : 18) : 0;
  const llmsFullScore = llmsFullTxtOk ? 20 : 0;
  const jsonLdScore =
    hasJsonLdGraph && hasSoftwareAppSchema
      ? 25
      : hasJsonLdGraph || hasSoftwareAppSchema
        ? 12
        : hasJsonLd
          ? 5
          : 0;
  const pricingScore =
    hasSsrPricing && hasOfferSchema
      ? 15
      : hasSsrPricing
        ? 9
        : pricingEval.partial || hasOfferSchema
          ? 5
          : 0;
  const robotsScore =
    robotsBlockedCrawlers.length > 0 || !robotsPresent
      ? 0
      : explicitAiCount >= 2
        ? 10
        : explicitAiCount === 1
          ? 7
          : 4;

  const score = Math.max(0, Math.min(100, llmsScore + llmsFullScore + jsonLdScore + pricingScore + robotsScore));
  const grade = score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 55 ? 'C' : score >= 35 ? 'D' : 'F';

  return {
    audited: homepageStatus > 0 || llmsTxtStatus > 0 || llmsFullTxtStatus > 0 || robotsPresent,
    domain,
    homepageStatus,
    llmsTxtStatus,
    llmsTxtSoft404,
    llmsTxtOk,
    llmsFullTxtStatus,
    llmsFullTxtSoft404,
    llmsFullTxtOk,
    hasJsonLd,
    hasJsonLdGraph,
    hasSoftwareAppSchema,
    hasOfferSchema,
    hasSsrPricing,
    robotsExplicitAiAllow,
    robotsBlockedCrawlers,
    score,
    grade,
    gaps,
    timedOut,
    elapsedMs: Date.now() - startedAt,
  };
}
