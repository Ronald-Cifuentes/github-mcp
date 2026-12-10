// Tool definition helper: annotations, auth, error handling and output size limits in one place.
import { z } from "zod";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { config } from "../config";
import { GitHub, GithubApiError } from "../github/client";
import { truncateText } from "../github/shape";

export type Kind = "read" | "write" | "destructive";

export interface ToolCtx {
  login?: string;
  githubScopes?: string;
  maxChars: number;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject<z.ZodRawShape>;
  kind: Kind;
  run: (args: any, gh: GitHub, ctx: ToolCtx) => Promise<unknown>;
}

/** Typed helper so `run` receives the inferred argument type. */
export function tool<S extends z.ZodObject<z.ZodRawShape>>(def: {
  name: string;
  title: string;
  description: string;
  input: S;
  kind: Kind;
  run: (args: z.infer<S>, gh: GitHub, ctx: ToolCtx) => Promise<unknown>;
}): ToolDef {
  return def as unknown as ToolDef;
}

// ---- Shared schema fragments ----
export const owner = z.string().min(1).describe("Repository owner (user or organization login)");
export const repo = z.string().min(1).describe("Repository name (without .git)");
export const page = z.number().int().min(1).optional().describe("Page number (1-based)");
export const perPage = z.number().int().min(1).max(100).optional().describe("Results per page (max 100)");
export const maxChars = z
  .number()
  .int()
  .min(1000)
  .max(400000)
  .optional()
  .describe("Max characters of output to return (default 60000)");

export class ToolInputError extends Error {}

function hintFor(e: GithubApiError): string | undefined {
  if (e.status === 404)
    return "Not found, or the token cannot see it (private repo/org without access, an org that hasn't approved this OAuth app, or a scope missing from the «Estándar» preset).";
  if (e.status === 401)
    return "GitHub rejected the token (the authorization was revoked or expired). The user should disconnect and reconnect the connector.";
  if (e.status === 403) {
    const accepted = e.headers.get("x-accepted-oauth-scopes");
    if (e.headers.get("x-ratelimit-remaining") === "0") return "Rate limit exhausted; wait until the reset time.";
    if (accepted)
      return `This endpoint needs one of these OAuth scopes: ${accepted}. If the connection lacks it (e.g. it was authorized with the «Estándar» preset), the user should open ${config.baseUrl || ""}/oauth/forget, then disconnect and reconnect the connector and choose «Control total».`;
    return "Forbidden: missing permission, org OAuth app restrictions, or SAML SSO authorization required.";
  }
  if (e.status === 409) return "Conflict (e.g. empty repository, or a stale SHA).";
  if (e.status === 422) return "Validation failed; check the parameters in the error body.";
  return undefined;
}

export function okResult(value: unknown, max: number) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 1);
  return { content: [{ type: "text" as const, text: truncateText(text ?? "null", max) }] };
}

export function errorResult(message: string, extra?: unknown) {
  const payload = extra === undefined ? message : JSON.stringify({ message, ...((extra as object) ?? {}) }, null, 1);
  return { content: [{ type: "text" as const, text: truncateText(payload, 20000) }], isError: true };
}

function failure(e: unknown) {
  if (e instanceof GithubApiError) return errorResult(e.message, { hint: hintFor(e), ...e.details() });
  if (e instanceof Error) return errorResult(e.message);
  return errorResult(String(e));
}

export function registerTools(server: McpServer, defs: ToolDef[]) {
  const seen = new Set<string>();
  for (const def of defs) {
    if (seen.has(def.name)) throw new Error(`Duplicate tool name: ${def.name}`);
    seen.add(def.name);
    server.registerTool(
      def.name,
      {
        title: def.title,
        description: def.description,
        inputSchema: def.input,
        annotations: {
          title: def.title,
          readOnlyHint: def.kind === "read",
          destructiveHint: def.kind === "destructive",
          idempotentHint: def.kind === "read",
          openWorldHint: true,
        },
      },
      async (args: Record<string, unknown>, ctx: ServerContext) => {
        const auth = ctx.http?.authInfo;
        const token = auth?.extra?.githubToken;
        if (typeof token !== "string" || !token) return errorResult("Not authenticated: no GitHub token for this session.");
        const gh = new GitHub(token);
        const max = typeof args?.max_chars === "number" ? args.max_chars : config.maxOutputChars;
        try {
          const result = await def.run(args, gh, {
            login: auth?.extra?.login as string | undefined,
            githubScopes: auth?.extra?.githubScopes as string | undefined,
            maxChars: max,
          });
          return okResult(result, max);
        } catch (e) {
          return failure(e);
        }
      },
    );
  }
}
