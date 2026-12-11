// Servidor de autorización OAuth 2.1 sin estado que delega la identidad en GitHub.
// Flujo: Claude → /oauth/authorize (consentimiento) → GitHub → /oauth/callback → Claude → /oauth/token.
import type { AuthInfo } from "@modelcontextprotocol/server";
import { config, baseUrlFor, MCP_PATH, type ScopePreset } from "../config";
import { clientSecretFor, seal, sha256Base64Url, timingSafeEqual, tryUnseal, unseal } from "../crypto";
import { ClientError, clientAllowsRedirect, registerClient, resolveClient, safeUrl, type OAuthClient } from "./clients";
import {
  accessTtlFor,
  accountFrom,
  accountsOf,
  anyExpired,
  MAX_ACCOUNTS,
  renewAccount,
  type Account,
} from "./accounts";
import { exchangeGithubCode, fetchGithubIdentity, isAllowedLogin, revokeGithubToken } from "./github";
import { accountsPage, consentPage, errorPage, htmlPage } from "./html";

const SUPPORTED_SCOPES = ["github", "offline_access"];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

export const corsPreflight = () => new Response(null, { status: 204, headers: CORS });

const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { ...CORS, "Cache-Control": "no-store", Pragma: "no-cache", ...extra } });

const oauthError = (error: string, description: string, status = 400) => {
  console.log(`[oauth] ${logSafe(`error ${status} ${error}: ${description}`)}`);
  return json({ error, error_description: description }, status);
};
export const logSafe = (value: string) =>
  value
    .replace(/\n/g, "")
    .replace(/\r/g, "")
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, "")
    .slice(0, 500);
const log = (msg: string) => console.log(`[oauth] ${logSafe(msg)}`);

// ---------- Metadatos ----------

export function protectedResourceMetadata(req: Request) {
  const base = baseUrlFor(req);
  return json({
    resource: `${base}${MCP_PATH}`,
    authorization_servers: [base],
    scopes_supported: ["github"],
    bearer_methods_supported: ["header"],
    resource_name: "GitHub Total Control",
    resource_documentation: `${base}/`,
  });
}

