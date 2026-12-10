// Búsqueda en el catálogo de las ~1300 operaciones REST de GitHub (generado desde la OpenAPI oficial).

type Param = [name: string, location: string, required: 0 | 1, type: string, description: string];
type BodyField = [name: string, type: string, required: 0 | 1, description: string];

export interface CatalogOp {
  id: string;
  m: string;
  p: string;
  s: string;
  c: string;
  doc: string;
  params?: Param[];
  body?: BodyField[];
  br?: 0 | 1;
  dep?: 1;
}

interface Catalog {
  source: string;
  version: string;
  generated_at: string;
  ops: CatalogOp[];
}

let cached: Catalog | null = null;
async function load(): Promise<Catalog> {
  if (!cached) cached = (await import("./rest-catalog.json")).default as unknown as Catalog;
  return cached;
}

const SYNONYMS: Record<string, string[]> = {
  repo: ["repository", "repos"],
  repository: ["repo", "repos"],
  pr: ["pull", "pulls"],
  pull: ["pulls", "pr"],
  secret: ["secrets"],
  variable: ["variables"],
  webhook: ["hook", "hooks", "webhooks"],
  hook: ["hooks", "webhook"],
  workflow: ["workflows", "actions"],
  delete: ["remove"],
  remove: ["delete"],
  create: ["add", "new"],
  add: ["create"],
  member: ["members", "membership"],
  collaborator: ["collaborators"],
  release: ["releases"],
  branch: ["branches"],
  protection: ["protected"],
  team: ["teams"],
  org: ["organization", "orgs"],
  organization: ["org", "orgs"],
  package: ["packages"],
  key: ["keys"],
  page: ["pages"],
  label: ["labels"],
  milestone: ["milestones"],
  environment: ["environments"],
  runner: ["runners"],
  ruleset: ["rulesets", "rules"],
  codespace: ["codespaces"],
  gist: ["gists"],
  star: ["starring", "starred"],
  topic: ["topics"],
};

const tokenize = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

export async function searchEndpoints(query: string, opts: { method?: string; limit?: number; includeDeprecated?: boolean } = {}) {
  const catalog = await load();
  const terms = tokenize(query);
  const limit = Math.min(Math.max(opts.limit ?? 15, 1), 50);
  const method = opts.method?.toUpperCase();
  const scored: { op: CatalogOp; score: number }[] = [];
  for (const op of catalog.ops) {
    if (method && op.m !== method) continue;
    if (op.dep && !opts.includeDeprecated) continue;
    const summary = new Set(tokenize(op.s));
    const id = new Set(tokenize(op.id));
    const path = new Set(tokenize(op.p));
    const cat = new Set(tokenize(op.c));
    let score = 0;
    let matched = 0;
    for (const t of terms) {
      const variants = [t, ...(SYNONYMS[t] ?? [])];
      let best = 0;
      for (const v of variants) {
        const w = v === t ? 1 : 0.6;
        if (summary.has(v)) best = Math.max(best, 5 * w);
        if (id.has(v)) best = Math.max(best, 4 * w);
        if (path.has(v)) best = Math.max(best, 3 * w);
        if (cat.has(v)) best = Math.max(best, 2 * w);
        if (best === 0 && v.length > 3 && op.s.toLowerCase().includes(v)) best = 1.5 * w;
      }
      if (best > 0) matched++;
      score += best;
    }
    if (!matched) continue;
    if (matched === terms.length) score *= 1.5;
    if (method && op.m === method) score += 1;
    score -= op.p.split("/").length * 0.05; // a igualdad, rutas más cortas primero
    scored.push({ op, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return {
    catalog_version: catalog.version,
    total_operations: catalog.ops.length,
    results: scored.slice(0, limit).map(({ op }) => ({
      method: op.m,
      path: op.p,
      summary: op.s,
      operation_id: op.id,
      category: op.c,
      ...(op.dep ? { deprecated: true } : {}),
    })),
  };
}

export async function endpointDetails(ref: string) {
  const catalog = await load();
  const trimmed = ref.trim();
  let op = catalog.ops.find((o) => o.id === trimmed);
  if (!op) {
    const m = trimmed.match(/^(GET|POST|PUT|PATCH|DELETE|HEAD)\s+(\S+)$/i);
    if (m) {
      const method = m[1].toUpperCase();
      const path = m[2].replace(/\/+$/, "");
      op = catalog.ops.find((o) => o.m === method && o.p === path);
      if (!op) {
        // Coincidencia por forma: /repos/octo/hello/issues ≈ /repos/{owner}/{repo}/issues
        const segs = path.split("/");
        op = catalog.ops.find((o) => {
          if (o.m !== method) return false;
          const os = o.p.split("/");
          return os.length === segs.length && os.every((s, i) => s.startsWith("{") || s === segs[i]);
        });
      }
    }
  }
  if (!op) return null;
  const params = op.params ?? [];
  const describe = (p: Param) => ({ name: p[0], type: p[3], required: !!p[2], description: p[4] || undefined });
  return {
    method: op.m,
    path: op.p,
    summary: op.s,
    operation_id: op.id,
    category: op.c,
    docs: op.doc,
    deprecated: op.dep ? true : undefined,
    path_params: params.filter((p) => p[1] === "path").map(describe),
    query_params: params.filter((p) => p[1] === "query").map(describe),
    body: op.body?.map((b) => ({ name: b[0], type: b[1], required: !!b[2], description: b[3] || undefined })),
    body_required: op.body ? !!op.br : undefined,
  };
}
