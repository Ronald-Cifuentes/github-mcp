// File contents and commits: read files/dirs, create/update/delete files, multi-file commits, trees.
import { z } from "zod";
import { GithubApiError, type GitHub } from "../github/client";
import { maxChars, owner, repo, tool, ToolInputError } from "./define";

type O = Record<string, any>;
const rp = (a: { owner: string; repo: string }) => ({ owner: a.owner, repo: a.repo });

function decodeContent(b64: string): { text?: string; binary: boolean; size: number } {
  const buf = Buffer.from(b64, "base64");
  const head = buf.subarray(0, 8000);
  if (head.includes(0)) return { binary: true, size: buf.length };
  const text = buf.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(buf)) return { binary: true, size: buf.length };
  return { text, binary: false, size: buf.length };
}

const contentsPath = (path: string) =>
  path.replace(/^\/+|\/+$/g, "") ? "/repos/{owner}/{repo}/contents/{path}" : "/repos/{owner}/{repo}/contents";

async function existingSha(gh: GitHub, a: { owner: string; repo: string; path: string; branch?: string }) {
  try {
    const cur = await gh.get<O>(contentsPath(a.path), {
      pathParams: { ...rp(a), path: a.path.replace(/^\/+/, "") },
      query: { ref: a.branch },
    });
    return Array.isArray(cur) ? undefined : (cur.sha as string);
  } catch (e) {
    if (e instanceof GithubApiError && e.status === 404) return undefined;
    throw e;
  }
}

async function defaultBranch(gh: GitHub, a: { owner: string; repo: string }) {
  const r = await gh.get<O>("/repos/{owner}/{repo}", { pathParams: rp(a) });
  return r.default_branch as string;
}

const fileSchema = z.object({
  path: z.string().min(1).describe("Path in the repository, e.g. 'src/index.ts'"),
  content: z.string().describe("File content (UTF-8 text, or base64 when encoding='base64')"),
  encoding: z.enum(["utf-8", "base64"]).optional(),
  mode: z.enum(["100644", "100755"]).optional().describe("100755 for executables"),
});

