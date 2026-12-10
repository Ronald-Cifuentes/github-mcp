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
ul{padding-left:20px;color:var(--muted);margin:8px 0}
.opt{display:flex;gap:10px;align-items:flex-start;border:1px solid var(--border);border-radius:8px;padding:12px;margin:10px 0;cursor:pointer}
.opt input{margin-top:5px}.opt span{color:var(--muted)}details{margin-top:6px;font-size:13px}summary{cursor:pointer}
.small{font-size:13px}a{color:inherit}
a.btn{display:block;text-align:center;text-decoration:none;font-weight:600;padding:12px 14px;border-radius:8px;background:var(--accent);color:#fff;margin:16px 0}`;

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
  redirectUri: string;
  requestToken: string;
  allowedUsers: string[];
  fullScopes: string;
  standardScopes: string;
}): Response {
  const access = opts.allowedUsers.length
    ? `Solo pueden conectarse: ${opts.allowedUsers.map((u) => `<code>${escapeHtml(u)}</code>`).join(", ")}.`
    : "Cada persona se conecta con su propia cuenta y Claude solo tiene los permisos de esa cuenta.";
  const scopeList = (scopes: string) =>
    scopes
      .split(/\s+/)
      .filter(Boolean)
      .map((x) => `<code>${escapeHtml(x)}</code>`)
      .join(" ");
  const body = `
<h1>GitHub Total Control</h1>
<p><strong>${escapeHtml(opts.clientName)}</strong> quiere usar este servidor MCP para actuar en GitHub con <strong>tu propia cuenta</strong>. ${access}</p>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="request" value="${escapeHtml(opts.requestToken)}">
<label class="opt"><input type="radio" name="preset" value="full" checked>
<span><strong>Control total</strong> (recomendado): todo lo que tu cuenta puede hacer, incluido borrar repos y administrar organizaciones, webhooks y llaves.
<details><summary>Permisos de GitHub</summary>${scopeList(opts.fullScopes)}</details></span></label>
<label class="opt"><input type="radio" name="preset" value="standard">
<span><strong>Estándar</strong>: repos, archivos, PRs, issues, Actions, proyectos, gists y notificaciones; sin borrar repos ni administrar organizaciones.
<details><summary>Permisos de GitHub</summary>${scopeList(opts.standardScopes)}</details></span></label>
<p class="small">Al continuar, GitHub te pedirá autorizar y volverás a <code>${escapeHtml(opts.redirectUri)}</code>. No te volveremos a preguntar en este navegador (<a href="/oauth/forget" target="_blank" rel="noopener">olvidar decisión</a>).</p>
<div class="row"><button type="submit" name="decision" value="deny">Cancelar</button>
<button class="primary" type="submit" name="decision" value="approve">Continuar con GitHub</button></div>
</form>
<p class="small">Proyecto independiente y de código abierto; no está afiliado ni respaldado por GitHub ni por Anthropic.</p>`;
  return htmlPage("Autorizar acceso a GitHub", body);
}

/** Shown when a person opens the MCP URL in a browser (an API endpoint, not a page). */
export function mcpHelpPage(opts: { mcpUrl: string; installLink: string; wwwAuthenticate: string }): Response {
  const body = `
<h1>Esta dirección es para Claude</h1>
<p>Es la URL del conector de GitHub. No se abre en el navegador: se agrega a Claude una sola vez.</p>
<p><a class="btn" href="${escapeHtml(opts.installLink)}">Agregar a Claude</a></p>
<p class="small">El botón abre claude.ai con el formulario ya lleno. Pulsa <strong>Add</strong>, luego <strong>Connect</strong> y autoriza con tu GitHub.
En el celular, ábrelo en el navegador: la app de Claude usa los conectores, pero no deja agregarlos.</p>
<p class="small">A mano: claude.ai → Customize → Connectors → Add custom connector → <code>${escapeHtml(opts.mcpUrl)}</code></p>`;
  const res = htmlPage("GitHub Total Control · agregar a Claude", body, 401);
  res.headers.set("WWW-Authenticate", opts.wwwAuthenticate);
  return res;
}