export function authorizationServerMetadata(req: Request) {
  const base = baseUrlFor(req);
  return json({
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: SUPPORTED_SCOPES,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${base}/`,
  });
}

// ---------- Registro dinámico ----------

export async function handleRegister(req: Request) {
  if (!config.oauthConfigured) return oauthError("temporarily_unavailable", "El servidor aún no tiene GitHub OAuth configurado", 503);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(await readBody(req)) as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("not an object");
  } catch (e) {
    if (e instanceof ClientError) return oauthError(e.code, e.message, 413);
    return oauthError("invalid_client_metadata", "El cuerpo debe ser un objeto JSON");
  }
  try {
    const registered = await registerClient(body);
    log(`register ok name=${String(registered.client_name)} redirect=${JSON.stringify(registered.redirect_uris)} auth=${String(registered.token_endpoint_auth_method)}`);
    return json(registered, 201);
  } catch (e) {
    if (e instanceof ClientError) return oauthError(e.code, e.message);
    throw e;
  }
}

// ---------- Autorización ----------

interface AuthRequest extends Record<string, unknown> {
  cid: string;
  ru: string;
  cc: string;
  st?: string;
  res?: string;
  sc: string;
  cn: string;
  gp?: ScopePreset;
  xs?: string;
  sb?: string;
  /** 1 when the person chose to link several GitHub accounts in this connection. */
  m?: number;
  /** Id of this multi-account flow; binds the pending-account cookies to it. */
  rid?: string;
}

function normalizeScope(scope: string | null): string {
  const requested = (scope ?? "").split(/\s+/).filter(Boolean);
  const kept = requested.filter((s) => SUPPORTED_SCOPES.includes(s));
  if (!kept.includes("github")) kept.unshift("github");
  return [...new Set(kept)].join(" ");
}

function redirectWithParams(target: string, params: Record<string, string | undefined>, status = 302) {
  const url = new URL(target);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  return new Response(null, { status, headers: { Location: url.toString(), "Cache-Control": "no-store" } });
}

function setupMissingPage() {
  return errorPage(
    "Servidor sin configurar",
    "Faltan GITHUB_CLIENT_ID y GITHUB_CLIENT_SECRET en las variables de entorno de Vercel. Abre la página principal del servidor para ver los pasos.",
    503,
  );
}

// ---- Remembered consent (per browser, client and redirect URI) ----

const CONSENT_TTL = 365 * 24 * 3600;
const consentCookieName = (base: string) => (base.startsWith("https://") ? "__Host-ghmcp-consent" : "ghmcp-consent");

function cookieValue(req: Request, name: string): string | undefined {
  const raw = req.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

function setCookie(base: string, name: string, value: string, maxAge: number, sameSite: "Lax" | "Strict") {
  const secure = base.startsWith("https://") ? "; Secure" : "";
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=${sameSite}${secure}`;
}

function cookieHeader(base: string, value: string, maxAge: number) {
  return setCookie(base, consentCookieName(base), value, maxAge, "Lax");
}

// CSRF protection for the consent form (double-submit): a per-browser random value lives in a SameSite=Strict
// cookie and inside the sealed request; a cross-site POST carries neither the cookie nor a matching value.
const csrfCookieName = (base: string) => (base.startsWith("https://") ? "__Host-ghmcp-csrf" : "ghmcp-csrf");

function csrfValue(req: Request, base: string): { value: string; fresh: boolean } {
  const existing = cookieValue(req, csrfCookieName(base));
  if (existing && /^[A-Za-z0-9_-]{22,64}$/.test(existing)) return { value: existing, fresh: false };
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return { value: Buffer.from(bytes).toString("base64url"), fresh: true };
}

async function consentKey(clientId: string, redirectUri: string) {
  const u = safeUrl(redirectUri);
  const normalized = u && u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) ? `http://${u.hostname}${u.pathname}` : redirectUri;
  return (await sha256Base64Url(`${clientId}|${normalized}`)).slice(0, 22);
}

/** p: permissions preset. m: 1 = link several accounts. Entries saved before multi-account support lack `m`. */
type ConsentEntry = { k: string; p: ScopePreset; m?: number };

async function readConsents(req: Request, base: string): Promise<ConsentEntry[]> {
  const data = await tryUnseal<{ e: ConsentEntry[] }>("consent", cookieValue(req, consentCookieName(base)));
  return Array.isArray(data?.e) ? data.e : [];
}

// The GitHub "state" is bound to the browser that approved (MCP security best practices): a random nonce goes
// inside the sealed state and into a short-lived cookie; the callback only proceeds when both match, so a
// callback URL replayed into another browser (login CSRF) is rejected.
const flowCookiePrefix = (base: string) => (base.startsWith("https://") ? "__Host-ghmcp-flow-" : "ghmcp-flow-");
const FLOW_TTL = 15 * 60;

function randomToken(bytes = 18) {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
}

async function startGithubFlow(base: string, authReq: AuthRequest, preset: ScopePreset, status: number, extraCookies: string[] = []) {
  const sb = randomToken();
  const ghState = await seal("ghstate", { ...authReq, gp: preset, sb }, FLOW_TTL);
  const gh = new URL(`${config.githubWebUrl}/login/oauth/authorize`);
  gh.searchParams.set("client_id", config.githubClientId);
  gh.searchParams.set("redirect_uri", `${base}/oauth/callback`);
  gh.searchParams.set("scope", config.scopesFor(preset));
  gh.searchParams.set("state", ghState);
  gh.searchParams.set("allow_signup", "false");
  // Linking several accounts: always show GitHub's account picker so the person chooses (or signs in to)
  // the account to add instead of GitHub reusing the one already active in this browser.
  if (authReq.m) gh.searchParams.set("prompt", "select_account");
  const headers = new Headers({ Location: gh.toString(), "Cache-Control": "no-store" });
  headers.append("Set-Cookie", setCookie(base, `${flowCookiePrefix(base)}${sb.slice(0, 12)}`, sb, FLOW_TTL, "Lax"));
  for (const c of extraCookies) headers.append("Set-Cookie", c);
  return new Response(null, { status, headers });
}

// ---- Accounts linked during a multi-account flow ----
// Between GitHub round trips the accounts already authorized wait in sealed, HttpOnly cookies, one per account
// (a single cookie would hit the 4 KB limit), each bound to the flow id. They expire with the flow.

const pendingCookieName = (base: string, slot: number) => `${base.startsWith("https://") ? "__Host-" : ""}ghmcp-acct-${slot}`;

async function readPendingAccounts(req: Request, base: string, rid: string): Promise<Account[]> {
  const accounts: Account[] = [];
  for (let slot = 0; slot < MAX_ACCOUNTS; slot++) {
    const data = await tryUnseal<{ rid: string; a: Account }>("pending", cookieValue(req, pendingCookieName(base, slot)));
    if (data && data.rid === rid && data.a && typeof data.a.t === "string") accounts.push(data.a);
  }
  return accounts;
}

async function pendingAccountCookies(base: string, rid: string, accounts: Account[]): Promise<string[]> {
  const cookies: string[] = [];
  for (let slot = 0; slot < MAX_ACCOUNTS; slot++) {
    const a = accounts[slot];
    cookies.push(
      a
        ? setCookie(base, pendingCookieName(base, slot), await seal("pending", { rid, a }, FLOW_TTL), FLOW_TTL, "Lax")
        : setCookie(base, pendingCookieName(base, slot), "", 0, "Lax"),
    );
  }
  return cookies;
}

/** The page that lists the accounts linked so far, with a fresh CSRF value for its form. */
async function renderAccountsPage(base: string, authReq: AuthRequest, accounts: Account[], notice: string | undefined, extraCookies: string[]) {
  const xs = randomToken();
  const { sb: _sb, xs: _xs, ...clean } = authReq;
  const requestToken = await seal("authreq", { ...clean, xs }, FLOW_TTL);
  const page = accountsPage({
    logins: accounts.map((a) => a.l),
    requestToken,
    canAdd: accounts.length < MAX_ACCOUNTS,
    maxAccounts: MAX_ACCOUNTS,
    notice,
    redirectHost: safeUrl(authReq.ru)?.host ?? authReq.ru,
  });
  for (const c of extraCookies) page.headers.append("Set-Cookie", c);
  page.headers.append("Set-Cookie", setCookie(base, csrfCookieName(base), xs, 24 * 3600, "Strict"));
  return page;
}

/** The single-use authorization code handed back to Claude, carrying every linked account. */
async function authorizationCode(authReq: AuthRequest, accounts: Account[], scopes: string) {
  const { sb: _sb, gp: _gp, xs: _xs, m: _m, rid: _rid, ...codeReq } = authReq;
  const primary = accounts[0];
  return seal("code", { ...codeReq, a: accounts, gt: primary.t, gs: scopes, gl: primary.l, gi: primary.i }, 120);
}

export async function handleForgetConsent(req: Request) {
  const base = baseUrlFor(req);
  const res = htmlPage(
    "Decisión olvidada",
    "<h1>Listo</h1><p>La próxima vez que conectes Claude te volveremos a mostrar las opciones de permisos.</p>",
  );
  res.headers.append("Set-Cookie", cookieHeader(base, "", 0));
  return res;
}

export async function handleAuthorizeGet(req: Request) {
  if (!config.oauthConfigured) return setupMissingPage();
  const base = baseUrlFor(req);
  const p = new URL(req.url).searchParams;
  const clientId = p.get("client_id");
  const redirectUri = p.get("redirect_uri") ?? "";

  let client: OAuthClient;
  try {
    client = await resolveClient(clientId);
  } catch (e) {
    return errorPage("Cliente no válido", e instanceof Error ? e.message : String(e));
  }
  const effectiveRedirect = redirectUri || (client.redirectUris.length === 1 ? client.redirectUris[0] : "");
  if (!effectiveRedirect || !clientAllowsRedirect(client, effectiveRedirect)) {
    return errorPage("Redirección no permitida", `La URI de redirección no está registrada o no está permitida: ${effectiveRedirect || "(vacía)"}`);
  }
  const state = p.get("state") ?? undefined;
  const fail = (error: string, description: string) =>
    redirectWithParams(effectiveRedirect, { error, error_description: description, state, iss: base });

  if (p.get("response_type") !== "code") return fail("unsupported_response_type", "Solo se admite response_type=code");
  const challenge = p.get("code_challenge");
  if (!challenge || (p.get("code_challenge_method") ?? "plain") !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
    return fail("invalid_request", "PKCE S256 es obligatorio (code_challenge de 43 a 128 caracteres base64url)");
  }
  if ((p.get("state") ?? "").length > 1024) return fail("invalid_request", "state demasiado largo");
  const resource = p.get("resource") ?? undefined;
  if (resource && resource.replace(/\/+$/, "") !== `${base}${MCP_PATH}` && resource.replace(/\/+$/, "") !== base) {
    return fail("invalid_target", `Recurso desconocido: ${resource}`);
  }
  const authReq: AuthRequest = {
    cid: client.clientId,
    ru: effectiveRedirect,
    cc: challenge,
    st: state,
    res: resource,
    sc: normalizeScope(p.get("scope")),
    cn: client.name,
  };
  const key = await consentKey(client.clientId, effectiveRedirect);
  const remembered = (await readConsents(req, base)).find((e) => e.k === key);
  // Decisions saved before multi-account support (no `m`) show the page once more so the new option can be chosen.
  if (remembered && typeof remembered.m === "number") {
    const multi = remembered.m === 1;
    log(`authorize auto-approved (remembered) client=${client.kind}:${client.name} preset=${remembered.p} multi=${multi ? "yes" : "no"}`);
    return startGithubFlow(base, multi ? { ...authReq, m: 1, rid: randomToken() } : authReq, remembered.p, 302);
  }
  const csrf = csrfValue(req, base);
  const requestToken = await seal("authreq", { ...authReq, xs: csrf.value }, 15 * 60);
  log(`authorize consent client=${client.kind}:${client.name} redirect=${effectiveRedirect}`);
  const redirect = safeUrl(effectiveRedirect);
  const page = consentPage({
    clientName: client.name,
    // A Client ID Metadata Document is self-asserted: name the host of its URL; a dynamically registered name is unverified.
    clientOrigin: client.kind === "cimd" ? (safeUrl(client.clientId)?.host ?? "") : "",
    redirectUri: effectiveRedirect,
    redirectHost: redirect?.host ?? effectiveRedirect,
    loopbackRedirect: Boolean(redirect && redirect.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(redirect.hostname)),
    requestToken,
    allowedUsers: config.openAccess ? [] : config.allowedUsers,
    fullScopes: config.githubScopes,
    standardScopes: config.githubScopesStandard,
    preset: remembered?.p ?? "full",
    maxAccounts: MAX_ACCOUNTS,
  });
  page.headers.append("Set-Cookie", setCookie(base, csrfCookieName(base), csrf.value, 24 * 3600, "Strict"));
  return page;
}

export async function handleAuthorizePost(req: Request) {
  if (!config.oauthConfigured) return setupMissingPage();
  const base = baseUrlFor(req);
  const form = await readForm(req);
  if (!form) return errorPage("Solicitud no válida", "Cuerpo demasiado grande o ilegible", 413);
  const authReq = await tryUnseal<AuthRequest>("authreq", form?.get("request")?.toString());
  if (!authReq) return errorPage("Solicitud expirada", "La solicitud de autorización expiró o no es válida. Vuelve a conectar desde Claude.");
  const site = req.headers.get("sec-fetch-site");
  const cookieCsrf = cookieValue(req, csrfCookieName(base));
  if ((site && site !== "same-origin" && site !== "none") || !authReq.xs || !cookieCsrf || !timingSafeEqual(cookieCsrf, authReq.xs)) {
    log(`authorize POST rejected (csrf) site=${site ?? "-"} cookie=${cookieCsrf ? "present" : "missing"}`);
    return errorPage(
      "Solicitud no válida",
      "Esta confirmación no salió de la página de autorización de este navegador. Vuelve a conectar desde Claude.",
      403,
    );
  }
  if (form?.get("decision") !== "approve") {
    return redirectWithParams(authReq.ru, { error: "access_denied", error_description: "El usuario canceló", state: authReq.st, iss: base }, 303);
  }
  const preset: ScopePreset = form?.get("preset") === "standard" ? "standard" : "full";
  const multi = form?.get("multi") === "1";
  log(`authorize approved client=${authReq.cn} preset=${preset} multi=${multi ? "yes" : "no"}`);
  const key = await consentKey(authReq.cid, authReq.ru);
  const entry: ConsentEntry = { k: key, p: preset, m: multi ? 1 : 0 };
  const entries = [entry, ...(await readConsents(req, base)).filter((e) => e.k !== key)].slice(0, 20);
  const cookie = cookieHeader(base, await seal("consent", { e: entries }, CONSENT_TTL), CONSENT_TTL);
  const { xs: _csrf, ...cleanReq } = authReq;
  const flowReq: AuthRequest = multi ? { ...(cleanReq as AuthRequest), m: 1, rid: randomToken() } : (cleanReq as AuthRequest);
  return startGithubFlow(base, flowReq, preset, 303, [cookie]);
}

// ---------- Retorno desde GitHub ----------

export async function handleCallback(req: Request) {
  if (!config.oauthConfigured) return setupMissingPage();
  const base = baseUrlFor(req);
  const p = new URL(req.url).searchParams;
  const authReq = await tryUnseal<AuthRequest>("ghstate", p.get("state"));
  if (!authReq) return errorPage("Sesión de autorización no válida", "El parámetro state expiró o fue alterado. Vuelve a conectar desde Claude.");
  const flowCookie = authReq.sb ? `${flowCookiePrefix(base)}${authReq.sb.slice(0, 12)}` : "";
  const bound = authReq.sb ? cookieValue(req, flowCookie) : undefined;
  if (!authReq.sb || !bound || !timingSafeEqual(bound, authReq.sb)) {
    log(`callback rejected: flow not started in this browser (cookie ${bound ? "mismatch" : "missing"})`);
    // A reload or the back button replays a callback whose single-use cookie is gone. If this browser holds the
    // accounts already linked in the same multi-account flow, show that list again; the code is never used here.
    if (authReq.m && authReq.rid) {
      const linked = await readPendingAccounts(req, base, authReq.rid);
      if (linked.length) {
        return renderAccountsPage(
          base,
          authReq,
          linked,
          "Ese paso de GitHub ya se había usado o caducó y no se añadió ninguna cuenta. Para añadir otra, pulsa «Añadir otra cuenta de GitHub».",
          [],
        );
      }
    }
    return errorPage(
      "Autorización no iniciada en este navegador",
      "Por seguridad, la conexión debe terminar en el mismo navegador donde empezó. Vuelve a conectar desde Claude.",
      400,
    );
  }
  const clearFlow = setCookie(base, flowCookie, "", 0, "Lax");
  const back = (params: Record<string, string | undefined>) => {
    const res = redirectWithParams(authReq.ru, { ...params, state: authReq.st, iss: base });
    res.headers.append("Set-Cookie", clearFlow);
    return res;
  };

  const ghError = p.get("error");
  if (ghError) return back({ error: "access_denied", error_description: p.get("error_description") ?? ghError });
  const code = p.get("code");
  if (!code) return back({ error: "invalid_request", error_description: "GitHub no devolvió un código" });

  let tokens: Awaited<ReturnType<typeof exchangeGithubCode>>;
  try {
    tokens = await exchangeGithubCode(code, `${base}/oauth/callback`);
  } catch (e) {
    return errorPage("GitHub rechazó la autorización", e instanceof Error ? e.message : String(e), 502);
  }
  const identity = await fetchGithubIdentity(tokens.token).catch(() => null);
  if (!identity) return errorPage("No se pudo leer tu usuario de GitHub", "GitHub no aceptó el token recién emitido.", 502);
  if (!isAllowedLogin(identity.login)) {
    await revokeGithubToken(tokens.token).catch(() => false);
    return errorPage("Cuenta no autorizada", `La cuenta de GitHub «${identity.login}» no está en ALLOWED_GITHUB_USERS.`, 403);
  }
  const account = accountFrom(tokens, identity.login, identity.id, identity.expiresAt);
  const scopes = tokens.scopes || identity.scopes;
  log(
    `callback ok login=${identity.login} scopes=${scopes} expiring=${account.e ? `yes(${account.r ? "refreshable" : "no refresh token"})` : "no"}` +
      ` multi=${authReq.m ? "yes" : "no"}`,
  );

  if (!authReq.m || !authReq.rid) return back({ code: await authorizationCode(authReq, [account], scopes) });

  // Multi-account flow: add this account to the ones linked so far and let the person add another or finish.
  const accounts = await readPendingAccounts(req, base, authReq.rid);
  let notice: string | undefined;
  const same = accounts.findIndex((a) => a.i === account.i);
  if (same >= 0) {
    const replaced = accounts[same];
    accounts[same] = account;
    if (replaced.t !== account.t) await revokeGithubToken(replaced.t).catch(() => false);
    notice = `@${account.l} ya estaba en la lista: se actualizó su autorización.`;
  } else if (accounts.length >= MAX_ACCOUNTS) {
    await revokeGithubToken(account.t).catch(() => false);
    notice = `Ya hay ${MAX_ACCOUNTS} cuentas, el máximo por conexión; @${account.l} no se añadió.`;
  } else {
    accounts.push(account);
  }
  const cookies = [clearFlow, ...(await pendingAccountCookies(base, authReq.rid, accounts))];
  return renderAccountsPage(base, { ...authReq, gs: scopes } as AuthRequest, accounts, notice, cookies);
}

// ---------- Varias cuentas: añadir, quitar, elegir la principal, terminar ----------

export async function handleAccountsPost(req: Request) {
  if (!config.oauthConfigured) return setupMissingPage();
  const base = baseUrlFor(req);
  const form = await readForm(req);
  if (!form) return errorPage("Solicitud no válida", "Cuerpo demasiado grande o ilegible", 413);
  const authReq = await tryUnseal<AuthRequest & { gs?: string }>("authreq", form?.get("request")?.toString());
  if (!authReq || !authReq.m || !authReq.rid) {
    return errorPage("Solicitud expirada", "Este paso expiró (15 minutos) o no es válido. Vuelve a conectar desde Claude.");
  }
  const site = req.headers.get("sec-fetch-site");
  const cookieCsrf = cookieValue(req, csrfCookieName(base));
  if ((site && site !== "same-origin" && site !== "none") || !authReq.xs || !cookieCsrf || !timingSafeEqual(cookieCsrf, authReq.xs)) {
    log(`accounts POST rejected (csrf) site=${site ?? "-"} cookie=${cookieCsrf ? "present" : "missing"}`);
    return errorPage("Solicitud no válida", "Esta acción no salió de la página de cuentas de este navegador. Vuelve a conectar desde Claude.", 403);
  }
  const rid = authReq.rid;
  const accounts = await readPendingAccounts(req, base, rid);
  const action = form?.get("action")?.toString() ?? "";
  const clearPending = () => pendingAccountCookies(base, rid, []);

  if (action === "cancel") {
    await Promise.all(accounts.map((a) => revokeGithubToken(a.t).catch(() => false)));
    const res = redirectWithParams(authReq.ru, { error: "access_denied", error_description: "El usuario canceló", state: authReq.st, iss: base }, 303);
    for (const c of await clearPending()) res.headers.append("Set-Cookie", c);
    return res;
  }
  if (!accounts.length) {
    return errorPage("Sin cuentas", "No quedan cuentas autorizadas en este paso (quizá expiró). Vuelve a conectar desde Claude.");
  }
  if (action === "add") {
    if (accounts.length >= MAX_ACCOUNTS) {
      return renderAccountsPage(base, authReq, accounts, `Ya hay ${MAX_ACCOUNTS} cuentas, el máximo por conexión.`, []);
    }
    const { xs: _xs, ...flowReq } = authReq;
    return startGithubFlow(base, flowReq as AuthRequest, authReq.gp ?? "full", 303);
  }
  const index = (prefix: string) => {
    const n = Number(action.slice(prefix.length));
    return Number.isInteger(n) && n >= 0 && n < accounts.length ? n : -1;
  };
  if (action.startsWith("remove:")) {
    const i = index("remove:");
    if (i < 0 || accounts.length < 2) return renderAccountsPage(base, authReq, accounts, "Debe quedar al menos una cuenta.", []);
    const [removed] = accounts.splice(i, 1);
    await revokeGithubToken(removed.t).catch(() => false);
    return renderAccountsPage(base, authReq, accounts, `Se quitó @${removed.l}.`, await pendingAccountCookies(base, rid, accounts));
  }
  if (action.startsWith("primary:")) {
    const i = index("primary:");
    if (i > 0) accounts.unshift(...accounts.splice(i, 1));
    return renderAccountsPage(base, authReq, accounts, `@${accounts[0].l} es ahora la cuenta principal.`, await pendingAccountCookies(base, rid, accounts));
  }
  if (action === "finish") {
    log(`accounts finish logins=${accounts.map((a) => a.l).join(",")}`);
    const code = await authorizationCode(authReq, accounts, typeof authReq.gs === "string" ? authReq.gs : "");
    const res = redirectWithParams(authReq.ru, { code, state: authReq.st, iss: base }, 303);
    for (const c of await clearPending()) res.headers.append("Set-Cookie", c);
    return res;
  }
  return renderAccountsPage(base, authReq, accounts, undefined, []);
}

// ---------- Endpoint de tokens ----------

/**
 * What our access and refresh tokens carry (sealed). `a` lists every linked GitHub account, primary first;
 * gt/gl/gi repeat the primary account so tokens stay readable by earlier versions of this server.
 */
interface Grant extends Record<string, unknown> {
  a?: Account[];
  gt: string;
  gs: string;
  gl: string;
  gi: number;
  cid: string;
  sc: string;
  res?: string;
}

const MAX_BODY = 64 * 1024;

/** Reads at most MAX_BODY bytes, also when the body has no Content-Length (chunked): it stops reading past the limit. */
async function readBody(req: Request): Promise<string> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY) throw new ClientError("invalid_request", "Cuerpo demasiado grande");
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY) {
      await reader.cancel().catch(() => undefined);
      throw new ClientError("invalid_request", "Cuerpo demasiado grande");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** HTML form bodies (application/x-www-form-urlencoded), bounded like readBody. */
async function readForm(req: Request): Promise<URLSearchParams | null> {
  try {
    return new URLSearchParams(await readBody(req));
  } catch {
    return null;
  }
}

async function readParams(req: Request): Promise<URLSearchParams> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(await readBody(req)) as Record<string, unknown>;
    } catch (e) {
      if (e instanceof ClientError) throw e;
    }
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(body)) if (v !== undefined && v !== null) params.set(k, String(v));
    return params;
  }
  return new URLSearchParams(await readBody(req));
}

