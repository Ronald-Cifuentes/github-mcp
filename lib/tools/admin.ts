// Administration: webhooks, deploy keys, encrypted secrets, Actions variables and GitHub Pages.
// Each area is split into a read-only tool (auto-approvable in Claude) and a write tool.
import { z } from "zod";
import { compact } from "../github/shape";
import { sealSecret } from "../github/sodium";
import { owner, repo, tool, ToolInputError } from "./define";

type O = Record<string, any>;
const rp = (a: { owner: string; repo: string }) => ({ owner: a.owner, repo: a.repo });

// ---------- helpers ----------

function hookBase(a: { scope?: string; owner: string; repo?: string }) {
  const org = (a.scope ?? "repo") === "org";
  if (!org && !a.repo) throw new ToolInputError("repo is required for repository webhooks");
  return {
    org,
    base: org ? "/orgs/{owner}/hooks" : "/repos/{owner}/{repo}/hooks",
    pp: { owner: a.owner, ...(org ? {} : { repo: a.repo! }) } as Record<string, string | number>,
  };
}

function secretsBase(a: { app?: string; scope?: string; owner?: string; repo?: string; environment?: string }): {
  path: string;
  params: Record<string, string>;
  scope: string;
} {
  const app = a.app ?? "actions";
  const scope = a.scope ?? "repo";
  const need = (v: string | undefined, name: string) => {
    if (!v) throw new ToolInputError(`${name} is required for scope '${scope}'`);
    return v;
  };
  if (scope === "user") {
    if (app !== "codespaces") throw new ToolInputError("scope 'user' is only valid for app 'codespaces'");
    return { path: "/user/codespaces/secrets", params: {}, scope };
  }
  if (scope === "org") return { path: `/orgs/{org}/${app}/secrets`, params: { org: need(a.owner, "owner") }, scope };
  if (scope === "environment") {
    if (app !== "actions") throw new ToolInputError("scope 'environment' is only valid for app 'actions'");
    return {
      path: "/repos/{owner}/{repo}/environments/{environment}/secrets",
      params: { owner: need(a.owner, "owner"), repo: need(a.repo, "repo"), environment: need(a.environment, "environment") },
      scope,
    };
  }
  return { path: `/repos/{owner}/{repo}/${app}/secrets`, params: { owner: need(a.owner, "owner"), repo: need(a.repo, "repo") }, scope };
}

function variablesBase(a: { scope?: string; owner: string; repo?: string; environment?: string }) {
  const scope = a.scope ?? "repo";
  const need = (v: string | undefined, n: string) => {
    if (!v) throw new ToolInputError(`${n} is required`);
    return v;
  };
  if (scope === "org") return { path: "/orgs/{org}/actions/variables", params: { org: a.owner } as Record<string, string>, scope };
  if (scope === "environment")
    return {
      path: "/repos/{owner}/{repo}/environments/{environment}/variables",
      params: { owner: a.owner, repo: need(a.repo, "repo"), environment: need(a.environment, "environment") } as Record<string, string>,
      scope,
    };
  return { path: "/repos/{owner}/{repo}/actions/variables", params: { owner: a.owner, repo: need(a.repo, "repo") } as Record<string, string>, scope };
}

const secretScopeFields = {
  app: z.enum(["actions", "dependabot", "codespaces"]).optional().describe("Default actions"),
  scope: z.enum(["repo", "org", "environment", "user"]).optional().describe("Default repo; environment = actions only; user = codespaces only"),
  owner: z.string().optional().describe("Repository owner, or the organization for scope org"),
  repo: z.string().optional(),
  environment: z.string().optional(),
};

const variableScopeFields = {
  scope: z.enum(["repo", "org", "environment"]).optional().describe("Default repo"),
  owner: z.string().describe("Repository owner, or the organization for scope org"),
  repo: z.string().optional(),
  environment: z.string().optional(),
};

const hookScopeFields = {
  scope: z.enum(["repo", "org"]).optional().describe("Default repo"),
  owner,
  repo: z.string().optional().describe("Required for scope repo"),
};

// ---------- tools ----------

