// Servidor de autorización OAuth 2.1 sin estado que delega la identidad en GitHub.
// Flujo: Claude → /oauth/authorize (consentimiento) → GitHub → /oauth/callback → Claude → /oauth/token.
import type { AuthInfo } from "@modelcontextprotocol/server";
import { config, baseUrlFor, MCP_PATH } from "../config";
import { clientSecretFor, seal, sha256Base64Url, timingSafeEqual, tryUnseal, unseal } from "../crypto";
import { ClientError, clientAllowsRedirect, registerClient, resolveClient, safeUrl, type OAuthClient } from "./clients";
import { exchangeGithubCode, fetchGithubIdentity, isAllowedLogin, revokeGithubToken } from "./github";
import { consentPage, errorPage } from "./html";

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
  console.log(`[oauth] error ${status} ${error}: ${description}`);
  return json({ error, error_description: description }, status);
};
const log = (msg: string) => console.log(`[oauth] ${msg}`);

// ---------- Metadatos ----------

export function protectedResourceMetadata(req: Request) {
  const base = baseUrlFor(req);
  return json({
    resource: `${base}${MCP_PATH}`,
    authorization_servers: [base],
    scopes_supported: ["github"],
    bearer_methods_supported: ["header"],
    resource_name: "GitHub MCP (unificado)",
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
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return oauthError("invalid_client_metadata", "El cuerpo debe ser JSON");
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
  if (!challenge || (p.get("code_challenge_method") ?? "plain") !== "S256") {
    return fail("invalid_request", "PKCE S256 es obligatorio");
  }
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
  const requestToken = await seal("authreq", authReq, 15 * 60);
  log(`authorize consent client=${client.kind}:${client.name} redirect=${effectiveRedirect}`);
  return consentPage({
    clientName: client.name,
    redirectHost: safeUrl(effectiveRedirect)?.host ?? effectiveRedirect,
    requestToken,
    allowedUsers: config.allowedUsers,
  });
}

export async function handleAuthorizePost(req: Request) {
  if (!config.oauthConfigured) return setupMissingPage();
  const base = baseUrlFor(req);
  const form = await req.formData().catch(() => null);
  const authReq = await tryUnseal<AuthRequest>("authreq", form?.get("request")?.toString());
  if (!authReq) return errorPage("Solicitud expirada", "La solicitud de autorización expiró o no es válida. Vuelve a conectar desde Claude.");
  if (form?.get("decision") !== "approve") {
    return redirectWithParams(authReq.ru, { error: "access_denied", error_description: "El usuario canceló", state: authReq.st, iss: base }, 303);
  }
  log(`authorize approved client=${authReq.cn}`);
  const ghState = await seal("ghstate", authReq, 15 * 60);
  const gh = new URL(`${config.githubWebUrl}/login/oauth/authorize`);
  gh.searchParams.set("client_id", config.githubClientId);
  gh.searchParams.set("redirect_uri", `${base}/oauth/callback`);
  gh.searchParams.set("scope", config.githubScopes);
  gh.searchParams.set("state", ghState);
  gh.searchParams.set("allow_signup", "false");
  return new Response(null, { status: 303, headers: { Location: gh.toString(), "Cache-Control": "no-store" } });
}

// ---------- Retorno desde GitHub ----------

export async function handleCallback(req: Request) {
  if (!config.oauthConfigured) return setupMissingPage();
  const base = baseUrlFor(req);
  const p = new URL(req.url).searchParams;
  const authReq = await tryUnseal<AuthRequest>("ghstate", p.get("state"));
  if (!authReq) return errorPage("Sesión de autorización no válida", "El parámetro state expiró o fue alterado. Vuelve a conectar desde Claude.");
  const back = (params: Record<string, string | undefined>) => redirectWithParams(authReq.ru, { ...params, state: authReq.st, iss: base });

  const ghError = p.get("error");
  if (ghError) return back({ error: "access_denied", error_description: p.get("error_description") ?? ghError });
  const code = p.get("code");
  if (!code) return back({ error: "invalid_request", error_description: "GitHub no devolvió un código" });

  let token: string;
  let scopes: string;
  try {
    ({ token, scopes } = await exchangeGithubCode(code, `${base}/oauth/callback`));
  } catch (e) {
    return errorPage("GitHub rechazó la autorización", e instanceof Error ? e.message : String(e), 502);
  }
  const identity = await fetchGithubIdentity(token).catch(() => null);
  if (!identity) return errorPage("No se pudo leer tu usuario de GitHub", "GitHub no aceptó el token recién emitido.", 502);
  if (!config.allowedUsers.length) {
    await revokeGithubToken(token).catch(() => false);
    return errorPage(
      "Falta la lista de cuentas permitidas",
      `Agrega tu usuario (${identity.login}) en la variable ALLOWED_GITHUB_USERS de Vercel y vuelve a desplegar.`,
      403,
    );
  }
  if (!isAllowedLogin(identity.login)) {
    await revokeGithubToken(token).catch(() => false);
    return errorPage("Cuenta no autorizada", `La cuenta de GitHub «${identity.login}» no está en ALLOWED_GITHUB_USERS.`, 403);
  }
  log(`callback ok login=${identity.login} scopes=${scopes || identity.scopes}`);
  const ourCode = await seal(
    "code",
    { ...authReq, gt: token, gs: scopes || identity.scopes, gl: identity.login, gi: identity.id },
    5 * 60,
  );
  return back({ code: ourCode });
}

// ---------- Endpoint de tokens ----------

interface Grant extends Record<string, unknown> {
  gt: string;
  gs: string;
  gl: string;
  gi: number;
  cid: string;
  sc: string;
  res?: string;
}

async function readParams(req: Request): Promise<URLSearchParams> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(body)) if (v !== undefined && v !== null) params.set(k, String(v));
    return params;
  }
  return new URLSearchParams(await req.text());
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

