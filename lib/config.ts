// Configuración leída de variables de entorno (Vercel → Settings → Environment Variables),
// con respaldo en mcp.config.json para los valores NO secretos (usuarios permitidos, client ID).
import fileConfig from "../mcp.config.json";

const file = fileConfig as { allowedGithubUsers?: string[]; githubClientId?: string };

const list = (value: string | undefined): string[] =>
  (value ?? "")
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

const int = (value: string | undefined, fallback: number): number => {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const trimSlash = (u: string) => u.replace(/\/+$/, "");

// Scopes clásicos de OAuth App: cubren prácticamente todo lo que la API permite a un usuario.
export const DEFAULT_GITHUB_SCOPES = [
  "repo",
  "workflow",
  "delete_repo",
  "admin:org",
  "admin:repo_hook",
  "admin:org_hook",
  "admin:public_key",
  "admin:gpg_key",
  "admin:ssh_signing_key",
  "write:packages",
  "delete:packages",
  "gist",
  "notifications",
  "user",
  "project",
  "write:discussion",
  "codespace",
  "security_events",
  "read:audit_log",
  "admin:enterprise",
  "manage_billing:copilot",
].join(" ");

// Preset "Estándar": todo lo habitual (repos, PRs, issues, Actions, proyectos, gists, notificaciones, alertas)
// sin borrar repos ni administrar organizaciones, webhooks, llaves o paquetes.
export const STANDARD_GITHUB_SCOPES = [
  "repo",
  "workflow",
  "read:org",
  "gist",
  "notifications",
  "user",
  "project",
  "write:discussion",
  "read:packages",
  "security_events",
].join(" ");

export type ScopePreset = "full" | "standard";

function vercelBaseUrl(): string | undefined {
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return host ? `https://${host}` : undefined;
}

export const config = {
  get githubClientId() {
    return process.env.GITHUB_CLIENT_ID?.trim() || file.githubClientId?.trim() || "";
  },
  get githubClientSecret() {
    return process.env.GITHUB_CLIENT_SECRET?.trim() || "";
  },
  /** Logins de GitHub que pueden autorizar el conector (minúsculas). Vacío o "*" = cualquier cuenta. */
  get allowedUsers(): string[] {
    const fromEnv = list(process.env.ALLOWED_GITHUB_USERS);
    const source = fromEnv.length ? fromEnv : (file.allowedGithubUsers ?? []);
    return source.map((s) => s.trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
  },
  /** Acceso abierto: cualquier cuenta de GitHub puede conectarse y actúa solo con sus propios permisos. */
  get openAccess(): boolean {
    const users = this.allowedUsers;
    return users.length === 0 || users.includes("*");
  },
  /** Scopes del preset "Control total" (por defecto). */
  get githubScopes() {
    return process.env.GITHUB_OAUTH_SCOPES?.trim() || DEFAULT_GITHUB_SCOPES;
  },
  /** Scopes del preset "Estándar". */
  get githubScopesStandard() {
    return process.env.GITHUB_OAUTH_SCOPES_STANDARD?.trim() || STANDARD_GITHUB_SCOPES;
  },
  scopesFor(preset: ScopePreset | undefined) {
    const scopes = preset === "standard" ? this.githubScopesStandard : this.githubScopes;
    // offline_access makes GitHub issue an expiring token plus a refresh token even when the OAuth App does not
    // require expiring tokens (apps created since August 2026 issue them by default anyway).
    return this.githubExpiringTokens && !scopes.split(/\s+/).includes("offline_access") ? `${scopes} offline_access` : scopes;
  },
  /** Ask GitHub for expiring tokens (8 h, renewed automatically with a refresh token). */
  get githubExpiringTokens() {
    return /^(1|true|yes)$/i.test(process.env.GITHUB_EXPIRING_TOKENS?.trim() ?? "");
  },
  get tokenSecret() {
    return process.env.TOKEN_SECRET?.trim() || "";
  },
  /** URL pública canónica del despliegue, sin barra final. */
  get baseUrl(): string | undefined {
    const explicit = process.env.PUBLIC_BASE_URL?.trim();
    if (explicit) return trimSlash(explicit);
    return vercelBaseUrl();
  },
  get githubApiUrl() {
    return trimSlash(process.env.GITHUB_API_URL?.trim() || "https://api.github.com");
  },
  get githubUploadsUrl() {
    return trimSlash(process.env.GITHUB_UPLOADS_URL?.trim() || "https://uploads.github.com");
  },
  get githubWebUrl() {
    return trimSlash(process.env.GITHUB_WEB_URL?.trim() || "https://github.com");
  },
  get githubApiVersion() {
    return process.env.GITHUB_API_VERSION?.trim() || "2022-11-28";
  },
  get accessTokenTtl() {
    return int(process.env.ACCESS_TOKEN_TTL_SECONDS, 3600);
  },
  get refreshTokenTtl() {
    return int(process.env.REFRESH_TOKEN_TTL_SECONDS, 90 * 24 * 3600);
  },
  /** Renew an expiring GitHub token at the client's refresh when less than this is left (GitHub tokens last 8 h). */
  get githubRenewMarginSeconds() {
    return int(process.env.GITHUB_RENEW_MARGIN_SECONDS, 2 * 3600);
  },
  /** URIs de redirección adicionales permitidas para clientes OAuth (además de Claude y loopback). */
  get extraRedirectUris(): string[] {
    return list(process.env.ALLOWED_REDIRECT_URIS);
  },
  /** Hosts permitidos para Client ID Metadata Documents (CIMD). */
  get cimdHosts(): string[] {
    const custom = list(process.env.CIMD_ALLOWED_HOSTS);
    return custom.length ? custom : ["claude.ai", "claude.com"];
  },
  /** Modo token estático (opcional): claves que el cliente envía como Bearer. */
  get staticApiKeys(): string[] {
    return list(process.env.MCP_API_KEYS);
  },
  /** Token de GitHub usado en modo token estático. */
  get staticGithubToken() {
    return process.env.GITHUB_TOKEN?.trim() || "";
  },
  get maxOutputChars() {
    return int(process.env.MAX_OUTPUT_CHARS, 60000);
  },
  get oauthConfigured() {
    return Boolean(this.githubClientId && this.githubClientSecret);
  },
  get staticModeConfigured() {
    return Boolean(this.staticApiKeys.length && this.staticGithubToken);
  },
};

export const MCP_PATH = "/mcp";
export const SERVER_NAME = "github-total-control";
export const SERVER_VERSION = "1.1.0";

/** Origen público: PUBLIC_BASE_URL, dominio de producción de Vercel o el de la petición. */
/** Official claude.ai link that opens «Add custom connector» with the name and URL prefilled. */
export function claudeInstallLink(base: string) {
  return (
    "https://claude.ai/customize/connectors?modal=add-custom-connector" +
    `&connectorName=${encodeURIComponent("GitHub Total Control")}&connectorUrl=${encodeURIComponent(`${base}${MCP_PATH}`)}`
  );
}

export function baseUrlFor(req?: Request): string {
  const configured = config.baseUrl;
  if (configured) return configured;
  if (req) {
    const h = req.headers;
    const host = h.get("x-forwarded-host")?.split(",")[0]?.trim() || h.get("host");
    const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() || new URL(req.url).protocol.replace(":", "");
    if (host) return `${proto}://${host}`;
    return new URL(req.url).origin;
  }
  return "http://localhost:3000";
}
