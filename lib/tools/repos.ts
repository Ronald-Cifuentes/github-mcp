// Repositories: search, list, create, settings, delete, fork, transfer, topics, collaborators, stars.
import { z } from "zod";
import { GithubApiError } from "../github/client";
import { repoSummary } from "../github/shape";
import { currentLogin } from "./context";
import { owner, page, perPage, repo, tool } from "./define";

type O = Record<string, any>;
const rp = (a: { owner: string; repo: string }) => ({ owner: a.owner, repo: a.repo });

const repoDetails = (r: O) => ({
  ...repoSummary(r),
  id: r.id,
  owner_type: r.owner?.type,
  homepage: r.homepage || undefined,
  license: r.license?.spdx_id,
  size_kb: r.size,
  created_at: r.created_at,
  updated_at: r.updated_at,
  is_template: r.is_template,
  has_issues: r.has_issues,
  has_projects: r.has_projects,
  has_wiki: r.has_wiki,
  has_discussions: r.has_discussions,
  has_pages: r.has_pages,
  allow_merge_commit: r.allow_merge_commit,
  allow_squash_merge: r.allow_squash_merge,
  allow_rebase_merge: r.allow_rebase_merge,
  allow_auto_merge: r.allow_auto_merge,
  delete_branch_on_merge: r.delete_branch_on_merge,
  permissions: r.permissions,
  parent: r.parent?.full_name,
  template_repository: r.template_repository?.full_name,
  clone_url: r.clone_url,
  ssh_url: r.ssh_url,
});

const settingsShape = {
  description: z.string().optional(),
  homepage: z.string().optional(),
  has_issues: z.boolean().optional(),
  has_projects: z.boolean().optional(),
  has_wiki: z.boolean().optional(),
  has_discussions: z.boolean().optional(),
  is_template: z.boolean().optional(),
};