export const fileTools = [
  tool({
    name: "get_file_contents",
    title: "Leer archivo o carpeta",
    kind: "read",
    description:
      "Read a file (decoded as text; large files fetched raw) or list a directory in a repository. Use ref for a branch, tag or commit SHA.",
    input: z.object({
      owner,
      repo,
      path: z.string().optional().describe("File or directory path; empty for the repository root"),
      ref: z.string().optional().describe("Branch, tag or commit SHA (default branch if omitted)"),
      sha: z.string().optional().describe("Commit SHA (alias of ref)"),
      max_chars: maxChars,
    }),
    run: async (a, gh) => {
      const path = (a.path ?? "").replace(/^\/+/, "");
      const pathParams = { ...rp(a), path };
      const query = { ref: a.sha ?? a.ref };
      const data = await gh.get<O | O[]>(contentsPath(path), { pathParams, query });
      if (Array.isArray(data)) {
        return {
          type: "dir",
          path: path || "/",
          entries: data.map((e) => ({ name: e.name, path: e.path, type: e.type, size: e.type === "file" ? e.size : undefined })),
        };
      }
      if (data.type === "symlink") return { type: "symlink", path: data.path, target: data.target };
      if (data.type === "submodule") return { type: "submodule", path: data.path, url: data.submodule_git_url, sha: data.sha };
      let decoded = data.content ? decodeContent(data.content) : undefined;
      if ((!decoded || (decoded.size === 0 && data.size > 0)) && data.size > 0) {
        const raw = await gh.request<string>("GET", contentsPath(path), {
          pathParams,
          query,
          headers: { Accept: "application/vnd.github.raw+json" },
          format: "base64",
        });
        decoded = decodeContent(raw.data);
      }
      const base = { type: "file", path: data.path, sha: data.sha, size: data.size, html_url: data.html_url };
      if (!decoded || decoded.binary) {
        return { ...base, binary: true, download_url: data.download_url, note: "Binary file: use download_url or github_api_read with format=base64." };
      }
      return { ...base, content: decoded.text };
    },
  }),

  tool({
    name: "create_or_update_file",
    title: "Crear o actualizar archivo",
    kind: "write",
    description:
      "Create or update a single file with a commit. The current blob SHA is looked up automatically when not provided. For several files in one commit use push_files.",
    input: z.object({
      owner,
      repo,
      path: z.string().min(1),
      content: z.string().describe("New file content (UTF-8 text, or base64 when encoding='base64')"),
      message: z.string().min(1).describe("Commit message"),
      branch: z.string().optional().describe("Target branch (default branch if omitted)"),
      sha: z.string().optional().describe("Blob SHA of the file being replaced (auto-detected if omitted)"),
      encoding: z.enum(["utf-8", "base64"]).optional(),
      committer_name: z.string().optional(),
      committer_email: z.string().optional(),
    }),
    run: async (a, gh) => {
      const path = a.path.replace(/^\/+/, "");
      const sha = a.sha ?? (await existingSha(gh, { ...a, path }));
      const content = a.encoding === "base64" ? a.content : Buffer.from(a.content, "utf8").toString("base64");
      const r = await gh.put<O>("/repos/{owner}/{repo}/contents/{path}", {
        pathParams: { ...rp(a), path },
        body: {
          message: a.message,
          content,
          branch: a.branch,
          sha,
          committer: a.committer_name && a.committer_email ? { name: a.committer_name, email: a.committer_email } : undefined,
        },
      });
      return {
        action: sha ? "updated" : "created",
        path: r.content?.path,
        blob_sha: r.content?.sha,
        commit: r.commit?.sha,
        commit_url: r.commit?.html_url,
      };
    },
  }),

  tool({
    name: "delete_file",
    title: "Eliminar archivo",
    kind: "destructive",
    description: "Delete a file with a commit.",
    input: z.object({
      owner,
      repo,
      path: z.string().min(1),
      message: z.string().min(1),
      branch: z.string().optional(),
      sha: z.string().optional().describe("Blob SHA (auto-detected if omitted)"),
    }),
    run: async (a, gh) => {
      const path = a.path.replace(/^\/+/, "");
      const sha = a.sha ?? (await existingSha(gh, { ...a, path }));
      if (!sha) throw new ToolInputError(`File not found: ${path}`);
      const r = await gh.delete<O>("/repos/{owner}/{repo}/contents/{path}", {
        pathParams: { ...rp(a), path },
        body: { message: a.message, sha, branch: a.branch },
      });
      return { deleted: path, commit: r?.commit?.sha, commit_url: r?.commit?.html_url };
    },
  }),

  tool({
    name: "push_files",
    title: "Commit de varios archivos",
    kind: "write",
    description:
      "Create one commit that adds/updates many files and optionally deletes paths, on a branch. Creates the branch (from base_branch or the default branch) if it doesn't exist, and works on empty repositories. Best way to upload a whole project.",
    input: z.object({
      owner,
      repo,
      branch: z.string().min(1),
      message: z.string().min(1),
      files: z.array(fileSchema).default([]),
      delete_paths: z.array(z.string()).optional(),
      base_branch: z.string().optional().describe("Source branch when 'branch' must be created"),
      force: z.boolean().optional().describe("Force-update the branch ref"),
      author_name: z.string().optional(),
      author_email: z.string().optional(),
    }),
    run: async (a, gh) => {
      if (!a.files.length && !a.delete_paths?.length) throw new ToolInputError("Nothing to commit");
      const p = rp(a);
      const files = a.files.map((f) => ({ ...f, path: f.path.replace(/^\/+/, "") }));
      let baseSha: string | undefined;
      let createBranch = false;
      let initializedEmpty = false;

      const getRef = async (branch: string) =>
        (await gh.get<O>("/repos/{owner}/{repo}/git/ref/{ref}", { pathParams: { ...p, ref: `heads/${branch}` } })).object.sha as string;

      try {
        baseSha = await getRef(a.branch);
      } catch (e) {
        if (!(e instanceof GithubApiError)) throw e;
        if (e.status === 409) {
          // Empty repository: the Git Data API needs a first commit. Create it with the contents API.
          const first = files[0];
          if (!first) throw new ToolInputError("Repository is empty: provide at least one file");
          const body = {
            message: a.message,
            content: first.encoding === "base64" ? first.content : Buffer.from(first.content, "utf8").toString("base64"),
          };
          const put = (branch?: string) =>
            gh.put<O>("/repos/{owner}/{repo}/contents/{path}", { pathParams: { ...p, path: first.path }, body: { ...body, branch } });
          let r: O;
          try {
            r = await put(a.branch);
          } catch (err) {
            if (!(err instanceof GithubApiError) || ![404, 422].includes(err.status)) throw err;
            r = await put(undefined); // let GitHub create the default branch, then branch off it
            const def = await defaultBranch(gh, p);
            if (def !== a.branch) createBranch = true;
          }
          baseSha = r.commit.sha;
          initializedEmpty = true;
          if (files.length === 1 && !a.delete_paths?.length && !createBranch) {
            return { branch: a.branch, commit: baseSha, commit_url: r.commit.html_url, files_changed: 1, initialized_empty_repo: true };
          }
        } else if (e.status === 404) {
          const source = a.base_branch ?? (await defaultBranch(gh, p));
          baseSha = await getRef(source);
          createBranch = true;
        } else throw e;
      }

      const baseCommit = await gh.get<O>("/repos/{owner}/{repo}/git/commits/{sha}", { pathParams: { ...p, sha: baseSha! } });
      const tree: O[] = [];
      for (const f of files) {
        if (f.encoding === "base64") {
          const blob = await gh.post<O>("/repos/{owner}/{repo}/git/blobs", { pathParams: p, body: { content: f.content, encoding: "base64" } });
          tree.push({ path: f.path, mode: f.mode ?? "100644", type: "blob", sha: blob.sha });
        } else {
          tree.push({ path: f.path, mode: f.mode ?? "100644", type: "blob", content: f.content });
        }
      }
      for (const d of a.delete_paths ?? []) tree.push({ path: d.replace(/^\/+/, ""), mode: "100644", type: "blob", sha: null });

      const newTree = await gh.post<O>("/repos/{owner}/{repo}/git/trees", {
        pathParams: p,
        body: { base_tree: baseCommit.tree.sha, tree },
      });
      const author = a.author_name && a.author_email ? { name: a.author_name, email: a.author_email } : undefined;
      const commit = await gh.post<O>("/repos/{owner}/{repo}/git/commits", {
        pathParams: p,
        body: { message: a.message, tree: newTree.sha, parents: [baseSha], author },
      });
      if (createBranch) {
        await gh.post("/repos/{owner}/{repo}/git/refs", { pathParams: p, body: { ref: `refs/heads/${a.branch}`, sha: commit.sha } });
      } else {
        await gh.patch("/repos/{owner}/{repo}/git/refs/{ref}", {
          pathParams: { ...p, ref: `heads/${a.branch}` },
          body: { sha: commit.sha, force: a.force ?? false },
        });
      }
      return {
        branch: a.branch,
        commit: commit.sha,
        commit_url: commit.html_url,
        files_changed: files.length,
        deleted: a.delete_paths?.length ?? 0,
        created_branch: createBranch || undefined,
        initialized_empty_repo: initializedEmpty || undefined,
      };
    },
  }),

  tool({
    name: "get_repository_tree",
    title: "Árbol de archivos del repositorio",
    kind: "read",
    description: "List the files of a repository (recursive git tree) at a branch, tag or SHA, optionally filtered by path prefix.",
    input: z.object({
      owner,
      repo,
      tree_sha: z.string().optional().describe("Branch, tag or tree/commit SHA (default branch if omitted)"),
      recursive: z.boolean().optional().describe("Default true"),
      path_filter: z.string().optional().describe("Only entries under this path prefix"),
      max_entries: z.number().int().min(1).max(20000).optional().describe("Default 3000"),
    }),
    run: async (a, gh) => {
      const ref = a.tree_sha ?? (await defaultBranch(gh, rp(a)));
      const t = await gh.get<O>("/repos/{owner}/{repo}/git/trees/{tree_sha}", {
        pathParams: { ...rp(a), tree_sha: ref },
        query: { recursive: a.recursive === false ? undefined : 1 },
      });
      const prefix = a.path_filter?.replace(/^\/+/, "");
      const entries = (t.tree as O[]).filter((e) => !prefix || e.path === prefix || e.path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`));
      const max = a.max_entries ?? 3000;
      return {
        ref,
        sha: t.sha,
        truncated_by_github: t.truncated,
        count: entries.length,
        entries: entries.slice(0, max).map((e) => (e.type === "blob" ? `${e.path} (${e.size}b)` : `${e.path}/`)),
        ...(entries.length > max ? { note: `Showing ${max} of ${entries.length}` } : {}),
      };
    },
  }),
];