async function issueTokens(grant: Grant) {
  const clean: Grant = { gt: grant.gt, gs: grant.gs, gl: grant.gl, gi: grant.gi, cid: grant.cid, sc: grant.sc, res: grant.res };
  const access = await seal("access", clean, config.accessTokenTtl);
  const refresh = await seal("refresh", clean, config.refreshTokenTtl);
  return json({
    access_token: access,
    token_type: "Bearer",
    expires_in: config.accessTokenTtl,
    refresh_token: refresh,
    scope: clean.sc,
  });
}

export async function handleToken(req: Request) {
  if (!config.oauthConfigured) return oauthError("temporarily_unavailable", "GitHub OAuth no está configurado", 503);
  const params = await readParams(req);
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
    if (!isAllowedLogin(code.gl)) return oauthError("invalid_grant", "Cuenta no autorizada");
    log(`token issued (authorization_code) login=${code.gl}`);
    return issueTokens({ gt: code.gt, gs: code.gs, gl: code.gl, gi: code.gi, cid: code.cid, sc: code.sc, res: code.res });
  }

  if (grantType === "refresh_token") {
    const grant = await tryUnseal<Grant>("refresh", params.get("refresh_token"));
    if (!grant) return oauthError("invalid_grant", "Refresh token inválido o expirado");
    if (grant.cid !== client.clientId) return oauthError("invalid_grant", "El refresh token pertenece a otro cliente");
    if (!isAllowedLogin(grant.gl)) return oauthError("invalid_grant", "Cuenta no autorizada");
    const identity = await fetchGithubIdentity(grant.gt).catch(() => undefined);
    if (identity === null) return oauthError("invalid_grant", "GitHub revocó el acceso; vuelve a conectar");
    log(`token refreshed login=${grant.gl}`);
    return issueTokens(grant);
  }

  return oauthError("unsupported_grant_type", `grant_type no soportado: ${grantType ?? "(vacío)"}`);
}

// ---------- Revocación ----------

export async function handleRevoke(req: Request) {
  const params = await readParams(req);
  const token = params.get("token");
  const grant = (await tryUnseal<Grant>("access", token)) ?? (await tryUnseal<Grant>("refresh", token));
  if (grant) await revokeGithubToken(grant.gt).catch(() => false);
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
  if (!isAllowedLogin(grant.gl)) return undefined;
  return {
    token: bearer,
    clientId: grant.cid,
    scopes: (grant.sc ?? "github").split(" "),
    expiresAt: grant.exp,
    extra: { githubToken: grant.gt, login: grant.gl, githubScopes: grant.gs },
  };
}
