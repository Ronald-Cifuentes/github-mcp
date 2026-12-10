// Pull requests: list, read (diff/status/files/reviews), create, update, merge, reviews, replies.
import { z } from "zod";
import { clip, compact, pullSummary } from "../github/shape";
import { scopedQuery } from "./issues";
import { currentLogin } from "./context";
import { maxChars, owner, page, perPage, repo, tool, ToolInputError } from "./define";

type O = Record<string, any>;
const rp = (a: { owner: string; repo: string }) => ({ owner: a.owner, repo: a.repo });
const pullNumber = z.number().int().min(1).describe("Pull request number");

const reviewComment = z.object({
  path: z.string(),
  body: z.string(),
  line: z.number().int().optional().describe("Line in the diff's new/old file (see side)"),
  side: z.enum(["LEFT", "RIGHT"]).optional(),
  start_line: z.number().int().optional(),
  start_side: z.enum(["LEFT", "RIGHT"]).optional(),
  subject_type: z.enum(["line", "file"]).optional(),
});

export const pullTools = [
  tool({
    name: "list_pull_requests",
    title: "Listar pull requests",
    kind: "read",
    description: "List pull requests of a repository.",
    input: z.object({
      owner,
      repo,
      state: z.enum(["open", "closed", "all"]).optional(),
      head: z.string().optional().describe("Filter by head 'user:branch'"),
      base: z.string().optional(),
      sort: z.enum(["created", "updated", "popularity", "long-running"]).optional(),
      direction: z.enum(["asc", "desc"]).optional(),
      page,
      perPage,
    }),
    run: async (a, gh) => {
      const items = await gh.get<O[]>("/repos/{owner}/{repo}/pulls", {
        pathParams: rp(a),
        query: { state: a.state, head: a.head, base: a.base, sort: a.sort, direction: a.direction, page: a.page, per_page: a.perPage ?? 30 },
      });
      return items.map((p) => pullSummary(p, 200));
    },
  }),

  tool({
    name: "pull_request_read",
    title: "Leer pull request",
    kind: "read",
    description:
      "Read a pull request. method: 'get' (details), 'get_diff' (unified diff), 'get_status' (CI checks and statuses of the head commit), 'get_files', 'get_review_comments' (inline), 'get_reviews', 'get_comments' (conversation).",
    input: z.object({
      owner,
      repo,
      pullNumber,
      method: z
        .enum(["get", "get_diff", "get_status", "get_files", "get_review_comments", "get_reviews", "get_comments"])
        .default("get"),
      page,
      perPage,
      max_chars: maxChars,
    }),
    run: async (a, gh) => {
      const pathParams = { ...rp(a), pull_number: a.pullNumber };
      const query = { page: a.page, per_page: a.perPage ?? 100 };
      switch (a.method) {
        case "get": {
          const p = await gh.get<O>("/repos/{owner}/{repo}/pulls/{pull_number}", { pathParams });
          return {
            ...pullSummary(p, 100000),
            head_sha: p.head?.sha,
            head_repo: p.head?.repo?.full_name,
            mergeable: p.mergeable,
            mergeable_state: p.mergeable_state,
            merged_by: p.merged_by?.login,
            commits: p.commits,
            additions: p.additions,
            deletions: p.deletions,
            changed_files: p.changed_files,
            maintainer_can_modify: p.maintainer_can_modify,
            auto_merge: p.auto_merge ? { method: p.auto_merge.merge_method } : undefined,
            node_id: p.node_id,
          };
        }
        case "get_diff":
          return (
            await gh.request<string>("GET", "/repos/{owner}/{repo}/pulls/{pull_number}", {
              pathParams,
              headers: { Accept: "application/vnd.github.diff" },
              format: "text",
            })
          ).data;
        case "get_status": {
          const p = await gh.get<O>("/repos/{owner}/{repo}/pulls/{pull_number}", { pathParams });
          const sha = p.head.sha;
          const [status, checks] = await Promise.all([
            gh.get<O>("/repos/{owner}/{repo}/commits/{ref}/status", { pathParams: { ...rp(a), ref: sha } }),
            gh.get<O>("/repos/{owner}/{repo}/commits/{ref}/check-runs", { pathParams: { ...rp(a), ref: sha }, query: { per_page: 100 } }),
          ]);
          return {
            head_sha: sha,
            combined_state: status.state,
            statuses: status.statuses?.map((s: O) => ({ context: s.context, state: s.state, description: s.description, target_url: s.target_url })),
            check_runs: checks.check_runs?.map((c: O) => ({ id: c.id, name: c.name, status: c.status, conclusion: c.conclusion, html_url: c.html_url })),
          };
        }
        case "get_files":
          return (await gh.get<O[]>("/repos/{owner}/{repo}/pulls/{pull_number}/files", { pathParams, query })).map((f) => ({
            filename: f.filename,
            status: f.status,
            additions: f.additions,
            deletions: f.deletions,
            patch: clip(f.patch, 4000),
          }));
        case "get_review_comments":
          return (await gh.get<O[]>("/repos/{owner}/{repo}/pulls/{pull_number}/comments", { pathParams, query })).map((c) => ({
            id: c.id,
            user: c.user?.login,
            path: c.path,
            line: c.line ?? c.original_line,
            side: c.side,
            in_reply_to_id: c.in_reply_to_id,
            body: c.body,
            created_at: c.created_at,
            html_url: c.html_url,
          }));
        case "get_reviews":
          return (await gh.get<O[]>("/repos/{owner}/{repo}/pulls/{pull_number}/reviews", { pathParams, query })).map((r) => ({
            id: r.id,
            user: r.user?.login,
            state: r.state,
            body: r.body || undefined,
            submitted_at: r.submitted_at,
          }));
        case "get_comments":
          return (await gh.get<O[]>("/repos/{owner}/{repo}/issues/{issue_number}/comments", { pathParams: { ...rp(a), issue_number: a.pullNumber }, query })).map(
            (c) => ({ id: c.id, user: c.user?.login, created_at: c.created_at, body: c.body, html_url: c.html_url }),
          );
      }
    },
  }),

  tool({
    name: "create_pull_request",
    title: "Crear pull request",
    kind: "write",
    description: "Open a pull request from head into base, optionally as draft and requesting reviewers.",
    input: z.object({
      owner,
      repo,
      title: z.string().min(1),
      head: z.string().min(1).describe("Branch with the changes ('user:branch' for forks)"),
      base: z.string().min(1).describe("Target branch"),
      body: z.string().optional(),
      draft: z.boolean().optional(),
      maintainer_can_modify: z.boolean().optional(),
      reviewers: z.array(z.string()).optional(),
      team_reviewers: z.array(z.string()).optional(),
    }),
    run: async (a, gh) => {
      const p = await gh.post<O>("/repos/{owner}/{repo}/pulls", {
        pathParams: rp(a),
        body: { title: a.title, head: a.head, base: a.base, body: a.body, draft: a.draft, maintainer_can_modify: a.maintainer_can_modify },
      });
      if (a.reviewers?.length || a.team_reviewers?.length) {
        await gh.post("/repos/{owner}/{repo}/pulls/{pull_number}/requested_reviewers", {
          pathParams: { ...rp(a), pull_number: p.number },
          body: { reviewers: a.reviewers, team_reviewers: a.team_reviewers },
        });
      }
      return pullSummary(p, 0);
    },
  }),

  tool({
    name: "update_pull_request",
    title: "Editar pull request",
    kind: "write",
    description: "Update a pull request: title, body, state (open/closed), base, draft/ready, maintainer edits, and request reviewers.",
    input: z.object({
      owner,
      repo,
      pullNumber,
      title: z.string().optional(),
      body: z.string().optional(),
      state: z.enum(["open", "closed"]).optional(),
      base: z.string().optional(),
      maintainer_can_modify: z.boolean().optional(),
      draft: z.boolean().optional().describe("true = convert to draft, false = mark ready for review"),
      reviewers: z.array(z.string()).optional(),
      team_reviewers: z.array(z.string()).optional(),
    }),
    run: async (a, gh) => {
      const pathParams = { ...rp(a), pull_number: a.pullNumber };
      const patch = { title: a.title, body: a.body, state: a.state, base: a.base, maintainer_can_modify: a.maintainer_can_modify };
      let p: O = Object.values(patch).some((v) => v !== undefined)
        ? await gh.patch<O>("/repos/{owner}/{repo}/pulls/{pull_number}", { pathParams, body: patch })
        : await gh.get<O>("/repos/{owner}/{repo}/pulls/{pull_number}", { pathParams });
      if (a.draft !== undefined && a.draft !== p.draft) {
        const mutation = a.draft
          ? "mutation($id:ID!){convertPullRequestToDraft(input:{pullRequestId:$id}){pullRequest{isDraft}}}"
          : "mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{isDraft}}}";
        await gh.graphql(mutation, { id: p.node_id });
        p = { ...p, draft: a.draft };
      }
      if (a.reviewers?.length || a.team_reviewers?.length) {
        await gh.post("/repos/{owner}/{repo}/pulls/{pull_number}/requested_reviewers", {
          pathParams,
          body: { reviewers: a.reviewers, team_reviewers: a.team_reviewers },
        });
      }
      return pullSummary(p, 0);
    },
  }),

  tool({
    name: "merge_pull_request",
    title: "Fusionar pull request",
    kind: "destructive",
    description: "Merge a pull request (merge, squash or rebase).",
    input: z.object({
      owner,
      repo,
      pullNumber,
      merge_method: z.enum(["merge", "squash", "rebase"]).optional(),
      commit_title: z.string().optional(),
      commit_message: z.string().optional(),
      sha: z.string().optional().describe("Expected head SHA (safety check)"),
    }),
    run: async (a, gh) =>
      gh.put("/repos/{owner}/{repo}/pulls/{pull_number}/merge", {
        pathParams: { ...rp(a), pull_number: a.pullNumber },
        body: { merge_method: a.merge_method, commit_title: a.commit_title, commit_message: a.commit_message, sha: a.sha },
      }),
  }),

  tool({
    name: "update_pull_request_branch",
    title: "Actualizar rama del PR",
    kind: "write",
    description: "Update the PR branch with the latest changes from its base branch (merge base into head).",
    input: z.object({ owner, repo, pullNumber, expectedHeadSha: z.string().optional() }),
    run: async (a, gh) =>
      gh.put("/repos/{owner}/{repo}/pulls/{pull_number}/update-branch", {
        pathParams: { ...rp(a), pull_number: a.pullNumber },
        body: { expected_head_sha: a.expectedHeadSha },
      }),
  }),

  tool({
    name: "search_pull_requests",
    title: "Buscar pull requests",
    kind: "read",
    description: "Search pull requests with GitHub search syntax (is:pr is added automatically; owner/repo narrow the scope).",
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
        query: { q: scopedQuery(a.query, "is:pr", a.owner, a.repo), sort: a.sort, order: a.order, page: a.page, per_page: a.perPage ?? 30 },
      });
      return {
        total_count: r.total_count,
        items: r.items.map((i: O) => ({
          repo: i.repository_url?.split("/").slice(-2).join("/"),
          number: i.number,
          title: i.title,
          state: i.state,
          draft: i.draft,
          user: i.user?.login,
          updated_at: i.updated_at,
          html_url: i.html_url,
        })),
      };
    },
  }),

  tool({
    name: "pull_request_review_write",
    title: "Revisar pull request",
    kind: "write",
    description: `Create a review (method 'create': event APPROVE / REQUEST_CHANGES / COMMENT with optional inline comments;
omit event to leave it PENDING), submit your pending review ('submit_pending' with event) or delete it ('delete_pending').`,
    input: z.object({
      method: z.enum(["create", "submit_pending", "delete_pending"]),
      owner,
      repo,
      pullNumber,
      body: z.string().optional(),
      event: z.enum(["APPROVE", "REQUEST_CHANGES", "COMMENT"]).optional(),
      commitID: z.string().optional(),
      comments: z.array(reviewComment).optional(),
    }),
    run: async (a, gh, ctx) => {
      const pathParams = { ...rp(a), pull_number: a.pullNumber };
      if (a.method === "create") {
        const r = await gh.post<O>("/repos/{owner}/{repo}/pulls/{pull_number}/reviews", {
          pathParams,
          body: { body: a.body, event: a.event, commit_id: a.commitID, comments: a.comments },
        });
        return { id: r.id, state: r.state, html_url: r.html_url };
      }
      const me = (await currentLogin(gh, ctx)).toLowerCase();
      const reviews = await gh.get<O[]>("/repos/{owner}/{repo}/pulls/{pull_number}/reviews", { pathParams, query: { per_page: 100 } });
      const pending = reviews.find((r) => r.state === "PENDING" && r.user?.login?.toLowerCase() === me);
      if (!pending) throw new ToolInputError("You have no pending review on this pull request");
      if (a.method === "delete_pending") {
        await gh.delete("/repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}", { pathParams: { ...pathParams, review_id: pending.id } });
        return { deleted_review: pending.id };
      }
      if (!a.event) throw new ToolInputError("event is required to submit a review");
      const r = await gh.post<O>("/repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}/events", {
        pathParams: { ...pathParams, review_id: pending.id },
        body: { body: a.body, event: a.event },
      });
      return { id: r.id, state: r.state, html_url: r.html_url };
    },
  }),

  tool({
    name: "add_reply_to_pull_request_comment",
    title: "Responder comentario de revisión",
    kind: "write",
    description: "Reply to an inline review comment on a pull request.",
    input: z.object({ owner, repo, pullNumber, commentId: z.number().int(), body: z.string().min(1) }),
    run: async (a, gh) =>
      compact(
        await gh.post("/repos/{owner}/{repo}/pulls/{pull_number}/comments/{comment_id}/replies", {
          pathParams: { ...rp(a), pull_number: a.pullNumber, comment_id: a.commentId },
          body: { body: a.body },
        }),
      ),
  }),
];