export const adminTools = [
  tool({
    name: "webhooks_read",
    title: "Ver webhooks",
    kind: "read",
    description: "List or get repository/organization webhooks, or list recent deliveries of one (action: list | get | list_deliveries).",
    input: z.object({
      action: z.enum(["list", "get", "list_deliveries"]),
      ...hookScopeFields,
      hook_id: z.number().int().optional(),
    }),
    run: async (a, gh) => {
      const { base, pp } = hookBase(a);
      if (a.action === "list") {
        return (await gh.get<O[]>(base, { pathParams: pp })).map((h) => ({
          id: h.id,
          active: h.active,
          events: h.events,
          url: h.config?.url,
          content_type: h.config?.content_type,
          updated_at: h.updated_at,
        }));
      }
      if (!a.hook_id) throw new ToolInputError("hook_id is required");
      const pathParams = { ...pp, hook_id: a.hook_id };
      if (a.action === "get") return compact(await gh.get(`${base}/{hook_id}`, { pathParams }));
      return (await gh.get<O[]>(`${base}/{hook_id}/deliveries`, { pathParams, query: { per_page: 50 } })).map((d) => ({
        id: d.id,
        event: d.event,
        action: d.action,
        status: d.status,
        status_code: d.status_code,
        delivered_at: d.delivered_at,
        redelivery: d.redelivery,
      }));
    },
  }),

  tool({
    name: "webhooks_write",
    title: "Crear/editar/borrar webhooks",
    kind: "destructive",
    description: "Create, update, delete, ping, test (repo push test) or redeliver repository/organization webhooks.",
    input: z.object({
      action: z.enum(["create", "update", "delete", "ping", "test", "redeliver"]),
      ...hookScopeFields,
      hook_id: z.number().int().optional(),
      delivery_id: z.number().int().optional(),
      url: z.string().optional(),
      content_type: z.enum(["json", "form"]).optional(),
      secret: z.string().optional(),
      insecure_ssl: z.enum(["0", "1"]).optional(),
      events: z.array(z.string()).optional().describe("Default ['push']"),
      active: z.boolean().optional(),
    }),
    run: async (a, gh) => {
      const { org, base, pp } = hookBase(a);
      const cfg = {
        ...(a.url ? { url: a.url } : {}),
        ...(a.content_type ? { content_type: a.content_type } : {}),
        ...(a.secret ? { secret: a.secret } : {}),
        ...(a.insecure_ssl ? { insecure_ssl: a.insecure_ssl } : {}),
      };
      if (a.action === "create") {
        if (!a.url) throw new ToolInputError("url is required");
        return compact(
          await gh.post(base, {
            pathParams: pp,
            body: { name: "web", active: a.active ?? true, events: a.events ?? ["push"], config: { content_type: "json", ...cfg } },
          }),
        );
      }
      if (!a.hook_id) throw new ToolInputError("hook_id is required");
      const pathParams = { ...pp, hook_id: a.hook_id };
      switch (a.action) {
        case "update":
          return compact(
            await gh.patch(`${base}/{hook_id}`, {
              pathParams,
              body: { active: a.active, events: a.events, ...(Object.keys(cfg).length ? { config: cfg } : {}) },
            }),
          );
        case "delete":
          await gh.delete(`${base}/{hook_id}`, { pathParams });
          return { deleted_hook: a.hook_id };
        case "ping":
          await gh.post(`${base}/{hook_id}/pings`, { pathParams });
          return { pinged: a.hook_id };
        case "test":
          if (org) throw new ToolInputError("test is only available for repository webhooks");
          await gh.post(`${base}/{hook_id}/tests`, { pathParams });
          return { tested: a.hook_id };
        case "redeliver":
          if (!a.delivery_id) throw new ToolInputError("delivery_id is required");
          await gh.post(`${base}/{hook_id}/deliveries/{delivery_id}/attempts`, { pathParams: { ...pathParams, delivery_id: a.delivery_id } });
          return { redelivered: a.delivery_id };
      }
    },
  }),

  tool({
    name: "deploy_keys_read",
    title: "Ver deploy keys",
    kind: "read",
    description: "List or get deploy keys (SSH keys with access to one repository).",
    input: z.object({ action: z.enum(["list", "get"]), owner, repo, key_id: z.number().int().optional() }),
    run: async (a, gh) => {
      if (a.action === "list") {
        return (await gh.get<O[]>("/repos/{owner}/{repo}/keys", { pathParams: rp(a) })).map((k) => ({
          id: k.id,
          title: k.title,
          read_only: k.read_only,
          created_at: k.created_at,
        }));
      }
      if (!a.key_id) throw new ToolInputError("key_id is required");
      return compact(await gh.get("/repos/{owner}/{repo}/keys/{key_id}", { pathParams: { ...rp(a), key_id: a.key_id } }));
    },
  }),

  tool({
    name: "deploy_keys_write",
    title: "Agregar/borrar deploy keys",
    kind: "destructive",
    description: "Add or delete a deploy key.",
    input: z.object({
      action: z.enum(["create", "delete"]),
      owner,
      repo,
      key_id: z.number().int().optional(),
      title: z.string().optional(),
      key: z.string().optional().describe("Public SSH key"),
      read_only: z.boolean().optional().describe("Default true"),
    }),
    run: async (a, gh) => {
      if (a.action === "create") {
        if (!a.key) throw new ToolInputError("key is required");
        const k = await gh.post<O>("/repos/{owner}/{repo}/keys", {
          pathParams: rp(a),
          body: { title: a.title, key: a.key, read_only: a.read_only ?? true },
        });
        return { id: k.id, title: k.title, read_only: k.read_only };
      }
      if (!a.key_id) throw new ToolInputError("key_id is required");
      await gh.delete("/repos/{owner}/{repo}/keys/{key_id}", { pathParams: { ...rp(a), key_id: a.key_id } });
      return { deleted_key: a.key_id };
    },
  }),

  tool({
    name: "secrets_read",
    title: "Ver secrets",
    kind: "read",
    description:
      "List secrets or get one's metadata (values can never be read). app: actions | dependabot | codespaces; scope: repo | org | environment | user.",
    input: z.object({ action: z.enum(["list", "get"]), ...secretScopeFields, name: z.string().optional() }),
    run: async (a, gh) => {
      const { path, params } = secretsBase(a);
      if (a.action === "list") {
        const { items, extra } = await gh.paginate(path, { pathParams: params }, 1000);
        return {
          total_count: extra.total_count,
          secrets: (items as O[]).map((s) => ({ name: s.name, created_at: s.created_at, updated_at: s.updated_at, visibility: s.visibility })),
        };
      }
      if (!a.name) throw new ToolInputError("name is required");
      return compact(await gh.get(`${path}/{secret_name}`, { pathParams: { ...params, secret_name: a.name } }));
    },
  }),

  tool({
    name: "secrets_write",
    title: "Crear/actualizar/borrar secrets",
    kind: "destructive",
    description: `Set (create or update) or delete an encrypted secret. Values are encrypted with GitHub's public key (libsodium sealed box)
before sending. app: actions (default) | dependabot | codespaces. scope: repo (default) | org | environment | user.
For org secrets set visibility (all/private/selected) and selected_repository_ids when needed.`,
    input: z.object({
      action: z.enum(["set", "delete"]),
      ...secretScopeFields,
      name: z.string().min(1).describe("Secret name (letters, digits, underscores)"),
      value: z.string().optional().describe("Secret value (for set)"),
      visibility: z.enum(["all", "private", "selected"]).optional(),
      selected_repository_ids: z.array(z.number().int()).optional(),
    }),
    run: async (a, gh) => {
      const { path, params, scope } = secretsBase(a);
      const named = { ...params, secret_name: a.name };
      if (a.action === "delete") {
        await gh.delete(`${path}/{secret_name}`, { pathParams: named });
        return { deleted_secret: a.name };
      }
      if (a.value === undefined) throw new ToolInputError("value is required for set");
      const key = await gh.get<O>(`${path}/public-key`, { pathParams: params });
      const body: O = { encrypted_value: await sealSecret(key.key, a.value), key_id: key.key_id };
      if (scope === "org") body.visibility = a.visibility ?? "private";
      if (a.selected_repository_ids) body.selected_repository_ids = a.selected_repository_ids;
      const res = await gh.request("PUT", `${path}/{secret_name}`, { pathParams: named, body });
      return { secret: a.name, result: res.status === 201 ? "created" : "updated" };
    },
  }),

  tool({
    name: "variables_read",
    title: "Ver variables de Actions",
    kind: "read",
    description: "List GitHub Actions configuration variables, or get one, at repo (default), org or environment scope.",
    input: z.object({ action: z.enum(["list", "get"]), ...variableScopeFields, name: z.string().optional() }),
    run: async (a, gh) => {
      const { path, params } = variablesBase(a);
      if (a.action === "list") {
        const { items } = await gh.paginate(path, { pathParams: params }, 1000);
        return (items as O[]).map((v) => ({ name: v.name, value: v.value, updated_at: v.updated_at, visibility: v.visibility }));
      }
      if (!a.name) throw new ToolInputError("name is required");
      return gh.get(`${path}/{name}`, { pathParams: { ...params, name: a.name } });
    },
  }),

  tool({
    name: "variables_write",
    title: "Crear/editar/borrar variables de Actions",
    kind: "destructive",
    description: "Create, update (rename/change value) or delete a GitHub Actions configuration variable.",
    input: z.object({
      action: z.enum(["create", "update", "delete"]),
      ...variableScopeFields,
      name: z.string().min(1),
      new_name: z.string().optional(),
      value: z.string().optional(),
      visibility: z.enum(["all", "private", "selected"]).optional(),
      selected_repository_ids: z.array(z.number().int()).optional(),
    }),
    run: async (a, gh) => {
      const { path, params, scope } = variablesBase(a);
      if (a.action === "create") {
        if (a.value === undefined) throw new ToolInputError("value is required");
        await gh.post(path, {
          pathParams: params,
          body: { name: a.name, value: a.value, visibility: scope === "org" ? a.visibility ?? "private" : undefined, selected_repository_ids: a.selected_repository_ids },
        });
        return { created_variable: a.name };
      }
      const named = { ...params, name: a.name };
      if (a.action === "delete") {
        await gh.delete(`${path}/{name}`, { pathParams: named });
        return { deleted_variable: a.name };
      }
      await gh.patch(`${path}/{name}`, {
        pathParams: named,
        body: { name: a.new_name, value: a.value, visibility: a.visibility, selected_repository_ids: a.selected_repository_ids },
      });
      return { updated_variable: a.new_name ?? a.name };
    },
  }),

  tool({
    name: "pages_read",
    title: "Ver GitHub Pages",
    kind: "read",
    description: "Read GitHub Pages: site config (get), latest_build, list_builds or DNS health.",
    input: z.object({ action: z.enum(["get", "latest_build", "list_builds", "health"]), owner, repo }),
    run: async (a, gh) => {
      const pp = rp(a);
      switch (a.action) {
        case "get":
          return compact(await gh.get("/repos/{owner}/{repo}/pages", { pathParams: pp }));
        case "latest_build":
          return compact(await gh.get("/repos/{owner}/{repo}/pages/builds/latest", { pathParams: pp }));
        case "list_builds":
          return compact(await gh.get("/repos/{owner}/{repo}/pages/builds", { pathParams: pp, query: { per_page: 20 } }));
        case "health":
          return gh.get("/repos/{owner}/{repo}/pages/health", { pathParams: pp });
      }
    },
  }),

  tool({
    name: "pages_write",
    title: "Configurar GitHub Pages",
    kind: "destructive",
    description: "Enable Pages (source branch/path, or build_type 'workflow'), update (cname, https, source), disable, or trigger a build.",
    input: z.object({
      action: z.enum(["enable", "update", "disable", "build"]),
      owner,
      repo,
      source_branch: z.string().optional(),
      source_path: z.enum(["/", "/docs"]).optional(),
      build_type: z.enum(["legacy", "workflow"]).optional(),
      cname: z.string().nullable().optional(),
      https_enforced: z.boolean().optional(),
    }),
    run: async (a, gh) => {
      const pp = rp(a);
      const source = a.source_branch ? { branch: a.source_branch, path: a.source_path ?? "/" } : undefined;
      switch (a.action) {
        case "enable":
          return compact(await gh.post("/repos/{owner}/{repo}/pages", { pathParams: pp, body: { build_type: a.build_type, source } }));
        case "update":
          await gh.put("/repos/{owner}/{repo}/pages", {
            pathParams: pp,
            body: { cname: a.cname, https_enforced: a.https_enforced, build_type: a.build_type, source },
          });
          return { updated: true };
        case "disable":
          await gh.delete("/repos/{owner}/{repo}/pages", { pathParams: pp });
          return { disabled: true };
        case "build":
          return gh.post("/repos/{owner}/{repo}/pages/builds", { pathParams: pp });
      }
    },
  }),
];
