// Interacción con el OAuth de GitHub (OAuth App clásica).
import { config } from "../config";

export interface GithubIdentity {
  login: string;
  id: number;
  scopes: string;
  /** Epoch seconds when this token expires (GitHub sends it for expiring tokens), if known. */
  expiresAt?: number;
}

/**
 * Tokens from GitHub's token endpoint. OAuth apps created since August 2026 issue expiring tokens by default:
 * an access token valid for 8 hours plus a single-use refresh token valid for 6 months.
 * https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps
 */
export interface GithubTokens {
  token: string;
  scopes: string;
  refreshToken?: string;
  /** Epoch seconds. */
  expiresAt?: number;
  /** Epoch seconds. */
  refreshExpiresAt?: number;
}

/** "invalid": GitHub rejected the refresh token (used, expired or revoked). "transient": try again later. */
export class GithubRefreshError extends Error {
  constructor(
    message: string,
    readonly kind: "invalid" | "transient",
  ) {
    super(message);
  }
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

function tokensFrom(data: Record<string, unknown>): GithubTokens {
  const now = nowSeconds();
  const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : undefined);
  const expiresIn = num(data.expires_in);
  const refreshExpiresIn = num(data.refresh_token_expires_in);
  return {
    token: String(data.access_token),
    scopes: typeof data.scope === "string" ? data.scope : "",
    refreshToken: typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : undefined,
    expiresAt: expiresIn ? now + expiresIn : undefined,
    refreshExpiresAt: refreshExpiresIn ? now + refreshExpiresIn : undefined,
  };
}

async function postTokenEndpoint(body: Record<string, string>) {
  const res = await fetch(`${config.githubWebUrl}/login/oauth/access_token`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "github-mcp" },
    body: JSON.stringify({ client_id: config.githubClientId, client_secret: config.githubClientSecret, ...body }),
    signal: AbortSignal.timeout(8000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { res, data };
}

export async function exchangeGithubCode(code: string, redirectUri: string): Promise<GithubTokens> {
  const { res, data } = await postTokenEndpoint({ code, redirect_uri: redirectUri });
  if (!res.ok || typeof data.access_token !== "string" || !data.access_token) {
    throw new Error(String(data.error_description || data.error || `GitHub respondió ${res.status} al canjear el código`));
  }
  return tokensFrom(data);
}

/**
 * Exchanges a GitHub refresh token for a new access token and refresh token. GitHub invalidates the refresh
 * token used and the previous access token as soon as this succeeds.
 */
export async function refreshGithubToken(refreshToken: string): Promise<GithubTokens> {
  let result: { res: Response; data: Record<string, unknown> };
  try {
    result = await postTokenEndpoint({ grant_type: "refresh_token", refresh_token: refreshToken });
  } catch (e) {
    throw new GithubRefreshError(e instanceof Error ? e.message : String(e), "transient");
  }
  const { res, data } = result;
  if (typeof data.access_token === "string" && data.access_token) return tokensFrom(data);
  const error = String(data.error ?? "");
  // bad_refresh_token: used, expired or revoked. Credential errors also cannot heal by retrying.
  if (error === "bad_refresh_token" || error === "incorrect_client_credentials" || error === "unauthorized_client") {
    throw new GithubRefreshError(String(data.error_description || error), "invalid");
  }
  if (res.status >= 400 && res.status < 500 && res.status !== 429) {
    throw new GithubRefreshError(String(data.error_description || error || `HTTP ${res.status}`), "invalid");
  }
  throw new GithubRefreshError(String(data.error_description || error || `HTTP ${res.status}`), "transient");
}

/** Parses GitHub's `github-authentication-token-expiration` header, e.g. "2026-12-10 13:19:39 UTC". */
export function parseTokenExpiration(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const iso = value.trim().replace(/ UTC$/, "Z").replace(" ", "T");
  const ms = Date.parse(iso);
  if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  const fallback = Date.parse(value);
  return Number.isFinite(fallback) ? Math.floor(fallback / 1000) : undefined;
}

export async function fetchGithubIdentity(token: string): Promise<GithubIdentity | null> {
  const res = await fetch(`${config.githubApiUrl}/user`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": config.githubApiVersion,
      "User-Agent": "github-mcp",
    },
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`GitHub respondió ${res.status} al consultar el usuario`);
  const user = (await res.json()) as { login: string; id: number };
  return {
    login: user.login,
    id: user.id,
    scopes: res.headers.get("x-oauth-scopes") ?? "",
    expiresAt: parseTokenExpiration(res.headers.get("github-authentication-token-expiration")),
  };
}

export function isAllowedLogin(login: string | undefined | null): boolean {
  if (!login) return false;
  if (config.openAccess) return true;
  return config.allowedUsers.includes(login.toLowerCase());
}

/** Revoca el token de GitHub (lo invalida en GitHub para siempre). */
export async function revokeGithubToken(token: string): Promise<boolean> {
  if (!config.oauthConfigured) return false;
  const basic = Buffer.from(`${config.githubClientId}:${config.githubClientSecret}`).toString("base64");
  const res = await fetch(`${config.githubApiUrl}/applications/${config.githubClientId}/token`, {
    method: "DELETE",
    headers: {
      Authorization: `Basic ${basic}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "github-mcp",
    },
    body: JSON.stringify({ access_token: token }),
    signal: AbortSignal.timeout(8000),
  });
  return res.status === 204;
}
