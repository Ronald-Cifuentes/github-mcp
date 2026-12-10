// Recorte de respuestas para no gastar contexto: quita URLs de API, node_id, etc.

const KEEP_URL_KEYS = new Set(["html_url", "download_url", "browser_download_url", "clone_url", "ssh_url", "homepage", "blog", "target_url", "details_url", "url_to_open"]);

function isUser(v: Record<string, unknown>) {
  return typeof v.login === "string" && "type" in v && ("site_admin" in v || "avatar_url" in v || "gravatar_id" in v);
}

/** Compacta recursivamente objetos de la API (usuarios → login, sin *_url de API ni node_id). */
export function compact(value: unknown, depth = 0): unknown {
  if (depth > 12 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => compact(v, depth + 1));
  const obj = value as Record<string, unknown>;
  if (depth > 0 && isUser(obj)) return obj.login;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "node_id" || k === "gravatar_id" || k === "avatar_url") continue;
    if ((k === "url" || k.endsWith("_url")) && !KEEP_URL_KEYS.has(k)) continue;
    if (k === "_links" || k === "permissions_url") continue;
    out[k] = compact(v, depth + 1);
  }
  return out;
}

/** Selecciona campos (soporta rutas con punto) de un objeto o lista de objetos. */
export function pickFields(value: unknown, fields: string[]): unknown {
  if (!fields.length) return value;
  if (Array.isArray(value)) return value.map((v) => pickFields(v, fields));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const parts = field.split(".");
    let cur: unknown = value;
    for (const p of parts) cur = cur && typeof cur === "object" ? (cur as Record<string, unknown>)[p] : undefined;
    if (cur !== undefined) out[field] = cur;
  }
  return out;
}

export function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…[recortado: ${text.length - max} caracteres más. Usa filtros, paginación o max_chars para ver el resto]`;
}

export const firstLine = (s: unknown) => (typeof s === "string" ? s.split("\n")[0] : s);
export const clip = (s: unknown, n = 400) =>
  typeof s === "string" && s.length > n ? `${s.slice(0, n)}…` : s;

// Resúmenes de objetos frecuentes.
type O = Record<string, any>;

export const repoSummary = (r: O) => ({
  full_name: r.full_name,
  private: r.private,
  visibility: r.visibility,
  description: r.description,
  default_branch: r.default_branch,
  fork: r.fork,
  archived: r.archived,
  language: r.language,
  stars: r.stargazers_count,
  forks: r.forks_count,
  open_issues: r.open_issues_count,
  topics: r.topics?.length ? r.topics : undefined,
  pushed_at: r.pushed_at,
  html_url: r.html_url,
});

export const issueSummary = (i: O, bodyChars = 300) => ({
  number: i.number,
  title: i.title,
  state: i.state,
  state_reason: i.state_reason ?? undefined,
  user: i.user?.login,
  labels: i.labels?.map((l: O | string) => (typeof l === "string" ? l : l.name)),
  assignees: i.assignees?.map((a: O) => a.login),
  milestone: i.milestone?.title,
  comments: i.comments,
  is_pull_request: i.pull_request ? true : undefined,
  created_at: i.created_at,
  updated_at: i.updated_at,
  closed_at: i.closed_at ?? undefined,
  body: bodyChars > 0 ? clip(i.body, bodyChars) : undefined,
  html_url: i.html_url,
});

export const pullSummary = (p: O, bodyChars = 300) => ({
  number: p.number,
  title: p.title,
  state: p.state,
  draft: p.draft,
  merged: p.merged ?? (p.merged_at ? true : undefined),
  user: p.user?.login,
  head: p.head ? `${p.head.label} (${p.head.sha?.slice(0, 7)})` : undefined,
  base: p.base?.ref,
  labels: p.labels?.map((l: O) => l.name),
  requested_reviewers: p.requested_reviewers?.map((u: O) => u.login),
  created_at: p.created_at,
  updated_at: p.updated_at,
  merged_at: p.merged_at ?? undefined,
  body: bodyChars > 0 ? clip(p.body, bodyChars) : undefined,
  html_url: p.html_url,
});

export const commitSummary = (c: O) => ({
  sha: c.sha,
  message: firstLine(c.commit?.message),
  author: c.author?.login ?? c.commit?.author?.name,
  date: c.commit?.author?.date,
  html_url: c.html_url,
});

export const userSummary = (u: O) => ({
  login: u.login,
  type: u.type,
  name: u.name ?? undefined,
  html_url: u.html_url,
});
