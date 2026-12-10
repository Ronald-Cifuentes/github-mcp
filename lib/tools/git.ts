// Branches, commits, comparisons, tags and branch protection.
import { z } from "zod";
import { clip, commitSummary, compact } from "../github/shape";
import { maxChars, owner, page, perPage, repo, tool } from "./define";

type O = Record<string, any>;
const rp = (a: { owner: string; repo: string }) => ({ owner: a.owner, repo: a.repo });

const fileChange = (f: O, withPatch: boolean) => ({
  filename: f.filename,
  status: f.status,
  additions: f.additions,
  deletions: f.deletions,
  previous_filename: f.previous_filename,
  patch: withPatch ? clip(f.patch, 6000) : undefined,
});

export const gitTools = [
  tool({
    name: "list_branches",
    title: "Listar ramas",
    kind: "read",
    description: "List branches of a repository.",
    input: z.object({ owner, repo, protected: z.boolean().optional(), page, perPage }),
    run: async (a, gh) => {
      const items = await gh.get<O[]>("/repos/{owner}/{repo}/branches", {
        pathParams: rp(a),
        query: { protected: a.protected, page: a.page, per_page: a.perPage ?? 100 },
      });
      return items.map((b) => ({ name: b.name, sha: b.commit?.sha, protected: b.protected }));
    },
  }),

  tool({
    name: "create_branch",
    title: "Crear rama",
    kind: "write",
    description: "Create a branch from another branch (default branch if omitted) or from a specific commit SHA.",
    input: z.object({
      owner,
      repo,
      branch: z.string().min(1).describe("New branch name"),
      from_branch: z.string().optional(),
      from_sha: z.string().optional(),
    }),
    run: async (a, gh) => {
      let sha = a.from_sha;
      if (!sha) {
        const source = a.from_branch ?? (await gh.get<O>("/repos/{owner}/{repo}", { pathParams: rp(a) })).default_branch;
        sha = (await gh.get<O>("/repos/{owner}/{repo}/git/ref/{ref}", { pathParams: { ...rp(a), ref: `heads/${source}` } })).object.sha;
      }
      await gh.post("/repos/{owner}/{repo}/git/refs", { pathParams: rp(a), body: { ref: `refs/heads/${a.branch}`, sha } });
      return { created: a.branch, sha };
    },
  }),

  tool({
    name: "rename_branch",
    title: "Renombrar rama",
    kind: "write",
    description: "Rename a branch (open PRs and branch protection are updated by GitHub).",
    input: z.object({ owner, repo, branch: z.string().min(1), new_name: z.string().min(1) }),
    run: async (a, gh) => {
      const r = await gh.post<O>("/repos/{owner}/{repo}/branches/{branch}/rename", {
        pathParams: { ...rp(a), branch: a.branch },
        body: { new_name: a.new_name },
      });
      return { renamed: a.branch, to: r.name };
    },
  }),

  tool({
    name: "delete_branch",
    title: "Eliminar rama",
    kind: "destructive",
    description: "Delete a branch.",
    input: z.object({ owner, repo, branch: z.string().min(1) }),
    run: async (a, gh) => {
      await gh.delete("/repos/{owner}/{repo}/git/refs/{ref}", { pathParams: { ...rp(a), ref: `heads/${a.branch}` } });
      return { deleted: a.branch };
    },
  }),

  tool({
    name: "list_commits",
    title: "Listar commits",
    kind: "read",
    description: "List commits of a branch/SHA, optionally filtered by path, author or date range.",
    input: z.object({
      owner,
      repo,
      sha: z.string().optional().describe("Branch name or commit SHA to start from"),
      path: z.string().optional(),
      author: z.string().optional().describe("GitHub login or email"),
      since: z.string().optional().describe("ISO 8601"),
      until: z.string().optional().describe("ISO 8601"),
      page,
      perPage,
    }),
    run: async (a, gh) => {
      const items = await gh.get<O[]>("/repos/{owner}/{repo}/commits", {
        pathParams: rp(a),
        query: { sha: a.sha, path: a.path, author: a.author, since: a.since, until: a.until, page: a.page, per_page: a.perPage ?? 30 },
      });
      return items.map(commitSummary);
    },
  }),

  tool({
    name: "get_commit",
    title: "Detalle de un commit",
    kind: "read",
    description: "Get a commit: message, author, stats and changed files (with diffs when include_diff=true).",
    input: z.object({
      owner,
      repo,
      sha: z.string().min(1).describe("Commit SHA, branch or tag"),
      include_diff: z.boolean().optional(),
      max_chars: maxChars,
    }),
    run: async (a, gh) => {
      const c = await gh.get<O>("/repos/{owner}/{repo}/commits/{ref}", { pathParams: { ...rp(a), ref: a.sha } });
      return {
        sha: c.sha,
        message: c.commit?.message,
        author: c.author?.login ?? c.commit?.author?.name,
        date: c.commit?.author?.date,
        committer: c.committer?.login ?? c.commit?.committer?.name,
        parents: c.parents?.map((p: O) => p.sha),
        verified: c.commit?.verification?.verified,
        stats: c.stats,
        files: c.files?.map((f: O) => fileChange(f, !!a.include_diff)),
        html_url: c.html_url,
      };
    },
  }),

  tool({
    name: "compare_commits",
    title: "Comparar ramas o commits",
    kind: "read",
    description: "Compare two branches/tags/SHAs: ahead/behind counts, commits and changed files.",
    input: z.object({
      owner,
      repo,
      base: z.string().min(1),
      head: z.string().min(1).describe("Can be 'otheruser:branch' for forks"),
      include_diff: z.boolean().optional(),
      max_chars: maxChars,
    }),
    run: async (a, gh) => {
      const c = await gh.get<O>("/repos/{owner}/{repo}/compare/{basehead}", {
        pathParams: { ...rp(a), basehead: `${a.base}...${a.head}` },
        query: { per_page: 100 },
      });
      return {
        status: c.status,
        ahead_by: c.ahead_by,
        behind_by: c.behind_by,
        total_commits: c.total_commits,
        commits: c.commits?.map(commitSummary),
        files: c.files?.map((f: O) => fileChange(f, !!a.include_diff)),
        html_url: c.html_url,
      };
    },
  }),

  tool({
    name: "list_tags",
    title: "Listar tags",
    kind: "read",
    description: "List tags of a repository.",
    input: z.object({ owner, repo, page, perPage }),
    run: async (a, gh) => {
      const items = await gh.get<O[]>("/repos/{owner}/{repo}/tags", {
        pathParams: rp(a),
        query: { page: a.page, per_page: a.perPage ?? 100 },
      });
      return items.map((t) => ({ name: t.name, sha: t.commit?.sha }));
    },
  }),

  tool({
    name: "get_tag",
    title: "Detalle de un tag",
    kind: "read",
    description: "Get a tag: the commit it points to and, for annotated tags, its message and tagger.",
    input: z.object({ owner, repo, tag: z.string().min(1) }),
    run: async (a, gh) => {
      const ref = await gh.get<O>("/repos/{owner}/{repo}/git/ref/{ref}", { pathParams: { ...rp(a), ref: `tags/${a.tag}` } });
      if (ref.object?.type !== "tag") return { tag: a.tag, type: "lightweight", commit: ref.object?.sha };
      const t = await gh.get<O>("/repos/{owner}/{repo}/git/tags/{sha}", { pathParams: { ...rp(a), sha: ref.object.sha } });
      return { tag: t.tag, type: "annotated", message: t.message, tagger: t.tagger, target: t.object, verified: t.verification?.verified };
    },
  }),

  tool({
    name: "get_branch_protection",
    title: "Ver protección de rama",
    kind: "read",
    description: "Get the classic branch protection settings of a branch (rulesets: github_api_read on /repos/{owner}/{repo}/rulesets).",
    input: z.object({ owner, repo, branch: z.string().min(1) }),
    run: async (a, gh) =>
      compact(await gh.get("/repos/{owner}/{repo}/branches/{branch}/protection", { pathParams: { ...rp(a), branch: a.branch } })),
  }),

  tool({
    name: "branch_protection_write",
    title: "Cambiar protección de rama",
    kind: "destructive",
    description: `Set ('update') or remove ('delete') classic branch protection. For 'update', 'settings' is the full PUT body, e.g.
{"required_status_checks":{"strict":true,"contexts":["ci"]},"enforce_admins":true,"required_pull_request_reviews":{"required_approving_review_count":1},"restrictions":null}
(all four keys are required; use null to disable one). For rulesets use github_api_write on /repos/{owner}/{repo}/rulesets.`,
    input: z.object({
      owner,
      repo,
      branch: z.string().min(1),
      action: z.enum(["update", "delete"]),
      settings: z.record(z.string(), z.unknown()).optional(),
    }),
    run: async (a, gh) => {
      const pathParams = { ...rp(a), branch: a.branch };
      const path = "/repos/{owner}/{repo}/branches/{branch}/protection";
      if (a.action === "delete") {
        await gh.delete(path, { pathParams });
        return { protection_removed: a.branch };
      }
      if (!a.settings) throw new Error("settings is required for update");
      return compact(await gh.put(path, { pathParams, body: a.settings }));
    },
  }),
];
