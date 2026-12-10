// Páginas HTML mínimas para el flujo OAuth (consentimiento y errores).

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const STYLE = `
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--fg:#1f2328;--muted:#59636e;--accent:#1f883d;--border:#d1d9e0}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--card:#151b23;--fg:#e6edf3;--muted:#9198a1;--accent:#2ea043;--border:#3d444d}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);
font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;padding:24px}
.card{max-width:460px;width:100%;background:var(--card);border:1px solid var(--border);border-radius:12px;padding:28px}
h1{font-size:20px;margin:0 0 12px}p{margin:8px 0;color:var(--muted)}strong,code{color:var(--fg)}
code{font-size:13px;word-break:break-all}.row{display:flex;gap:12px;margin-top:20px}
button{flex:1;font:inherit;font-weight:600;padding:10px 14px;border-radius:8px;border:1px solid var(--border);background:transparent;color:var(--fg);cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}
ul{padding-left:20px;color:var(--muted);margin:8px 0}`;

export function htmlPage(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main class="card">${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export function errorPage(title: string, message: string, status = 400): Response {
  return htmlPage(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`, status);
}

export function consentPage(opts: {
  clientName: string;
  redirectHost: string;
  requestToken: string;
  allowedUsers: string[];
}): Response {
  const users = opts.allowedUsers.length
    ? opts.allowedUsers.map((u) => `<code>${escapeHtml(u)}</code>`).join(", ")
    : "cualquier cuenta de GitHub (cada persona usa solo sus propios permisos)";
  const body = `
<h1>Conectar con tu GitHub</h1>
<p><strong>${escapeHtml(opts.clientName)}</strong> quiere usar este servidor MCP para actuar en GitHub con <strong>tu propia cuenta</strong>.</p>
<p>Al continuar, GitHub te pedirá autorizar la aplicación y volverás a <code>${escapeHtml(opts.redirectHost)}</code>.</p>
<ul><li>Cuentas permitidas: ${users}</li><li>Acceso: repositorios, issues, PRs, Actions, organizaciones y configuración.</li></ul>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="request" value="${escapeHtml(opts.requestToken)}">
<div class="row"><button type="submit" name="decision" value="deny">Cancelar</button>
<button class="primary" type="submit" name="decision" value="approve">Continuar con GitHub</button></div>
</form>`;
  return htmlPage("Autorizar acceso a GitHub", body);
}
