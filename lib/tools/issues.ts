// Issues, comments, labels and sub-issues.
import { z } from "zod";
import { compact, issueSummary } from "../github/shape";
import { maxChars, owner, page, perPage, repo, tool, ToolInputError } from "./define";

type O = Record<string, any>;
const rp = (a: { owner: string; repo: string }) => ({ owner: a.owner, repo: a.repo });
const comment = (c: O) => ({
  id: c.id,
  user: c.user?.login,
  created_at: c.created_at,
  updated_at: c.updated_at !== c.created_at ? c.updated_at : undefined,
  body: c.body,
  html_url: c.html_url,
});

export function scopedQuery(query: string, qualifier: "is:issue" | "is:pr", owner?: string, repo?: string) {
  let q = query;
  if (owner && repo && !/\brepo:/.test(q)) q += ` repo:${owner}/${repo}`;
  else if (owner && !repo && !/\b(user|org):/.test(q)) q += ` user:${owner}`;
  if (!/\bis:(issue|pr|pull-request)\b/.test(q)) q += ` ${qualifier}`;
  return q.trim();
}

export const issueTools = [
  tool({
    name: "list_issues",
    title: "Listar issues",
    kind: "read",
    description: "List issues in a repository (pull requests excluded). Filter by state, labels, assignee, creator, milestone or update date.",
    input: z.object({
      owner,
      repo,
      state: z.enum(["open", "closed", "all"]).optional(),
      labels: z.array(z.string()).optional(),
      assignee: z.string().optional().describe("Login, 'none' or '*'"),
      creator: z.string().optional(),
      mentioned: z.string().optional(),
      milestone: z.string().optional().describe("Milestone number, 'none' or '*'"),
      sort: z.enum(["created", "updated", "comments"]).optional(),
      direction: z.enum(["asc", "desc"]).optional(),
      since: z.string().optional().describe("ISO 8601: only issues updated after this time"),
      page,
      perPage,
    }),
    run: async (a, gh) => {
      const items = await gh.get<O[]>("/repos/{owner}/{repo}/issues", {
        pathParams: rp(a),
        query: {
          state: a.state,
          labels: a.labels,
          assignee: a.assignee,
          creator: a.creator,
          mentioned: a.mentioned,
          milestone: a.milestone,
          sort: a.sort,
          direction: a.direction,
          since: a.since,
          page: a.page,
          per_page: a.perPage ?? 30,
        },
      });
      return items.filter((i) => !i.pull_request).map((i) => issueSummary(i, 200));
    },
  }),

  tool({
    name: "issue_read",
    title: "Leer issue",
    kind: "read",
    description: "Read an issue: method 'get' (details), 'get_comments', 'get_sub_issues', 'get_labels' or 'get_timeline'.",
    input: z.object({
      owner,
      repo,
      issue_number: z.number().int().min(1),
      method: z.enum(["get", "get_comments", "get_sub_issues", "get_labels", "get_timeline"]).default("get"),
      page,
      perPage,
      max_chars: maxChars,
    }),
    run: async (a, gh) => {
      const pathParams = { ...rp(a), issue_number: a.issue_number };
      const query = { page: a.page, per_page: a.perPage ?? 100 };
      switch (a.method) {
        case "get": {
          const i = await gh.get<O>("/repos/{owner}/{repo}/issues/{issue_number}", { pathParams });
          return { ...issueSummary(i, 100000), locked: i.locked, type: i.type?.name, reactions: i.reactions?.total_count, sub_issues: i.sub_issues_summary };
        }
        case "get_comments":
          return (await gh.get<O[]>("/repos/{owner}/{repo}/issues/{issue_number}/comments", { pathParams, query })).map(comment);
        case "get_sub_issues":
          return (await gh.get<O[]>("/repos/{owner}/{repo}/issues/{issue_number}/sub_issues", { pathParams, query })).map((i) => ({
            id: i.id,
            ...issueSummary(i, 0),
          }));
        case "get_labels":
          return (await gh.get<O[]>("/repos/{owner}/{repo}/issues/{issue_number}/labels", { pathParams })).map((l) => l.name);
        case "get_timeline":
          return compact(await gh.get("/repos/{owner}/{repo}/issues/{issue_number}/timeline", { pathParams, query }));
      }
    },
  }),

  tool({
    name: "issue_write",
    title: "Crear o editar issue",
    kind: "write",
    description:
      "Create an issue (method 'create') or update one (method 'update': title, body, state open/closed with state_reason, labels, assignees, milestone, type). Labels/assignees replace the current lists.",
    input: z.object({
      method: z.enum(["create", "update"]),
      owner,
      repo,
      issue_number: z.number().int().min(1).optional().describe("Required for update"),
      title: z.string().optional(),
      body: z.string().optional(),
      labels: z.array(z.string()).optional(),
      assignees: z.array(z.string()).optional(),
      milestone: z.number().int().nullable().optional(),
      state: z.enum(["open", "closed"]).optional(),
      state_reason: z.enum(["completed", "not_planned", "reopened", "duplicate"]).optional(),
      type: z.string().optional().describe("Issue type name (organizations with issue types)"),
    }),
    run: async (a, gh) => {
      const body = {
        title: a.title,
        body: a.body,
        labels: a.labels,
        assignees: a.assignees,
        milestone: a.milestone,
        state: a.state,
        state_reason: a.state_reason,
        type: a.type,
      };
      if (a.method === "create") {
        if (!a.title) throw new ToolInputError("title is required to create an issue");
        return issueSummary(await gh.post<O>("/repos/{owner}/{repo}/issues", { pathParams: rp(a), body }), 500);
      }
      if (!a.issue_number) throw new ToolInputError("issue_number is required for update");
      return issueSummary(
        await gh.patch<O>("/repos/{owner}/{repo}/issues/{issue_number}", { pathParams: { ...rp(a), issue_number: a.issue_number }, body }),
        500,
      );
    },
  }),

  tool({
    name: "add_issue_comment",
    title: "Comentar issue o PR",
    kind: "write",
    description: "Add a comment to an issue or pull request (conversation tab).",
    input: z.object({ owner, repo, issue_number: z.number().int().min(1), body: z.string().min(1) }),
    run: async (a, gh) => {
      const c = await gh.post<O>("/repos/{owner}/{repo}/issues/{issue_number}/comments", {
        pathParams: { ...rp(a), issue_number: a.issue_number },
        body: { body: a.body },
      });
      return { id: c.id, html_url: c.html_url };
    },
  }),

  tool({
    name: "update_issue_comment",
    title: "Editar comentario",
    kind: "write",
    description: "Edit an existing issue/PR comment by its id.",
    input: z.object({ owner, repo, comment_id: z.number().int(), body: z.string().min(1) }),
    run: async (a, gh) => {
      const c = await gh.patch<O>("/repos/{owner}/{repo}/issues/comments/{comment_id}", {
        pathParams: { ...rp(a), comment_id: a.comment_id },
        body: { body: a.body },
      });
      return { id: c.id, html_url: c.html_url, updated_at: c.updated_at };
    },
  }),

  tool({
    name: "search_issues",
    title: "Buscar issues",
    kind: "read",
    description: "Search issues with GitHub search syntax (is:issue is added automatically; owner/repo narrow the scope).",
    input: z.object({
      query: z.string().min(1),
      owner: z.string().optional(),
      repo: z.string().optional(),
      sort: z.enum(["comments", "reactions", "created", "updated", "interactions"]).optional(),
      order: z.enum(["asc", "desc"]).optional(),
      page,
      perPage,
    }),
    run: async (a, gh) => {
      const r = await gh.get<O>("/search/issues", {
        query: { q: scopedQuery(a.query, "is:issue", a.owner, a.repo), sort: a.sort, order: a.order, page: a.page, per_page: a.perPage ?? 30 },
      });
      return { total_count: r.total_count, items: r.items.map((i: O) => ({ repo: i.repository_url?.split("/").slice(-2).join("/"), ...issueSummary(i, 200) })) };
    },
  }),

  tool({
    name: "list_label",
    title: "Listar etiquetas",
    kind: "read",
    description: "List labels of a repository.",
    input: z.object({ owner, repo }),
    run: async (a, gh) => {
      const { items } = await gh.paginate("/repos/{owner}/{repo}/labels", { pathParams: rp(a) }, 1000);
      return (items as O[]).map((l) => ({ name: l.name, color: l.color, description: l.description || undefined }));
    },
  }),

  tool({
    name: "get_label",
    title: "Ver etiqueta",
    kind: "read",
    description: "Get a label by name.",
    input: z.object({ owner, repo, name: z.string().min(1) }),
    run: async (a, gh) => {
      const l = await gh.get<O>("/repos/{owner}/{repo}/labels/{name}", { pathParams: { ...rp(a), name: a.name } });
      return { name: l.name, color: l.color, description: l.description };
    },
  }),

  tool({
    name: "label_write",
    title: "Crear/editar/borrar etiqueta",
    kind: "destructive",
    description: "Create, update (rename/recolor) or delete a repository label.",
    input: z.object({
      method: z.enum(["create", "update", "delete"]),
      owner,
      repo,
      name: z.string().min(1),
      new_name: z.string().optional(),
      color: z.string().optional().describe("Hex without #, e.g. 'f29513'"),
      description: z.string().optional(),
    }),
    run: async (a, gh) => {
      if (a.method === "create") {
        return gh.post("/repos/{owner}/{repo}/labels", {
          pathParams: rp(a),
          body: { name: a.name, color: a.color ?? "ededed", description: a.description },
        });
      }
      const pathParams = { ...rp(a), name: a.name };
      if (a.method === "delete") {
        await gh.delete("/repos/{owner}/{repo}/labels/{name}", { pathParams });
        return { deleted: a.name };
      }
      return gh.patch("/repos/{owner}/{repo}/labels/{name}", {
        pathParams,
        body: { new_name: a.new_name, color: a.color, description: a.description },
      });
    },
  }),

  tool({
    name: "sub_issue_write",
    title: "Sub-issues",
    kind: "write",
    description: "Add, remove or reprioritize a sub-issue. sub_issue_id is the issue's numeric id (not its number).",
    input: z.object({
      method: z.enum(["add", "remove", "reprioritize"]),
      owner,
      repo,
      issue_number: z.number().int().min(1).describe("Parent issue number"),
      sub_issue_id: z.number().int(),
      replace_parent: z.boolean().optional(),
      after_id: z.number().int().optional(),
      before_id: z.number().int().optional(),
    }),
    run: async (a, gh) => {
      const pathParams = { ...rp(a), issue_number: a.issue_number };
      if (a.method === "add") {
        return compact(
          await gh.post("/repos/{owner}/{repo}/issues/{issue_number}/sub_issues", {
            pathParams,
            body: { sub_issue_id: a.sub_issue_id, replace_parent: a.replace_parent },
          }),
        );
      }
      if (a.method === "remove") {
        return compact(await gh.delete("/repos/{owner}/{repo}/issues/{issue_number}/sub_issue", { pathParams, body: { sub_issue_id: a.sub_issue_id } }));
      }
      return compact(
        await gh.patch("/repos/{owner}/{repo}/issues/{issue_number}/sub_issues/priority", {
          pathParams,
          body: { sub_issue_id: a.sub_issue_id, after_id: a.after_id, before_id: a.before_id },
        }),
      );
    },
  }),
];
