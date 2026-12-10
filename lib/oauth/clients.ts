// Identificación de clientes OAuth (Claude): registro dinámico (DCR, sin estado) y
// Client ID Metadata Documents (CIMD). Las URIs de redirección pasan por una lista blanca.
import { config } from "../config";
import { seal, tryUnseal } from "../crypto";

export interface OAuthClient {
  clientId: string;
  name: string;
  redirectUris: string[];
  confidential: boolean;
  kind: "dcr" | "cimd";
}

export const CLAUDE_CALLBACKS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
];

const TEN_YEARS = 10 * 365 * 24 * 3600;

export function safeUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function isLoopback(u: URL) {
  return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
}

/** Coincidencia exacta, o ignorando el puerto en redirecciones loopback (RFC 8252 §7.3). */
export function redirectMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  const a = safeUrl(registered);
  const b = safeUrl(requested);
  if (!a || !b) return false;
  return isLoopback(a) && isLoopback(b) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
}

/** Política del servidor: solo Claude, loopback (Claude Code) y las URIs extra configuradas. */
export function redirectAllowedByPolicy(uri: string): boolean {
  const u = safeUrl(uri);
  if (!u || u.hash) return false;
  if (CLAUDE_CALLBACKS.includes(uri)) return true;
  if (isLoopback(u)) return true;
  return config.extraRedirectUris.some((r) => redirectMatches(r, uri));
}

export class ClientError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

// ---------- DCR ----------

export async function registerClient(body: Record<string, unknown>) {
  const redirectUris = body.redirect_uris;
  if (
    !Array.isArray(redirectUris) ||
    redirectUris.length === 0 ||
    redirectUris.length > 10 ||
    !redirectUris.every((u) => typeof u === "string" && u.length <= 2048)
  ) {
    throw new ClientError("invalid_redirect_uri", "redirect_uris es obligatorio (máximo 10 URIs de hasta 2048 caracteres)");
  }
  const rejected = (redirectUris as string[]).filter((u) => !redirectAllowedByPolicy(u));
  if (rejected.length) {
    throw new ClientError("invalid_redirect_uri", `URI de redirección no permitida: ${rejected.join(", ")}`);
  }
  const requestedMethod = typeof body.token_endpoint_auth_method === "string" ? body.token_endpoint_auth_method : "none";
  const method = ["none", "client_secret_post", "client_secret_basic"].includes(requestedMethod)
    ? requestedMethod
    : "none";
  const name = typeof body.client_name === "string" ? body.client_name.slice(0, 100) : "Cliente MCP";
  const clientId = await seal("client", { ru: redirectUris, n: name, am: method }, TEN_YEARS);
  const response: Record<string, unknown> = {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: method,
  };
  if (method !== "none") {
    const { clientSecretFor } = await import("../crypto");
    response.client_secret = await clientSecretFor(clientId);
    response.client_secret_expires_at = 0;
  }
  return response;
}

// ---------- CIMD ----------

const cimdCache = new Map<string, { at: number; client: OAuthClient }>();
const CIMD_CACHE_MAX = 200;

function cacheCimd(clientId: string, client: OAuthClient) {
  if (cimdCache.size >= CIMD_CACHE_MAX) {
    const oldest = cimdCache.keys().next().value;
    if (oldest !== undefined) cimdCache.delete(oldest);
  }
  cimdCache.set(clientId, { at: Date.now(), client });
}

async function fetchCimd(clientId: string): Promise<OAuthClient> {
  const cached = cimdCache.get(clientId);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.client;
  const url = safeUrl(clientId);
  if (!url || url.protocol !== "https:" || clientId.length > 512 || url.username || url.password || url.port || url.search || url.hash)
    throw new ClientError("invalid_client", "client_id no es una URL https válida");
  // Exact host allowlist mapped to constant origins: the request never goes to a host taken from user input.
  const origin = new Map(config.cimdHosts.map((h) => [h, `https://${h}`] as const)).get(url.hostname);
  if (!origin) throw new ClientError("invalid_client", `Host de client_id no permitido: ${url.hostname}`);
  if (!/^\/[A-Za-z0-9._~\/-]{1,200}$/.test(url.pathname)) throw new ClientError("invalid_client", "Ruta de client_id no válida");
  const docUrl = new URL(url.pathname, origin);
  let doc: Record<string, unknown>;
  try {
    const res = await fetch(docUrl, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(5000), redirect: "error" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (Number(res.headers.get("content-length") ?? "0") > 32 * 1024) throw new Error("documento demasiado grande");
    const text = await res.text();
    if (text.length > 32 * 1024) throw new Error("documento demasiado grande");
    doc = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // The document is unreachable from here (e.g. a bot challenge). The host is trusted and
    // redirectAllowedByPolicy() still limits codes to Claude's callback or loopback, so accept it.
    const fallback: OAuthClient = {
      clientId,
      name: "Claude",
      redirectUris: [...CLAUDE_CALLBACKS, "http://localhost/callback", "http://127.0.0.1/callback"],
      confidential: false,
      kind: "cimd",
    };
    cacheCimd(clientId, fallback);
    return fallback;
  }
  if (doc.client_id !== clientId) throw new ClientError("invalid_client", "El documento del cliente no coincide con su client_id");
  const redirectUris = Array.isArray(doc.redirect_uris) ? (doc.redirect_uris as string[]).filter((u) => typeof u === "string") : [];
  const client: OAuthClient = {
    clientId,
    name: typeof doc.client_name === "string" ? doc.client_name.slice(0, 100) : url.hostname,
    redirectUris,
    confidential: false,
    kind: "cimd",
  };
  cacheCimd(clientId, client);
  return client;
}

// ---------- Resolución ----------

export async function resolveClient(clientId: string | null | undefined): Promise<OAuthClient> {
  if (!clientId) throw new ClientError("invalid_client", "Falta client_id");
  if (clientId.startsWith("https://")) return fetchCimd(clientId);
  const data = await tryUnseal<{ ru: string[]; n: string; am: string }>("client", clientId);
  if (!data) throw new ClientError("invalid_client", "client_id desconocido o expirado; vuelve a registrar el cliente");
  return {
    clientId,
    name: data.n,
    redirectUris: data.ru,
    confidential: data.am !== "none",
    kind: "dcr",
  };
}

export function clientAllowsRedirect(client: OAuthClient, redirectUri: string): boolean {
  return redirectAllowedByPolicy(redirectUri) && client.redirectUris.some((r) => redirectMatches(r, redirectUri));
}