export const repoTools = [
  tool({
    name: "search_repositories",
    title: "Buscar repositorios",
    kind: "read",
    description: "Search repositories with GitHub search syntax (e.g. 'user:octo topic:cli', 'org:vercel language:go stars:>100').",
    input: z.object({
      query: z.string().min(1),
      sort: z.enum(["stars", "forks", "help-wanted-issues", "updated"]).optional(),
      order: z.enum(["asc", "desc"]).optional(),
      page,
      perPage,
    }),
    run: async (a, gh) => {
      const r = await gh.get<O>("/search/repositories", {
        query: { q: a.query, sort: a.sort, order: a.order, page: a.page, per_page: a.perPage ?? 30 },
      });
      return { total_count: r.total_count, incomplete_results: r.incomplete_results, items: r.items.map(repoSummary) };
    },
  }),

  tool({
    name: "list_repositories",
    title: "Listar repositorios",
    kind: "read",
    description:
      "List repositories. Without owner: all repos the authenticated user can access (own, collaborator, org member). With owner: that user's or organization's repos (private ones included when you have access).",
    input: z.object({
      owner: z.string().optional().describe("User or org login; omit for the authenticated user"),
      visibility: z.enum(["all", "public", "private"]).optional(),
      affiliation: z.string().optional().describe("For the authenticated user: comma list of owner,collaborator,organization_member"),
      type: z.enum(["all", "owner", "public", "private", "member", "forks", "sources"]).optional(),
      sort: z.enum(["created", "updated", "pushed", "full_name"]).optional(),
      max_items: z.number().int().min(1).max(1000).optional().describe("Default 100"),
    }),
    run: async (a, gh, ctx) => {
      const max = a.max_items ?? 100;
      const query = { visibility: a.visibility, affiliation: a.affiliation, type: a.type, sort: a.sort ?? "pushed" };
      let res;
      if (!a.owner) {
        res = await gh.paginate("/user/repos", { query }, max);
      } else {
        const me = await currentLogin(gh, ctx).catch(() => "");
        if (me && me.toLowerCase() === a.owner.toLowerCase()) {
          res = await gh.paginate("/user/repos", { query: { ...query, affiliation: query.affiliation ?? "owner" } }, max);
        } else {
          try {
            res = await gh.paginate("/orgs/{org}/repos", { pathParams: { org: a.owner }, query: { type: a.type, sort: a.sort } }, max);
          } catch (e) {
            if (!(e instanceof GithubApiError) || e.status !== 404) throw e;
            res = await gh.paginate("/users/{username}/repos", { pathParams: { username: a.owner }, query: { type: a.type, sort: a.sort } }, max);
          }
        }
      }
      return { count: res.items.length, truncated: res.truncated, items: (res.items as O[]).map(repoSummary) };
    },
  }),

  tool({
    name: "get_repository",
    title: "Detalles de un repositorio",
    kind: "read",
    description: "Get repository details and settings (visibility, default branch, merge options, permissions, clone URLs).",
    input: z.object({ owner, repo }),
    run: async (a, gh) => repoDetails(await gh.get<O>("/repos/{owner}/{repo}", { pathParams: rp(a) })),
  }),

  tool({
    name: "create_repository",
    title: "Crear repositorio",
    kind: "write",
    description:
      "Create a new repository for the authenticated user or in an organization, optionally from a template repository. Private by default.",
    input: z.object({
      name: z.string().min(1),
      private: z.boolean().optional().describe("Default true"),
      organization: z.string().optional().describe("Org login; omit to create in your personal account"),
      autoInit: z.boolean().optional().describe("Create an initial commit with a README"),
      gitignore_template: z.string().optional().describe("e.g. 'Node', 'Python'"),
      license_template: z.string().optional().describe("e.g. 'mit', 'apache-2.0'"),
      template_owner: z.string().optional().describe("Create from this template repository (owner)"),
      template_repo: z.string().optional().describe("Create from this template repository (name)"),
      include_all_branches: z.boolean().optional(),
      ...settingsShape,
    }),
    run: async (a, gh, ctx) => {
      const isPrivate = a.private ?? true;
      let r: O;
      if (a.template_owner && a.template_repo) {
        r = await gh.post<O>("/repos/{template_owner}/{template_repo}/generate", {
          pathParams: { template_owner: a.template_owner, template_repo: a.template_repo },
          body: {
            owner: a.organization ?? (await currentLogin(gh, ctx)),
            name: a.name,
            description: a.description,
            private: isPrivate,
            include_all_branches: a.include_all_branches ?? false,
          },
        });
      } else {
        const body = {
          name: a.name,
          description: a.description,
          homepage: a.homepage,
          private: isPrivate,
          has_issues: a.has_issues,
          has_projects: a.has_projects,
          has_wiki: a.has_wiki,
          has_discussions: a.has_discussions,
          is_template: a.is_template,
          auto_init: a.autoInit,
          gitignore_template: a.gitignore_template,
          license_template: a.license_template,
        };
        r = a.organization
          ? await gh.post<O>("/orgs/{org}/repos", { pathParams: { org: a.organization }, body })
          : await gh.post<O>("/user/repos", { body });
      }
      return { created: true, ...repoSummary(r), clone_url: r.clone_url, ssh_url: r.ssh_url };
    },
  }),

  tool({
    name: "update_repository",
    title: "Editar configuración de un repositorio",
    kind: "destructive",
    description:
      "Update repository settings: rename, description, homepage, visibility (private/public/internal), archive/unarchive, default branch, features (issues/wiki/projects/discussions) and merge options. For anything else use github_api_write on PATCH /repos/{owner}/{repo}.",
    input: z.object({
      owner,
      repo,
      name: z.string().optional().describe("New repository name"),
      private: z.boolean().optional(),
      visibility: z.enum(["public", "private", "internal"]).optional(),
      archived: z.boolean().optional(),
      default_branch: z.string().optional(),
      allow_merge_commit: z.boolean().optional(),
      allow_squash_merge: z.boolean().optional(),
      allow_rebase_merge: z.boolean().optional(),
      allow_auto_merge: z.boolean().optional(),
      allow_update_branch: z.boolean().optional(),
      allow_forking: z.boolean().optional(),
      delete_branch_on_merge: z.boolean().optional(),
      web_commit_signoff_required: z.boolean().optional(),
      security_and_analysis: z.record(z.string(), z.unknown()).optional(),
      ...settingsShape,
    }),
    run: async (a, gh) => {
      const { owner: o, repo: r, ...body } = a;
      if (!Object.keys(body).length) throw new Error("Nothing to update");
      return repoDetails(await gh.patch<O>("/repos/{owner}/{repo}", { pathParams: { owner: o, repo: r }, body }));
    },
  }),

  tool({
    name: "delete_repository",
    title: "Eliminar repositorio",
    kind: "destructive",
    description: "Permanently delete a repository. Irreversible: confirm with the user first. Requires the delete_repo scope.",
    input: z.object({ owner, repo }),
    run: async (a, gh) => {
      await gh.delete("/repos/{owner}/{repo}", { pathParams: rp(a) });
      return { deleted: `${a.owner}/${a.repo}` };
    },
  }),

  tool({
    name: "fork_repository",
    title: "Hacer fork de un repositorio",
    kind: "write",
    description: "Fork a repository to your account or an organization.",
    input: z.object({
      owner,
      repo,
      organization: z.string().optional(),
      name: z.string().optional().describe("Name for the fork"),
      default_branch_only: z.boolean().optional(),
    }),
    run: async (a, gh) => {
      const r = await gh.post<O>("/repos/{owner}/{repo}/forks", {
        pathParams: rp(a),
        body: { organization: a.organization, name: a.name, default_branch_only: a.default_branch_only },
      });
      return repoSummary(r);
    },
  }),

  tool({
    name: "transfer_repository",
    title: "Transferir repositorio",
    kind: "destructive",
    description: "Transfer a repository to another user or organization (optionally renaming it).",
    input: z.object({
      owner,
      repo,
      new_owner: z.string().min(1),
      new_name: z.string().optional(),
      team_ids: z.array(z.number().int()).optional(),
    }),
    run: async (a, gh) => {
      const r = await gh.post<O>("/repos/{owner}/{repo}/transfer", {
        pathParams: rp(a),
        body: { new_owner: a.new_owner, new_name: a.new_name, team_ids: a.team_ids },
      });
      return repoSummary(r);
    },
  }),

  tool({
    name: "get_repository_topics",
    title: "Ver temas (topics)",
    kind: "read",
    description: "Get the topics of a repository.",
    input: z.object({ owner, repo }),
    run: async (a, gh) => gh.get("/repos/{owner}/{repo}/topics", { pathParams: rp(a) }),
  }),

  tool({
    name: "set_repository_topics",
    title: "Cambiar temas (topics)",
    kind: "write",
    description: "Replace all topics of a repository (pass [] to clear).",
    input: z.object({ owner, repo, names: z.array(z.string()) }),
    run: async (a, gh) => gh.put("/repos/{owner}/{repo}/topics", { pathParams: rp(a), body: { names: a.names } }),
  }),

  tool({
    name: "list_repository_collaborators",
    title: "Colaboradores del repositorio",
    kind: "read",
    description: "List collaborators of a repository with their permissions.",
    input: z.object({
      owner,
      repo,
      affiliation: z.enum(["outside", "direct", "all"]).optional(),
      permission: z.enum(["pull", "triage", "push", "maintain", "admin"]).optional(),
    }),
    run: async (a, gh) => {
      const { items } = await gh.paginate(
        "/repos/{owner}/{repo}/collaborators",
        { pathParams: rp(a), query: { affiliation: a.affiliation, permission: a.permission } },
        1000,
      );
      return (items as O[]).map((u) => ({ login: u.login, role_name: u.role_name, permissions: u.permissions }));
    },
  }),

  tool({
    name: "get_collaborator_permission",
    title: "Permiso de un usuario en el repo",
    kind: "read",
    description: "Check a user's permission level on a repository.",
    input: z.object({ owner, repo, username: z.string().min(1) }),
    run: async (a, gh) => {
      const p = await gh.get<O>("/repos/{owner}/{repo}/collaborators/{username}/permission", { pathParams: { ...rp(a), username: a.username } });
      return { username: a.username, permission: p.permission, role_name: p.role_name };
    },
  }),

  tool({
    name: "manage_collaborator",
    title: "Agregar/quitar colaborador",
    kind: "destructive",
    description: "Add a collaborator (sends an invitation) or change their permission ('add'), or remove a collaborator ('remove').",
    input: z.object({
      owner,
      repo,
      username: z.string().min(1),
      action: z.enum(["add", "remove"]),
      permission: z.enum(["pull", "triage", "push", "maintain", "admin"]).optional().describe("For add (default push)"),
    }),
    run: async (a, gh) => {
      const pathParams = { ...rp(a), username: a.username };
      if (a.action === "remove") {
        await gh.delete("/repos/{owner}/{repo}/collaborators/{username}", { pathParams });
        return { removed: a.username };
      }
      const res = await gh.request<O>("PUT", "/repos/{owner}/{repo}/collaborators/{username}", {
        pathParams,
        body: { permission: a.permission ?? "push" },
      });
      return res.status === 201
        ? { invited: a.username, invitation_id: res.data?.id, permissions: res.data?.permissions }
        : { updated: a.username, permission: a.permission ?? "push" };
    },
  }),

  tool({
    name: "star_repository",
    title: "Dar estrella",
    kind: "write",
    description: "Star a repository.",
    input: z.object({ owner, repo }),
    run: async (a, gh) => {
      await gh.put("/user/starred/{owner}/{repo}", { pathParams: rp(a) });
      return { starred: `${a.owner}/${a.repo}` };
    },
  }),

  tool({
    name: "unstar_repository",
    title: "Quitar estrella",
    kind: "write",
    description: "Unstar a repository.",
    input: z.object({ owner, repo }),
    run: async (a, gh) => {
      await gh.delete("/user/starred/{owner}/{repo}", { pathParams: rp(a) });
      return { unstarred: `${a.owner}/${a.repo}` };
    },
  }),

  tool({
    name: "list_starred_repositories",
    title: "Repos con estrella",
    kind: "read",
    description: "List repositories starred by the authenticated user or by another user.",
    input: z.object({
      username: z.string().optional(),
      sort: z.enum(["created", "updated"]).optional(),
      direction: z.enum(["asc", "desc"]).optional(),
      page,
      perPage,
    }),
    run: async (a, gh) => {
      const path = a.username ? "/users/{username}/starred" : "/user/starred";
      const items = await gh.get<O[]>(path, {
        pathParams: a.username ? { username: a.username } : undefined,
        query: { sort: a.sort, direction: a.direction, page: a.page, per_page: a.perPage ?? 30 },
      });
      return items.map(repoSummary);
    },
  }),
];