function basicCredentials(req: Request): { id: string; secret: string } | null {
  const header = req.headers.get("authorization");
  if (!header?.toLowerCase().startsWith("basic ")) return null;
  try {
    const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
    const i = decoded.indexOf(":");
    if (i < 0) return null;
    return { id: decodeURIComponent(decoded.slice(0, i)), secret: decodeURIComponent(decoded.slice(i + 1)) };
  } catch {
    return null;
  }
}

async function authenticateClient(req: Request, params: URLSearchParams): Promise<OAuthClient> {
  const basic = basicCredentials(req);
  const clientId = basic?.id ?? params.get("client_id");
  const client = await resolveClient(clientId);
  if (client.confidential) {
    const secret = basic?.secret ?? params.get("client_secret") ?? "";
    if (!timingSafeEqual(secret, await clientSecretFor(client.clientId))) {
      throw new ClientError("invalid_client", "Autenticación de cliente fallida");
    }
  }
  return client;
}

/** For logs: how long the next access token lives and when the earliest GitHub token inside expires. */
function lifetimes(accounts: Account[]) {
  const expiries = accounts.map((a) => a.e).filter((e): e is number => typeof e === "number");
  const github = expiries.length ? new Date(Math.min(...expiries) * 1000).toISOString() : "none";
  return `access_ttl=${accessTtlFor(accounts)}s github_expires=${github} refreshable=${accounts.filter((a) => a.r).length}/${accounts.length}`;
}

