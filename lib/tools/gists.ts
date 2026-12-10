// Gists.
import { z } from "zod";
import { clip } from "../github/shape";
import { page, perPage, tool, ToolInputError } from "./define";

type O = Record<string, any>;

const gistSummary = (g: O) => ({
  id: g.id,
  description: g.description,
  public: g.public,
  files: Object.keys(g.files ?? {}),
  updated_at: g.updated_at,
  html_url: g.html_url,
});

export const gistTools = [
  tool({
    name: "list_gists",
    title: "Listar gists",
    kind: "read",
    description: "List your gists, or another user's public gists.",
    input: z.object({ username: z.string().optional(), since: z.string().optional(), page, perPage }),
    run: async (a, gh) => {
      const query = { since: a.since, page: a.page, per_page: a.perPage ?? 30 };
      const items = a.username
        ? await gh.get<O[]>("/users/{username}/gists", { pathParams: { username: a.username }, query })
        : await gh.get<O[]>("/gists", { query });
      return items.map(gistSummary);
    },
  }),

  tool({
    name: "get_gist",
    title: "Leer gist",
    kind: "read",
    description: "Get a gist with the content of its files.",
    input: z.object({ gist_id: z.string().min(1) }),
    run: async (a, gh) => {
      const g = await gh.get<O>("/gists/{gist_id}", { pathParams: { gist_id: a.gist_id } });
      return {
        ...gistSummary(g),
        files: (Object.values(g.files ?? {}) as O[]).map((f) => ({ filename: f.filename, language: f.language, size: f.size, truncated: f.truncated, content: clip(f.content, 50000) })),
      };
    },
  }),

  tool({
    name: "create_gist",
    title: "Crear gist",
    kind: "write",
    description: "Create a gist with one or more files (secret by default).",
    input: z.object({
      description: z.string().optional(),
      public: z.boolean().optional().describe("Default false (secret gist)"),
      filename: z.string().optional().describe("Single-file shortcut"),
      content: z.string().optional().describe("Single-file shortcut"),
      files: z.record(z.string(), z.string()).optional().describe("Map of filename → content"),
    }),
    run: async (a, gh) => {
      const files: Record<string, { content: string }> = {};
      if (a.filename && a.content !== undefined) files[a.filename] = { content: a.content };
      for (const [name, content] of Object.entries(a.files ?? {})) files[name] = { content };
      if (!Object.keys(files).length) throw new ToolInputError("Provide filename+content or files");
      return gistSummary(await gh.post<O>("/gists", { body: { description: a.description, public: a.public ?? false, files } }));
    },
  }),

  tool({
    name: "update_gist",
    title: "Editar gist",
    kind: "write",
    description: "Update a gist: description and files (map filename → new content; null deletes the file; use rename for renaming).",
    input: z.object({
      gist_id: z.string().min(1),
      description: z.string().optional(),
      files: z.record(z.string(), z.string().nullable()).optional(),
      rename: z.record(z.string(), z.string()).optional().describe("Map old filename → new filename"),
    }),
    run: async (a, gh) => {
      const files: Record<string, unknown> = {};
      for (const [name, content] of Object.entries(a.files ?? {})) files[name] = content === null ? null : { content };
      for (const [from, to] of Object.entries(a.rename ?? {})) files[from] = { ...((files[from] as O) ?? {}), filename: to };
      return gistSummary(await gh.patch<O>("/gists/{gist_id}", { pathParams: { gist_id: a.gist_id }, body: { description: a.description, files } }));
    },
  }),

  tool({
    name: "delete_gist",
    title: "Eliminar gist",
    kind: "destructive",
    description: "Delete a gist.",
    input: z.object({ gist_id: z.string().min(1) }),
    run: async (a, gh) => {
      await gh.delete("/gists/{gist_id}", { pathParams: { gist_id: a.gist_id } });
      return { deleted_gist: a.gist_id };
    },
  }),
];
