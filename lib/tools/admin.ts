// Administration: webhooks, deploy keys, encrypted secrets, Actions variables and GitHub Pages.
import { z } from "zod";
import { compact } from "../github/shape";
import { sealSecret } from "../github/sodium";
import { owner, repo, tool, ToolInputError } from "./define";

type O = Record<string, any>;
const rp = (a: { owner: string; repo: string }) => ({ owner: a.owner, repo: a.repo });

function secretsBase(a: { app: string; scope: string; owner?: string; repo?: string; environment?: string }): {
  path: string;
  params: Record<string, string>;
} {
  const need = (v: string | undefined, name: string) => {
    if (!v) throw new ToolInputError(`${name} is required for scope '${a.scope}'`);
    return v;
  };
  const { app, scope } = a;
  if (scope === "user") {
    if (app !== "codespaces") throw new ToolInputError("scope 'user' is only valid for app 'codespaces'");
    return { path: "/user/codespaces/secrets", params: {} };
  }
  if (scope === "org") return { path: `/orgs/{org}/${app}/secrets`, params: { org: need(a.owner, "owner") } };
  if (scope === "environment") {
    if (app !== "actions") throw new ToolInputError("scope 'environment' is only valid for app 'actions'");
    return {
      path: "/repos/{owner}/{repo}/environments/{environment}/secrets",
      params: { owner: need(a.owner, "owner"), repo: need(a.repo, "repo"), environment: need(a.environment, "environment") },
    };
  }
  return { path: `/repos/{owner}/{repo}/${app}/secrets`, params: { owner: need(a.owner, "owner"), repo: need(a.repo, "repo") } };
}