async function issueTokens(grant: Pick<Grant, "gs" | "cid" | "sc" | "res">, accounts: Account[]) {
  const primary = accounts[0];
  const clean: Grant = { a: accounts, gt: primary.t, gs: grant.gs, gl: primary.l, gi: primary.i, cid: grant.cid, sc: grant.sc, res: grant.res };
  // An access token never outlives the GitHub tokens inside it, so Claude refreshes (and we renew them) in time.
  const accessTtl = accessTtlFor(accounts);
  const access = await seal("access", clean, accessTtl);
  const refresh = await seal("refresh", clean, config.refreshTokenTtl);
  return json({
    access_token: access,
    token_type: "Bearer",
    expires_in: accessTtl,
    refresh_token: refresh,
    scope: clean.sc,
  });
}

export async function handleToken(req: Request) {
  if (!config.oauthConfigured) return oauthError("temporarily_unavailable", "GitHub OAuth no está configurado", 503);
  let params: URLSearchParams;
  try {
    params = await readParams(req);
  } catch (e) {
    return oauthError("invalid_request", e instanceof Error ? e.message : "Solicitud no válida", 413);
  }
  let client: OAuthClient;
  try {
    client = await authenticateClient(req, params);
  } catch (e) {
    return oauthError("invalid_client", e instanceof Error ? e.message : "Cliente no válido", 401);
  }
  const grantType = params.get("grant_type");

  if (grantType === "authorization_code") {
    const code = await tryUnseal<AuthRequest & Grant>("code", params.get("code"));
    if (!code) return oauthError("invalid_grant", "Código inválido o expirado");
    if (code.cid !== client.clientId) return oauthError("invalid_grant", "El código pertenece a otro cliente");
    const redirectUri = params.get("redirect_uri");
    if (redirectUri && redirectUri !== code.ru) return oauthError("invalid_grant", "redirect_uri no coincide");
    const verifier = params.get("code_verifier");
    if (!verifier || (await sha256Base64Url(verifier)) !== code.cc) return oauthError("invalid_grant", "code_verifier no válido (PKCE)");
    const accounts = accountsOf(code);
    if (!accounts.length || !accounts.every((a) => isAllowedLogin(a.l))) return oauthError("invalid_grant", "Cuenta no autorizada");
    log(`token issued (authorization_code) login=${accounts[0].l} accounts=${accounts.map((a) => a.l).join(",")} ${lifetimes(accounts)}`);
    return issueTokens(code, accounts);
  }

  if (grantType === "refresh_token") {
    const grant = await tryUnseal<Grant>("refresh", params.get("refresh_token"));
    if (!grant) return oauthError("invalid_grant", "Refresh token inválido o expirado");
    if (grant.cid !== client.clientId) return oauthError("invalid_grant", "El refresh token pertenece a otro cliente");
    const before = accountsOf(grant);
    const outcomes = await Promise.all(before.map((a) => renewAccount(a)));
    for (const o of outcomes) if (o.kind !== "ok") log(`token refresh: account ${o.login} ${o.kind} (${o.reason})`);
    const renewed = outcomes.filter((o) => o.kind === "ok" && o.renewed).length;
    // GitHub did not answer while renewing an already expired token. If nothing was renewed, let Claude retry
    // later instead of ending the connection. If something was, GitHub already consumed those refresh tokens:
    // return the new ones and keep the unanswered account as it was, so the next refresh retries it.
    if (outcomes.some((o) => o.kind === "unavailable") && !renewed) {
      return oauthError("temporarily_unavailable", "GitHub no respondió al renovar el token; reintenta en unos minutos", 503);
    }
    const kept = outcomes.flatMap((o) => (o.kind === "dropped" ? [] : [o.account]));
    if (!kept.length) {
      return oauthError("invalid_grant", "GitHub ya no acepta esta autorización (revocada o caducada); vuelve a conectar el conector");
    }
    log(
      `token refreshed login=${kept[0].l} accounts=${kept.map((a) => a.l).join(",")}${renewed ? ` github_renewed=${renewed}` : ""} ${lifetimes(kept)}`,
    );
    // gs describes the primary account's scopes; if that account was dropped, the new primary's are unknown here.
    return issueTokens(kept[0].i === before[0]?.i ? grant : { ...grant, gs: "" }, kept);
  }

  return oauthError("unsupported_grant_type", `grant_type no soportado: ${grantType ?? "(vacío)"}`);
}

