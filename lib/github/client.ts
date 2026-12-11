// Minimal fetch-based GitHub API client (REST + GraphQL).
import { config } from "../config";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
export type ResponseFormat = "auto" | "json" | "text" | "base64";

export interface RequestOptions {
  pathParams?: Record<string, string | number>;
  query?: Record<string, unknown>;
  body?: unknown;
  /** Pre-built binary body (release asset uploads). */
  rawBody?: Uint8Array;
  headers?: Record<string, string>;
  format?: ResponseFormat;
  /** Use uploads.github.com instead of api.github.com. */
  uploads?: boolean;
  /** Do not follow redirects: return {location} instead (e.g. short-lived download URLs). */
  noFollow?: boolean;
}

export interface GithubResponse<T = unknown> {
  status: number;
  headers: Headers;
  data: T;
  url: string;
}

export class GithubApiError extends Error {
  constructor(
    public status: number,
    public method: string,
    public url: string,
    public body: unknown,
    public headers: Headers,
  ) {
    const b = body as { message?: string; errors?: unknown } | string | undefined;
    const msg = typeof b === "string" ? b.slice(0, 500) : b?.message ?? "";
    super(`GitHub ${status} on ${method} ${url.replace(/^https:\/\/[^/]+/, "")}: ${msg}`);
  }

  details() {
    const h = this.headers;
    const rate = h.get("x-ratelimit-remaining");
    return {
      status: this.status,
      request: `${this.method} ${this.url}`,
      error: this.body,
      ...(rate !== null
        ? { rate_limit: { remaining: rate, limit: h.get("x-ratelimit-limit"), reset: h.get("x-ratelimit-reset") } }
        : {}),
      ...(h.get("x-accepted-oauth-scopes") ? { accepted_scopes: h.get("x-accepted-oauth-scopes") } : {}),
      ...(h.get("x-oauth-scopes") !== null ? { token_scopes: h.get("x-oauth-scopes") } : {}),
      ...(h.get("retry-after") ? { retry_after: h.get("retry-after") } : {}),
    };
  }
}

// Path params may contain "/" (file paths, refs) but never "." or ".." segments: those would let a crafted
// argument escape the intended endpoint (e.g. contents/../../user/keys) once the URL is normalized.
const encodeParam = (v: string | number) => {
  const segments = String(v).split("/");
  if (segments.some((seg) => seg === "." || seg === "..")) {
    throw new Error(`Invalid path parameter: "." and ".." segments are not allowed (${String(v)})`);
  }
  return segments.map((seg) => encodeURIComponent(seg)).join("/");
};

export function expandPath(path: string, params: Record<string, string | number> = {}): string {
  const used = new Set<string>();
  const out = path.replace(/\{([^}]+)\}/g, (_, name: string) => {
    if (!(name in params)) throw new Error(`Missing path parameter {${name}} (pass it in path_params)`);
    used.add(name);
    return encodeParam(params[name]);
  });
  return out;
}

function appendQuery(url: URL, query: Record<string, unknown> = {}) {
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) url.searchParams.set(k, v.join(","));
    else url.searchParams.set(k, String(v));
  }
}

function isTextual(contentType: string) {
  return /json|text|xml|diff|patch|javascript|yaml|csv/i.test(contentType);
}

export class GitHub {
  constructor(private token: string) {}

  private allowedOrigins() {
    return [new URL(config.githubApiUrl).origin, new URL(config.githubUploadsUrl).origin];
  }

