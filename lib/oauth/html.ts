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
.accts{list-style:none;padding:0;margin:12px 0}.accts li{display:flex;align-items:center;gap:8px;border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin:8px 0}
.accts li strong{flex:1;word-break:break-all}.accts button{flex:0 0 auto;font-size:13px;font-weight:500;padding:6px 10px}
.tag{font-size:12px;border:1px solid var(--border);border-radius:999px;padding:1px 8px;color:var(--muted)}
button.full{display:block;width:100%;margin-top:12px}.notice{border-left:3px solid var(--accent);padding-left:10px}
.warn{border-left:3px solid #d29922;padding-left:10px}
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
  /** Host of a Client ID Metadata Document URL; empty for dynamically registered clients. */
  clientOrigin: string;
  redirectUri: string;
  redirectHost: string;
  loopbackRedirect: boolean;
  requestToken: string;
  allowedUsers: string[];
  fullScopes: string;
  standardScopes: string;
  preset: "full" | "standard";
  maxAccounts: number;
}): Response {
  // The page is public: never list which logins the operator allowed.
  const access = opts.allowedUsers.length
    ? "Solo pueden conectarse las cuentas de GitHub que autorizó quien administra este servidor."
    : "Cada persona se conecta con sus propias cuentas y Claude solo tiene los permisos de esas cuentas.";
  const scopeList = (scopes: string) =>
    scopes
      .split(/\s+/)
      .filter(Boolean)
      .map((x) => `<code>${escapeHtml(x)}</code>`)
      .join(" ");
  const who = opts.clientOrigin
    ? `<strong>${escapeHtml(opts.clientName)}</strong> (${escapeHtml(opts.clientOrigin)})`
    : `<strong>${escapeHtml(opts.clientName)}</strong> (nombre declarado por la propia app, sin verificar)`;
  const checked = (value: string) => (opts.preset === value ? " checked" : "");
  const body = `
<h1>GitHub Total Control</h1>
<p>${who} quiere usar este servidor MCP para actuar en GitHub con <strong>tus cuentas</strong>. ${access}</p>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="request" value="${escapeHtml(opts.requestToken)}">
<label class="opt"><input type="radio" name="preset" value="full"${checked("full")}>
<span><strong>Control total</strong> (recomendado): todo lo que tu cuenta puede hacer, incluido borrar repos y administrar organizaciones, webhooks y llaves.
<details><summary>Permisos de GitHub</summary>${scopeList(opts.fullScopes)}</details></span></label>
<label class="opt"><input type="radio" name="preset" value="standard"${checked("standard")}>
<span><strong>Estándar</strong>: repos, archivos, PRs, issues, Actions, proyectos, gists y notificaciones; sin borrar repos ni administrar organizaciones.
<details><summary>Permisos de GitHub</summary>${scopeList(opts.standardScopes)}</details></span></label>
<label class="opt"><input type="checkbox" name="multi" value="1">
<span><strong>Conectar varias cuentas de GitHub</strong>: después de autorizar la primera podrás añadir otras (hasta ${opts.maxAccounts}). Claude podrá usarlas todas y elegir con cuál actuar.</span></label>
${opts.loopbackRedirect ? `<p class="warn small">Volverás a una dirección local de este equipo (<code>${escapeHtml(opts.redirectHost)}</code>). Continúa solo si iniciaste la conexión desde Claude Code en este equipo.</p>` : ""}
<p class="small">Al continuar, GitHub te pedirá autorizar y volverás a <strong>${escapeHtml(opts.redirectHost)}</strong> (<code>${escapeHtml(opts.redirectUri)}</code>). Recordaremos tu elección en este navegador (<a href="/oauth/forget" target="_blank" rel="noopener">olvidar decisión</a>).</p>
<div class="row"><button type="submit" name="decision" value="deny">Cancelar</button>
<button class="primary" type="submit" name="decision" value="approve">Continuar con GitHub</button></div>
</form>
<p class="small">Proyecto independiente y de código abierto; no está afiliado ni respaldado por GitHub ni por Anthropic.</p>`;
  return htmlPage("Autorizar acceso a GitHub", body);
}

/** Lists the GitHub accounts linked so far in a multi-account flow. */
export function accountsPage(opts: {
  logins: string[];
  requestToken: string;
  canAdd: boolean;
  maxAccounts: number;
  notice?: string;
  redirectHost: string;
}): Response {
  const several = opts.logins.length > 1;
  const items = opts.logins
    .map((login, i) => {
      const name = `<strong>@${escapeHtml(login)}</strong>`;
      const primary = i === 0 ? `<span class="tag">principal</span>` : `<button type="submit" name="action" value="primary:${i}">Hacer principal</button>`;
      const remove = several ? `<button type="submit" name="action" value="remove:${i}">Quitar</button>` : "";
      return `<li>${name}${primary}${remove}</li>`;
    })
    .join("");
  const add = opts.canAdd
    ? `<button class="full" type="submit" name="action" value="add">Añadir otra cuenta de GitHub</button>
<p class="small">GitHub te mostrará el selector de cuentas: elige otra cuenta o entra con otra («Use a different account»).</p>`
    : `<p class="small">Llegaste al máximo de ${opts.maxAccounts} cuentas por conexión.</p>`;
  const body = `
<h1>Cuentas de GitHub de esta conexión</h1>
${opts.notice ? `<p class="notice">${escapeHtml(opts.notice)}</p>` : ""}
<form method="post" action="/oauth/accounts">
<input type="hidden" name="request" value="${escapeHtml(opts.requestToken)}">
<ul class="accts">${items}</ul>
<p class="small">Claude actuará con la cuenta principal salvo que indique otra en cada acción.</p>
${add}
<div class="row"><button type="submit" name="action" value="cancel">Cancelar</button>
<button class="primary" type="submit" name="action" value="finish">Terminar y volver a ${escapeHtml(opts.redirectHost)}</button></div>
</form>
<p class="small">Este paso caduca en 15 minutos.</p>`;
  return htmlPage("Cuentas de GitHub", body);
}

/** Shown when a person opens the MCP URL in a browser (an API endpoint, not a page). */
export function mcpHelpPage(opts: { mcpUrl: string; installLink: string; wwwAuthenticate: string }): Response {
  const body = `
<h1>Esta dirección es para Claude</h1>
<p>Es la URL del conector de GitHub. No se abre en el navegador: se agrega a Claude una sola vez.</p>
<p><a class="btn" href="${escapeHtml(opts.installLink)}">Agregar a Claude</a></p>
<p class="small">El botón abre claude.ai con el formulario ya lleno. Pulsa <strong>Add</strong>, luego <strong>Connect</strong> y autoriza con tu GitHub.
Agregarlo desde la app móvil de Claude está en beta; si falla, hazlo desde claude.ai en el navegador o desde Claude Desktop.</p>
<p class="small">A mano: claude.ai → Customize → Connectors → Add custom connector → <code>${escapeHtml(opts.mcpUrl)}</code></p>`;
  const res = htmlPage("GitHub Total Control · agregar a Claude", body, 401);
  res.headers.set("WWW-Authenticate", opts.wwwAuthenticate);
  return res;
}