// ---------- Revocación ----------

export async function handleRevoke(req: Request) {
  let params: URLSearchParams;
  try {
    params = await readParams(req);
  } catch (e) {
    return oauthError("invalid_request", e instanceof Error ? e.message : "Solicitud no válida", 413);
  }
  const token = params.get("token");
  const grant = (await tryUnseal<Grant>("access", token)) ?? (await tryUnseal<Grant>("refresh", token));
  // Revoking the connection revokes the GitHub token of every account linked to it.
  const accounts = grant ? accountsOf(grant) : [];
  const results = await Promise.all(accounts.map((a) => revokeGithubToken(a.t).catch(() => false)));
  // Without this line a successful revocation leaves no trace in the runtime logs, so a client-side
  // "disconnect" failure could not be told apart from a call that never reached the server.
  log(
    `revoke ${grant ? accounts.map((a, i) => `login=${a.l} github=${results[i] ? "revoked" : "not revoked"}`).join(" ") : "token not recognized"}` +
      ` ua=${req.headers.get("user-agent") ?? "-"}`,
  );
  return new Response(null, { status: 200, headers: CORS });
}

// ---------- Verificación de tokens para /mcp ----------

export async function verifyMcpToken(_req: Request, bearer?: string): Promise<AuthInfo | undefined> {
  if (!bearer) return undefined;
  if (config.staticModeConfigured && config.staticApiKeys.some((k) => timingSafeEqual(k, bearer))) {
    return {
      token: bearer,
      clientId: "static-key",
      scopes: ["github"],
      extra: { githubToken: config.staticGithubToken, login: "static" },
    };
  }
  if (!config.oauthConfigured && !config.tokenSecret) return undefined;
  let grant: Grant & { exp: number };
  try {
    grant = await unseal<Grant>("access", bearer);
  } catch {
    return undefined;
  }
  const accounts = accountsOf(grant).filter((a) => isAllowedLogin(a.l));
  if (!accounts.length) return undefined;
  // A GitHub token inside expired (clock skew, or a token issued before expiry tracking): answer 401 so
  // Claude refreshes, which renews it, instead of letting tool calls fail one by one.
  if (anyExpired(accounts)) return undefined;
  return {
    token: bearer,
    clientId: grant.cid,
    scopes: (grant.sc ?? "github").split(" "),
    expiresAt: grant.exp,
    extra: {
      githubToken: accounts[0].t,
      login: accounts[0].l,
      githubScopes: grant.gs,
      accounts: accounts.map((a) => ({ login: a.l, token: a.t, expiresAt: a.e })),
    },
  };
}
