function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderTrackADocsHtml(origin, { tools = [] } = {}) {
  const mcpUrl = `${origin}/mcp`;
  const curlCmd = `curl -X POST ${mcpUrl} \\\n  -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"geo-ai-readiness-audit","arguments":{"domain":"stripe.com"}}}'`;
  const mcpConfig = JSON.stringify(
    {
      mcpServers: {
        'useaitools-geo-audit': {
          url: mcpUrl,
        },
      },
    },
    null,
    2,
  );

  const toolRows = tools
    .map(
      (t) => `<div class="card">
        <div class="row"><code>${escapeHtml(t.name)}</code><span class="pill">readOnly</span><span class="pill">idempotent</span></div>
        <p class="muted">${escapeHtml(t.description)}</p>
      </div>`,
    )
    .join('');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>UseAITools.me B2B AI-GEO Audit, Leaderboard &amp; Badge MCP Docs</title>
  <meta name="description" content="Streamable-HTTP MCP server by UseAITools.me for 100-point B2B AI-GEO domain audits (/llms.txt, JSON-LD @graph, robots.txt AI crawlers), weekly leaderboards, and verified SVG badges." />
  <style>
    :root { --bg:#0b1120; --panel:#111827; --border:#1f2937; --text:#f8fafc; --muted:#94a3b8; --accent:#34d399; --cta:#10b981; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--text); line-height:1.55; }
    .wrap { max-width:920px; margin:0 auto; padding:28px 18px 56px; }
    h1 { margin:0 0 8px; font-size:28px; line-height:1.25; }
    h2 { margin:28px 0 12px; font-size:19px; color:#e2e8f0; }
    p { margin:0 0 12px; }
    .muted { color:var(--muted); font-size:14px; }
    .badge { display:inline-block; padding:4px 10px; border-radius:999px; font-size:12px; font-weight:600; background:rgba(52,211,153,.14); color:var(--accent); margin-bottom:10px; }
    .pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; background:#1e293b; color:#cbd5e1; margin-left:6px; }
    .card { background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:16px; margin-bottom:14px; }
    .row { display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:8px; }
    .cta-box { background:linear-gradient(135deg,#064e3b,#0f172a); border:1px solid #10b981; border-radius:14px; padding:20px; margin:20px 0; }
    .btns { display:flex; flex-wrap:wrap; gap:10px; margin-top:12px; }
    .btn { display:inline-block; padding:10px 16px; border-radius:8px; font-weight:600; font-size:14px; text-decoration:none; cursor:pointer; border:none; }
    .btn-primary { background:var(--cta); color:#052e16; }
    .btn-secondary { background:#1e293b; color:#f8fafc; border:1px solid #334155; }
    pre { margin:0; padding:14px; border-radius:10px; background:#020617; border:1px solid #1e293b; overflow-x:auto; font-size:12.5px; color:#e2e8f0; }
    .code-head { display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; gap:8px; }
    .copy-btn { padding:5px 11px; border-radius:6px; background:#1e293b; color:#34d399; border:1px solid #334155; font-size:12px; font-weight:600; cursor:pointer; }
    .copy-btn:hover { background:#334155; }
    footer { margin-top:36px; padding-top:18px; border-top:1px solid var(--border); font-size:13px; color:var(--muted); display:flex; flex-wrap:wrap; gap:14px; }
    footer a { color:var(--accent); text-decoration:none; }
    footer a:hover { text-decoration:underline; }
  </style>
</head>
<body>
  <div class="wrap">
    <span class="badge">UseAITools.me B2B MCP &middot; 5 Free Audits/Day &middot; Zero Signup</span>
    <h1>UseAITools.me B2B AI-GEO Audit &amp; Leaderboard MCP</h1>
    <p class="muted">Run 100-point AI search citation audits (/llms.txt, /llms-full.txt, JSON-LD @graph, SSR pricing, robots.txt AI crawler allowances), query weekly B2B rankings, and generate verified SVG badges from Cursor, Claude Desktop, and JetBrains Junie.</p>

    <div class="cta-box">
      <strong>Want 4-hour express launch + custom /llms.txt &amp; JSON-LD @graph?</strong>
      <p class="muted" style="margin-top:6px;color:#d1fae5;">Skip the 14-30 day free editorial queue with our $49 Express Launch or explore monthly B2B sponsorship &amp; GEO Sprint packages on UseAITools.me (Corporate Invoice or Bank Transfer).</p>
      <div class="btns">
        <a class="btn btn-primary" href="https://useaitools.me/submit/?tier=fast49" target="_blank" rel="noopener">Express Launch ($49)</a>
        <a class="btn btn-secondary" href="https://useaitools.me/audit/" target="_blank" rel="noopener">Free Web GEO Auditor</a>
        <a class="btn btn-secondary" href="https://useaitools.me/leaderboard/" target="_blank" rel="noopener">Weekly Leaderboard</a>
        <a class="btn btn-secondary" href="https://useaitools.me/advertise/" target="_blank" rel="noopener">B2B Sponsorships</a>
      </div>
    </div>

    <h2>1. Instant Live Test (curl)</h2>
    <div class="card">
      <div class="code-head">
        <span class="muted">Zero-signup free trial (5 live GEO audits/day per IP)</span>
        <button class="copy-btn" data-copy="curl-snippet">Copy curl</button>
      </div>
      <pre id="curl-snippet">${escapeHtml(curlCmd)}</pre>
    </div>

    <h2>2. Connect Cursor / Claude Desktop / JetBrains Junie (mcp.json)</h2>
    <div class="card">
      <div class="code-head">
        <span class="muted">Paste into .cursor/mcp.json, claude_desktop_config.json, or JetBrains AI MCP settings</span>
        <button class="copy-btn" data-copy="mcp-snippet">Copy mcp.json</button>
      </div>
      <pre id="mcp-snippet">${escapeHtml(mcpConfig)}</pre>
    </div>

    <h2>3. Available MCP Tools</h2>
    ${toolRows}

    <footer>
      <span>UseAITools.me B2B Directory &amp; Tools:</span>
      <a href="https://useaitools.me/audit/" target="_blank" rel="noopener">AI-GEO Auditor</a>
      <a href="https://useaitools.me/leaderboard/" target="_blank" rel="noopener">Weekly Leaderboard</a>
      <a href="https://useaitools.me/badges/" target="_blank" rel="noopener">Verified SVG Badges</a>
      <a href="https://useaitools.me/submit/?tier=fast49" target="_blank" rel="noopener">Submit Your AI Tool</a>
      <a href="https://useaitools.me/advertise/" target="_blank" rel="noopener">Advertise</a>
      <a href="${escapeHtml(origin)}/.well-known/mcp.json">MCP Discovery Card</a>
    </footer>
  </div>
  <script>
    document.querySelectorAll('.copy-btn').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var el = document.getElementById(btn.getAttribute('data-copy'));
        if (!el) return;
        navigator.clipboard.writeText(el.textContent).then(function() {
          var prev = btn.textContent;
          btn.textContent = 'Copied!';
          setTimeout(function() { btn.textContent = prev; }, 1600);
        });
      });
    });
  </script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
}
