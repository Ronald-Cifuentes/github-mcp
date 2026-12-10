// GitHub accounts linked to one connection, and renewal of GitHub tokens that expire.
import { config } from "../config";
import { sha256Base64Url } from "../crypto";
import { fetchGithubIdentity, GithubRefreshError, isAllowedLogin, refreshGithubToken, type GithubTokens } from "./github";

/** One GitHub account inside a grant. Short keys keep the sealed tokens small. */
export interface Account extends Record<string, unknown> {
  /** GitHub access token. */
  t: string;
  /** Login (refreshed from GitHub on renewal). */
  l: string;
  /** GitHub user id (stable across renames). */
  i: number;
  /** GitHub refresh token, when GitHub issued an expiring token. */
  r?: string;
  /** Access token expiry, epoch seconds. */
  e?: number;
  /** Refresh token expiry, epoch seconds. */
  re?: number;
}

/** Accounts per connection. Each one adds a few hundred bytes to every token Claude sends. */
export const MAX_ACCOUNTS = 8;
/** Renew a GitHub token when less than this is left (GitHub tokens last 8 h; ours at most 1 h). */
const RENEW_MARGIN = 2 * 3600;
/** Our access tokens end this long before the GitHub token they carry. */
const EXPIRY_SKEW = 300;

export const nowSeconds = () => Math.floor(Date.now() / 1000);

export function accountFrom(tokens: GithubTokens, login: string, id: number, expiresAt?: number): Account {
  const account: Account = { t: tokens.token, l: login, i: id };
  if (tokens.refreshToken) account.r = tokens.refreshToken;
  const e = tokens.expiresAt ?? expiresAt;
  if (e) account.e = e;
  if (tokens.refreshExpiresAt) account.re = tokens.refreshExpiresAt;
  return account;
}

/** Accounts of a grant: the `a` list, or the single account of grants issued before multi-account support. */
export function accountsOf(grant: { a?: unknown; gt?: unknown; gl?: unknown; gi?: unknown }): Account[] {
  if (Array.isArray(grant.a)) {
    return (grant.a as Account[])
      .filter((a) => a && typeof a.t === "string" && a.t && typeof a.l === "string" && a.l)
      .slice(0, MAX_ACCOUNTS);
  }
  if (typeof grant.gt === "string" && grant.gt && typeof grant.gl === "string" && grant.gl) {
    return [{ t: grant.gt, l: grant.gl, i: typeof grant.gi === "number" ? grant.gi : 0 }];
  }
  return [];
}

/** Lifetime for a new access token: never past the earliest GitHub token expiry (minus a margin). */
export function accessTtlFor(accounts: Account[], now = nowSeconds()): number {
  let ttl = config.accessTokenTtl;
  for (const a of accounts) if (typeof a.e === "number") ttl = Math.min(ttl, a.e - now - EXPIRY_SKEW);
  return Math.max(60, ttl);
}

/** True when any account's GitHub token has expired, so the access token carrying it must be refreshed. */
export function anyExpired(accounts: Account[], now = nowSeconds()): boolean {
  return accounts.some((a) => typeof a.e === "number" && a.e <= now);
}

// GitHub refresh tokens are single-use. If Claude sends two refresh requests at once (or retries one whose
// response it lost), only the first can succeed at GitHub; the others reuse its result for a short while.
const inflight = new Map<string, { at: number; promise: Promise<GithubTokens> }>();
const INFLIGHT_TTL_MS = 120_000;

async function refreshOnce(refreshToken: string): Promise<GithubTokens> {
  const now = Date.now();
  for (const [k, v] of inflight) if (now - v.at > INFLIGHT_TTL_MS) inflight.delete(k);
  const key = await sha256Base64Url(refreshToken);
  const existing = inflight.get(key);
  if (existing) return existing.promise;
  const promise = refreshGithubToken(refreshToken);
  inflight.set(key, { at: now, promise });
  promise.catch((e) => {
    // A transient failure may succeed on the next attempt; an invalid token stays invalid.
    if (!(e instanceof GithubRefreshError && e.kind === "invalid")) inflight.delete(key);
  });
  return promise;
}

export type RenewOutcome =
  | { kind: "ok"; account: Account; renewed: boolean }
  | { kind: "dropped"; login: string; reason: string }
  | { kind: "unavailable"; login: string; reason: string; account: Account };

/**
 * Checks one account before new tokens are issued: renews its GitHub token when it is close to expiring,
 * otherwise confirms GitHub still accepts it. Drops accounts GitHub no longer accepts.
 */
export async function renewAccount(a: Account, now = nowSeconds()): Promise<RenewOutcome> {
  if (!isAllowedLogin(a.l)) return { kind: "dropped", login: a.l, reason: "not in ALLOWED_GITHUB_USERS" };
  if (a.r && (typeof a.e !== "number" || a.e - now < RENEW_MARGIN)) {
    if (typeof a.re === "number" && a.re <= now) return { kind: "dropped", login: a.l, reason: "GitHub refresh token expired" };
    try {
      const fresh = await refreshOnce(a.r);
      return { kind: "ok", account: accountFrom(fresh, a.l, a.i), renewed: true };
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (e instanceof GithubRefreshError && e.kind === "invalid") return { kind: "dropped", login: a.l, reason: `refresh rejected: ${reason}` };
      if (typeof a.e === "number" && a.e > now + 60) return { kind: "ok", account: a, renewed: false };
      return { kind: "unavailable", login: a.l, reason, account: a };
    }
  }
  if (typeof a.e === "number" && a.e <= now) return { kind: "dropped", login: a.l, reason: "GitHub token expired and no refresh token" };
  try {
    const identity = await fetchGithubIdentity(a.t);
    if (identity === null) return { kind: "dropped", login: a.l, reason: "GitHub rejected the token (revoked or expired)" };
    if (!isAllowedLogin(identity.login)) return { kind: "dropped", login: identity.login, reason: "not in ALLOWED_GITHUB_USERS" };
    const account: Account = { ...a, l: identity.login, i: identity.id || a.i };
    if (identity.expiresAt && typeof a.e !== "number") account.e = identity.expiresAt;
    return { kind: "ok", account, renewed: false };
  } catch {
    // GitHub unreachable: keep the account; the next refresh checks again.
    return { kind: "ok", account: a, renewed: false };
  }
}