  buildUrl(pathOrUrl: string, opts: RequestOptions = {}): URL {
    let url: URL;
    if (/^https?:\/\//i.test(pathOrUrl)) {
      url = new URL(pathOrUrl);
      if (!this.allowedOrigins().includes(url.origin)) {
        throw new Error(`For security only URLs on ${this.allowedOrigins().join(" or ")} are allowed`);
      }
    } else {
      const base = opts.uploads ? config.githubUploadsUrl : config.githubApiUrl;
      const path = expandPath(pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`, opts.pathParams);
      url = new URL(base + path);
    }
    appendQuery(url, opts.query);
    return url;
  }

  async request<T = unknown>(method: HttpMethod, pathOrUrl: string, opts: RequestOptions = {}): Promise<GithubResponse<T>> {
    let url = this.buildUrl(pathOrUrl, opts);
    // Callers (and so tool arguments) may add headers but never their own Authorization: requests always carry
    // this connection's token, and only to GitHub (see the redirect loop).
    const extra = Object.fromEntries(Object.entries(opts.headers ?? {}).filter(([k]) => k.toLowerCase() !== "authorization"));
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": config.githubApiVersion,
      "User-Agent": "github-mcp",
      ...extra,
      Authorization: `Bearer ${this.token}`,
    };
    let body: BodyInit | undefined;
    if (opts.rawBody) {
      body = opts.rawBody as unknown as BodyInit;
      headers["Content-Type"] ??= "application/octet-stream";
    } else if (opts.body !== undefined && method !== "GET" && method !== "HEAD") {
      body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
      headers["Content-Type"] ??= "application/json";
    }

    let res: Response | undefined;
    let currentMethod: string = method;
    for (let hop = 0; hop < 5; hop++) {
      const sameOrigin = this.allowedOrigins().includes(url.origin);
      // Never send the token outside GitHub, whatever the header's casing (callers may pass their own headers).
      const h = Object.fromEntries(Object.entries(headers).filter(([k]) => sameOrigin || k.toLowerCase() !== "authorization"));
      res = await fetch(url, { method: currentMethod, headers: h, body, redirect: "manual", signal: AbortSignal.timeout(55000) });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        if (opts.noFollow) {
          return { status: res.status, headers: res.headers, data: { location: res.headers.get("location") } as T, url: url.toString() };
        }
        const next = new URL(res.headers.get("location")!, url);
        if (!this.allowedOrigins().includes(next.origin)) {
          // Leaving GitHub: only plain downloads (GET/HEAD) follow, never a request body, and only over HTTPS.
          if (currentMethod !== "GET" && currentMethod !== "HEAD") {
            throw new Error(`GitHub redirected a ${currentMethod} request to ${next.origin}; not followed, so its body never leaves GitHub`);
          }
          if (next.protocol !== "https:" && new URL(config.githubApiUrl).protocol === "https:") {
            throw new Error(`GitHub redirected to a non-HTTPS URL (${next.origin}); not followed`);
          }
        }
        url = next;
        if (res.status === 303) {
          currentMethod = "GET";
          body = undefined;
        }
        continue;
      }
      break;
    }
    if (!res) throw new Error("No response from GitHub");

    const contentType = res.headers.get("content-type") ?? "";
    const format = opts.format ?? "auto";
    let data: unknown;
    if (res.status === 204 || method === "HEAD") {
      data = null;
    } else if (format === "base64" || (format === "auto" && contentType && !isTextual(contentType))) {
      const buf = Buffer.from(await res.arrayBuffer());
      data = format === "base64" || !res.ok ? buf.toString("base64") : { content_type: contentType, size: buf.length, base64: buf.toString("base64") };
    } else {
      const text = await res.text();
      if (format === "text") data = text;
      else {
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = text;
        }
      }
    }
    if (!res.ok) throw new GithubApiError(res.status, method, url.toString(), data, res.headers);
    return { status: res.status, headers: res.headers, data: data as T, url: url.toString() };
  }

  get<T = unknown>(path: string, opts?: RequestOptions) {
    return this.request<T>("GET", path, opts).then((r) => r.data);
  }
  post<T = unknown>(path: string, opts?: RequestOptions) {
    return this.request<T>("POST", path, opts).then((r) => r.data);
  }
  put<T = unknown>(path: string, opts?: RequestOptions) {
    return this.request<T>("PUT", path, opts).then((r) => r.data);
  }
  patch<T = unknown>(path: string, opts?: RequestOptions) {
    return this.request<T>("PATCH", path, opts).then((r) => r.data);
  }
  delete<T = unknown>(path: string, opts?: RequestOptions) {
    return this.request<T>("DELETE", path, opts).then((r) => r.data);
  }

  /** Follows Link-header pagination up to maxItems. Handles {total_count, items}-style payloads. */
  async paginate(path: string, opts: RequestOptions = {}, maxItems = 300): Promise<{ items: unknown[]; extra: Record<string, unknown>; truncated: boolean }> {
    const query = { per_page: 100, ...(opts.query ?? {}) };
    let next: string | null = this.buildUrl(path, { ...opts, query }).toString();
    const items: unknown[] = [];
    let extra: Record<string, unknown> = {};
    let truncated = false;
    let pages = 0;
    while (next && pages < 50) {
      const res: GithubResponse = await this.request("GET", next, { headers: opts.headers });
      pages++;
      const data = res.data;
      let pageItems: unknown[] = [];
      if (Array.isArray(data)) pageItems = data;
      else if (data && typeof data === "object") {
        const entries = Object.entries(data as Record<string, unknown>);
        const arrayEntry = entries.find(([, v]) => Array.isArray(v));
        if (arrayEntry) {
          pageItems = arrayEntry[1] as unknown[];
          if (pages === 1) extra = Object.fromEntries(entries.filter(([k]) => k !== arrayEntry[0]));
        } else {
          return { items: [data], extra: {}, truncated: false };
        }
      }
      for (const item of pageItems) {
        if (items.length >= maxItems) {
          truncated = true;
          break;
        }
        items.push(item);
      }
      if (truncated) break;
      const link = res.headers.get("link") ?? "";
      const match = link.match(/<([^>]+)>;\s*rel="next"/);
      next = match ? match[1] : null;
    }
    if (next && !truncated) truncated = true;
    return { items, extra, truncated };
  }

  async graphql<T = unknown>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const endpoint = config.githubApiUrl.endsWith("/api/v3")
      ? config.githubApiUrl.replace(/\/v3$/, "/graphql")
      : `${config.githubApiUrl}/graphql`;
    const res = await this.request<{ data?: T; errors?: unknown[] }>("POST", endpoint, { body: { query, variables } });
    if (res.data.errors?.length && !res.data.data) {
      throw new GithubApiError(200, "POST", endpoint, { message: "GraphQL error", errors: res.data.errors }, res.headers);
    }
    if (res.data.errors?.length) return { ...(res.data.data as object), _errors: res.data.errors } as T;
    return res.data.data as T;
  }
}
