export type AuthPageResult =
  | { ok: true; requested: readonly string[]; granted: string[] | undefined }
  | { ok: false; reason: string };

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ] as string,
  );

// Self-contained on purpose: the page is served from a throwaway local server,
// so no external fonts or assets (nothing leaves the machine, works offline).
const STYLE = `
:root{color-scheme:dark;--bg:#161616;--surface:#202020;--line:#393939;--t1:#f2f2f2;--t2:#b7b7b7;--t3:#898989;--live:#4cb86a;--warn:#f8ae00;--err:#fd7468;--code:#2a2a2a}
@media (prefers-color-scheme: light){:root{color-scheme:light;--bg:#fafafa;--surface:#fff;--line:#e1e1e1;--t1:#161616;--t2:#4d4d4d;--t3:#6c6c6c;--live:#2e9e52;--warn:#8a5f00;--err:#b6322d;--code:#f0f0f0}}
*{box-sizing:border-box;margin:0}
body{min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--t1);font:400 16px/1.55 "Plus Jakarta Sans",system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:440px;background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:32px}
.meta,code,li{font-family:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px}
.meta{display:flex;align-items:center;gap:8px;color:var(--t3)}
.dot{width:8px;height:8px;border-radius:50%;background:var(--live)}
.dot.err{background:var(--err)}
h1{margin-top:20px;font-size:28px;line-height:1.1;font-weight:600;letter-spacing:-.015em}
p{margin-top:8px;color:var(--t2)}
code{background:var(--code);border-radius:4px;padding:2px 6px;color:var(--t1)}
h2{margin-top:28px;font-size:13px;font-weight:600;color:var(--t3)}
ul{list-style:none;padding:0;margin-top:8px;border-top:1px solid var(--line)}
li{display:flex;justify-content:space-between;gap:16px;padding:7px 0;border-bottom:1px solid var(--line);color:var(--t2)}
li.missing{color:var(--warn)}
`;

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

export function renderAuthPage(result: AuthPageResult): string {
  if (!result.ok) {
    return page(
      'Sign-in failed',
      `<div class="meta"><span class="dot err"></span>Spotify MCP</div>
<h1>Sign-in failed</h1>
<p>${escapeHtml(result.reason)}</p>
<p>Run <code>npm run auth</code> to try again.</p>`,
    );
  }
  const { requested, granted } = result;
  const rows = granted
    ? [
        ...granted.map((scope) => `<li>${escapeHtml(scope)}</li>`),
        ...requested
          .filter((scope) => !granted.includes(scope))
          .map(
            (scope) =>
              `<li class="missing">${escapeHtml(scope)}<span>not granted</span></li>`,
          ),
      ].join('')
    : '';
  return page(
    'Connected to Spotify',
    `<div class="meta"><span class="dot"></span>Spotify MCP</div>
<h1>Connected to Spotify</h1>
<p>The token is saved. You can close this tab and go back to your MCP client.</p>
${rows ? `<h2>Granted access</h2><ul>${rows}</ul>` : ''}`,
  );
}