export const adminTools = [
  tool({
    name: "manage_webhooks",
    title: "Webhooks",
    kind: "destructive",
    description:
      "Manage repository or organization webhooks: list, get, create, update, delete, ping, test (repo push test), list_deliveries, redeliver.",
    input: z.object({
      action: z.enum(["list", "get", "create", "update", "delete", "ping", "test", "list_deliveries", "redeliver"]),
      scope: z.enum(["repo", "org"]).optional().describe("Default repo"),
      owner,
      repo: z.string().optional().describe("Required for scope repo"),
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
      const org = (a.scope ?? "repo") === "org";
      if (!org && !a.repo) throw new ToolInputError("repo is required for repository webhooks");
      const base = org ? "/orgs/{owner}/hooks" : "/repos/{owner}/{repo}/hooks";
      const pp = { owner: a.owner, ...(org ? {} : { repo: a.repo! }) } as Record<string, string | number>;
      const hook = () => {
        if (!a.hook_id) throw new ToolInputError("hook_id is required");
        return { ...pp, hook_id: a.hook_id };
      };
      const cfg = {
        ...(a.url ? { url: a.url } : {}),
        ...(a.content_type ? { content_type: a.content_type } : {}),
        ...(a.secret ? { secret: a.secret } : {}),
        ...(a.insecure_ssl ? { insecure_ssl: a.insecure_ssl } : {}),
      };
      switch (a.action) {
        case "list":
          return (await gh.get<O[]>(base, { pathParams: pp })).map((h) => ({ id: h.id, active: h.active, events: h.events, url: h.config?.url, content_type: h.config?.content_type, updated_at: h.updated_at }));
        case "get":
          return compact(await gh.get(`${base}/{hook_id}`, { pathParams: hook() }));
        case "create":
          if (!a.url) throw new ToolInputError("url is required");
          return compact(
            await gh.post(base, {
              pathParams: pp,
              body: { name: "web", active: a.active ?? true, events: a.events ?? ["push"], config: { content_type: "json", ...cfg } },
            }),
          );
        case "update":
          return compact(
            await gh.patch(`${base}/{hook_id}`, {
              pathParams: hook(),
              body: { active: a.active, events: a.events, ...(Object.keys(cfg).length ? { config: cfg } : {}) },
            }),
          );
        case "delete":
          await gh.delete(`${base}/{hook_id}`, { pathParams: hook() });
          return { deleted_hook: a.hook_id };
        case "ping":
          await gh.post(`${base}/{hook_id}/pings`, { pathParams: hook() });
          return { pinged: a.hook_id };
        case "test":
          if (org) throw new ToolInputError("test is only available for repository webhooks");
          await gh.post(`${base}/{hook_id}/tests`, { pathParams: hook() });
          return { tested: a.hook_id };
        case "list_deliveries":
          return (await gh.get<O[]>(`${base}/{hook_id}/deliveries`, { pathParams: hook(), query: { per_page: 50 } })).map((d) => ({
            id: d.id,
            event: d.event,
            action: d.action,
            status: d.status,
            status_code: d.status_code,
            delivered_at: d.delivered_at,
            redelivery: d.redelivery,
          }));
        case "redeliver":
          if (!a.delivery_id) throw new ToolInputError("delivery_id is required");
          await gh.post(`${base}/{hook_id}/deliveries/{delivery_id}/attempts`, { pathParams: { ...hook(), delivery_id: a.delivery_id } });
          return { redelivered: a.delivery_id };
      }
    },
  }),

  tool({
    name: "manage_deploy_keys",
    title: "Deploy keys",
    kind: "destructive",
    description: "List, get, add or delete deploy keys (SSH keys with access to one repository).",
    input: z.object({
      action: z.enum(["list", "get", "create", "delete"]),
      owner,
      repo,
      key_id: z.number().int().optional(),
      title: z.string().optional(),
      key: z.string().optional().describe("Public SSH key"),
      read_only: z.boolean().optional().describe("Default true"),
    }),
    run: async (a, gh) => {
      const pp = rp(a);
      if (a.action === "list") return (await gh.get<O[]>("/repos/{owner}/{repo}/keys", { pathParams: pp })).map((k) => ({ id: k.id, title: k.title, read_only: k.read_only, created_at: k.created_at }));
      if (a.action === "create") {
        if (!a.key) throw new ToolInputError("key is required");
        const k = await gh.post<O>("/repos/{owner}/{repo}/keys", { pathParams: pp, body: { title: a.title, key: a.key, read_only: a.read_only ?? true } });
        return { id: k.id, title: k.title, read_only: k.read_only };
      }
      if (!a.key_id) throw new ToolInputError("key_id is required");
      if (a.action === "get") return compact(await gh.get("/repos/{owner}/{repo}/keys/{key_id}", { pathParams: { ...pp, key_id: a.key_id } }));
      await gh.delete("/repos/{owner}/{repo}/keys/{key_id}", { pathParams: { ...pp, key_id: a.key_id } });
      return { deleted_key: a.key_id };
    },
  }),

  tool({
    name: "manage_secrets",
    title: "Secrets (Actions/Dependabot/Codespaces)",
    kind: "destructive",
    description: `List, inspect, set (create/update) or delete encrypted secrets. Values are encrypted with GitHub's public key
(libsodium sealed box) before sending; existing values can never be read back.
app: actions (default) | dependabot | codespaces. scope: repo (default) | org | environment (actions only) | user (codespaces only).
For org secrets set visibility (all/private/selected) and selected_repository_ids when needed.`,
    input: z.object({
      action: z.enum(["list", "get", "set", "delete"]),
      app: z.enum(["actions", "dependabot", "codespaces"]).optional(),
      scope: z.enum(["repo", "org", "environment", "user"]).optional(),
      owner: z.string().optional().describe("Repository owner, or the organization for scope org"),
      repo: z.string().optional(),
      environment: z.string().optional(),
      name: z.string().optional().describe("Secret name (letters, digits, underscores)"),
      value: z.string().optional().describe("Secret value (for set)"),
      visibility: z.enum(["all", "private", "selected"]).optional(),
      selected_repository_ids: z.array(z.number().int()).optional(),
    }),
    run: async (a, gh) => {
      const { path, params } = secretsBase({ app: a.app ?? "actions", scope: a.scope ?? "repo", owner: a.owner, repo: a.repo, environment: a.environment });
      if (a.action === "list") {
        const { items, extra } = await gh.paginate(path, { pathParams: params }, 1000);
        return { total_count: extra.total_count, secrets: (items as O[]).map((s) => ({ name: s.name, created_at: s.created_at, updated_at: s.updated_at, visibility: s.visibility })) };
      }
      if (!a.name) throw new ToolInputError("name is required");
      const named = { ...params, secret_name: a.name };
      if (a.action === "get") return compact(await gh.get(`${path}/{secret_name}`, { pathParams: named }));
      if (a.action === "delete") {
        await gh.delete(`${path}/{secret_name}`, { pathParams: named });
        return { deleted_secret: a.name };
      }
      if (a.value === undefined) throw new ToolInputError("value is required for set");
      const key = await gh.get<O>(`${path}/public-key`, { pathParams: params });
      const encrypted = await sealSecret(key.key, a.value);
      const body: O = { encrypted_value: encrypted, key_id: key.key_id };
      if ((a.scope ?? "repo") === "org") body.visibility = a.visibility ?? "private";
      if (a.selected_repository_ids) body.selected_repository_ids = a.selected_repository_ids;
      const res = await gh.request("PUT", `${path}/{secret_name}`, { pathParams: named, body });
      return { secret: a.name, result: res.status === 201 ? "created" : "updated" };
    },
  }),

  tool({
    name: "manage_variables",
    title: "Variables de Actions",
    kind: "destructive",
    description: "List, get, create, update or delete GitHub Actions configuration variables at repo (default), org or environment scope.",
    input: z.object({
      action: z.enum(["list", "get", "create", "update", "delete"]),
      scope: z.enum(["repo", "org", "environment"]).optional(),
      owner: z.string().describe("Repository owner, or the organization for scope org"),
      repo: z.string().optional(),
      environment: z.string().optional(),
      name: z.string().optional(),
      new_name: z.string().optional(),
      value: z.string().optional(),
      visibility: z.enum(["all", "private", "selected"]).optional(),
      selected_repository_ids: z.array(z.number().int()).optional(),
    }),
    run: async (a, gh) => {
      const scope = a.scope ?? "repo";
      const need = (v: string | undefined, n: string) => {
        if (!v) throw new ToolInputError(`${n} is required`);
        return v;
      };
      const { path, params } =
        scope === "org"
          ? { path: "/orgs/{org}/actions/variables", params: { org: a.owner } }
          : scope === "environment"
            ? { path: "/repos/{owner}/{repo}/environments/{environment}/variables", params: { owner: a.owner, repo: need(a.repo, "repo"), environment: need(a.environment, "environment") } }
            : { path: "/repos/{owner}/{repo}/actions/variables", params: { owner: a.owner, repo: need(a.repo, "repo") } };
      if (a.action === "list") {
        const { items } = await gh.paginate(path, { pathParams: params }, 1000);
        return (items as O[]).map((v) => ({ name: v.name, value: v.value, updated_at: v.updated_at, visibility: v.visibility }));
      }
      if (a.action === "create") {
        return gh.post(path, {
          pathParams: params,
          body: { name: need(a.name, "name"), value: need(a.value, "value"), visibility: scope === "org" ? a.visibility ?? "private" : undefined, selected_repository_ids: a.selected_repository_ids },
        }).then(() => ({ created_variable: a.name }));
      }
      const named = { ...params, name: need(a.name, "name") };
      if (a.action === "get") return gh.get(`${path}/{name}`, { pathParams: named });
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
    name: "manage_pages",
    title: "GitHub Pages",
    kind: "destructive",
    description:
      "Manage GitHub Pages for a repository: get, enable (source branch/path or build_type 'workflow'), update (cname, https, source), disable, build, latest_build, list_builds, health.",
    input: z.object({
      action: z.enum(["get", "enable", "update", "disable", "build", "latest_build", "list_builds", "health"]),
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
        case "get":
          return compact(await gh.get("/repos/{owner}/{repo}/pages", { pathParams: pp }));
        case "enable":
          return compact(await gh.post("/repos/{owner}/{repo}/pages", { pathParams: pp, body: { build_type: a.build_type, source } }));
        case "update":
          await gh.put("/repos/{owner}/{repo}/pages", { pathParams: pp, body: { cname: a.cname, https_enforced: a.https_enforced, build_type: a.build_type, source } });
          return { updated: true };
        case "disable":
          await gh.delete("/repos/{owner}/{repo}/pages", { pathParams: pp });
          return { disabled: true };
        case "build":
          return gh.post("/repos/{owner}/{repo}/pages/builds", { pathParams: pp });
        case "latest_build":
          return compact(await gh.get("/repos/{owner}/{repo}/pages/builds/latest", { pathParams: pp }));
        case "list_builds":
          return compact(await gh.get("/repos/{owner}/{repo}/pages/builds", { pathParams: pp, query: { per_page: 20 } }));
        case "health":
          return gh.get("/repos/{owner}/{repo}/pages/health", { pathParams: pp });
      }
    },
  }),
];
