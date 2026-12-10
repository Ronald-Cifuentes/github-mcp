// Interacción con el OAuth de GitHub (OAuth App clásica).
import { config } from "../config";

export interface GithubIdentity {
  login: string;
  id: number;
  scopes: string;
}

export async function exchangeGithubCode(code: string, redirectUri: string): Promise<{ token: string; scopes: string }> {
  const res = await fetch(`${config.githubWebUrl}/login/oauth/access_token`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "github-mcp" },
    body: JSON.stringify({
      client_id: config.githubClientId,
      client_secret: config.githubClientSecret,
      code,
      redirect_uri: redirectUri,
    }),
    signal: AbortSignal.timeout(8000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, string>;
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `GitHub respondió ${res.status} al canjear el código`);
  }
  return { token: data.access_token, scopes: data.scope ?? "" };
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
  return { login: user.login, id: user.id, scopes: res.headers.get("x-oauth-scopes") ?? "" };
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
