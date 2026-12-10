// Releases and release assets.
import { z } from "zod";
import { clip } from "../github/shape";
import { owner, page, perPage, repo, tool, ToolInputError } from "./define";

type O = Record<string, any>;
const rp = (a: { owner: string; repo: string }) => ({ owner: a.owner, repo: a.repo });

const release = (r: O, bodyChars = 6000) => ({
  id: r.id,
  tag_name: r.tag_name,
  name: r.name,
  draft: r.draft,
  prerelease: r.prerelease,
  target_commitish: r.target_commitish,
  author: r.author?.login,
  created_at: r.created_at,
  published_at: r.published_at,
  body: bodyChars ? clip(r.body, bodyChars) : undefined,
  assets: r.assets?.map((x: O) => ({ id: x.id, name: x.name, size: x.size, download_count: x.download_count, browser_download_url: x.browser_download_url })),
  html_url: r.html_url,
});

export const releaseTools = [
  tool({
    name: "list_releases",
    title: "Listar releases",
    kind: "read",
    description: "List releases of a repository (drafts included when you have push access).",
    input: z.object({ owner, repo, page, perPage }),
    run: async (a, gh) =>
      (await gh.get<O[]>("/repos/{owner}/{repo}/releases", { pathParams: rp(a), query: { page: a.page, per_page: a.perPage ?? 30 } })).map((r) =>
        release(r, 0),
      ),
  }),

  tool({
    name: "get_latest_release",
    title: "Última release",
    kind: "read",
    description: "Get the latest published (non-draft, non-prerelease) release.",
    input: z.object({ owner, repo }),
    run: async (a, gh) => release(await gh.get<O>("/repos/{owner}/{repo}/releases/latest", { pathParams: rp(a) })),
  }),

  tool({
    name: "get_release_by_tag",
    title: "Release por tag",
    kind: "read",
    description: "Get a release by its tag name.",
    input: z.object({ owner, repo, tag: z.string().min(1) }),
    run: async (a, gh) => release(await gh.get<O>("/repos/{owner}/{repo}/releases/tags/{tag}", { pathParams: { ...rp(a), tag: a.tag } })),
  }),

  tool({
    name: "release_write",
    title: "Crear/editar/borrar release",
    kind: "destructive",
    description:
      "Create a release (creates the tag if missing), update or delete one (release_id), or generate release notes text ('generate_notes').",
    input: z.object({
      method: z.enum(["create", "update", "delete", "generate_notes"]),
      owner,
      repo,
      release_id: z.number().int().optional(),
      tag_name: z.string().optional(),
      target_commitish: z.string().optional(),
      name: z.string().optional(),
      body: z.string().optional(),
      draft: z.boolean().optional(),
      prerelease: z.boolean().optional(),
      generate_release_notes: z.boolean().optional(),
      make_latest: z.enum(["true", "false", "legacy"]).optional(),
      previous_tag_name: z.string().optional(),
      discussion_category_name: z.string().optional(),
    }),
    run: async (a, gh) => {
      const base = rp(a);
      const fields = {
        tag_name: a.tag_name,
        target_commitish: a.target_commitish,
        name: a.name,
        body: a.body,
        draft: a.draft,
        prerelease: a.prerelease,
        make_latest: a.make_latest,
        discussion_category_name: a.discussion_category_name,
      };
      if (a.method === "create") {
        if (!a.tag_name) throw new ToolInputError("tag_name is required");
        return release(await gh.post<O>("/repos/{owner}/{repo}/releases", { pathParams: base, body: { ...fields, generate_release_notes: a.generate_release_notes } }));
      }
      if (a.method === "generate_notes") {
        if (!a.tag_name) throw new ToolInputError("tag_name is required");
        return gh.post("/repos/{owner}/{repo}/releases/generate-notes", {
          pathParams: base,
          body: { tag_name: a.tag_name, target_commitish: a.target_commitish, previous_tag_name: a.previous_tag_name },
        });
      }
      if (!a.release_id) throw new ToolInputError("release_id is required");
      const pathParams = { ...base, release_id: a.release_id };
      if (a.method === "delete") {
        await gh.delete("/repos/{owner}/{repo}/releases/{release_id}", { pathParams });
        return { deleted_release: a.release_id };
      }
      return release(await gh.patch<O>("/repos/{owner}/{repo}/releases/{release_id}", { pathParams, body: fields }));
    },
  }),

  tool({
    name: "upload_release_asset",
    title: "Subir archivo a una release",
    kind: "write",
    description: "Upload a file as a release asset. Provide text in 'content' or binary data in 'content_base64'.",
    input: z.object({
      owner,
      repo,
      release_id: z.number().int(),
      name: z.string().min(1).describe("Asset file name"),
      label: z.string().optional(),
      content: z.string().optional(),
      content_base64: z.string().optional(),
      content_type: z.string().optional().describe("MIME type (default application/octet-stream)"),
    }),
    run: async (a, gh) => {
      if ((a.content === undefined) === (a.content_base64 === undefined)) throw new ToolInputError("Provide exactly one of content or content_base64");
      const bytes = a.content_base64 !== undefined ? Buffer.from(a.content_base64, "base64") : Buffer.from(a.content!, "utf8");
      const r = await gh.post<O>("/repos/{owner}/{repo}/releases/{release_id}/assets", {
        uploads: true,
        pathParams: { ...rp(a), release_id: a.release_id },
        query: { name: a.name, label: a.label },
        rawBody: new Uint8Array(bytes),
        headers: { "Content-Type": a.content_type ?? "application/octet-stream" },
      });
      return { id: r.id, name: r.name, size: r.size, state: r.state, browser_download_url: r.browser_download_url };
    },
  }),
];
