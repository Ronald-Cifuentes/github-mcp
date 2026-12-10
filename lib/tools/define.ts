// Tool definition helper: annotations, auth, error handling and output size limits in one place.
import { z } from "zod";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { config } from "../config";
import { GitHub, GithubApiError } from "../github/client";
import { truncateText } from "../github/shape";

export type Kind = "read" | "write" | "destructive";

export interface LinkedAccount {
  login: string;
  primary: boolean;
  /** True for the account this call acts as. */
  selected: boolean;
  /** Epoch seconds when its GitHub token expires, if GitHub issued an expiring token. */
  expiresAt?: number;
  client: GitHub;
}

export interface ToolCtx {
  /** Login of the account this call acts as ("static" in static-token mode). */
  login?: string;
  githubScopes?: string;
  maxChars: number;
  /** Every GitHub account linked to this connection, primary first. */
  accounts: LinkedAccount[];
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject<z.ZodRawShape>;
  kind: Kind;
  /** The tool covers every linked account itself, so it takes no `account` parameter. */
  allAccounts?: boolean;
  run: (args: any, gh: GitHub, ctx: ToolCtx) => Promise<unknown>;
}

/** Typed helper so `run` receives the inferred argument type. */
export function tool<S extends z.ZodObject<z.ZodRawShape>>(def: {
  name: string;
  title: string;
  description: string;
  input: S;
  kind: Kind;
  allAccounts?: boolean;
  run: (args: z.infer<S>, gh: GitHub, ctx: ToolCtx) => Promise<unknown>;
}): ToolDef {
  return def as unknown as ToolDef;
}

// ---- Shared schema fragments ----
export const owner = z.string().min(1).describe("Repository owner (user or organization login)");
export const repo = z.string().min(1).describe("Repository name (without .git)");
export const page = z.number().int().min(1).optional().describe("Page number (1-based)");
export const perPage = z.number().int().min(1).max(100).optional().describe("Results per page (max 100)");
// Claude keeps tool results up to ~150,000 characters (claude.ai and Desktop); stay below that.
export const MAX_RESULT_CHARS = 140000;
export const maxChars = z
  .number()
  .int()
  .min(1000)
  .max(MAX_RESULT_CHARS)
  .optional()
  .describe(`Max characters of output to return (default 60000, max ${MAX_RESULT_CHARS})`);
/** Added to every tool except those marked allAccounts. */
export const accountParam = z
  .string()
  .min(1)
  .max(100)
  .regex(/^@?[A-Za-z0-9][A-Za-z0-9_-]*$/, "A GitHub login")
  .optional()
  .describe("GitHub login of the linked account to act as (see list_accounts). Default: the primary account");

export class ToolInputError extends Error {}

function hintFor(e: GithubApiError): string | undefined {
  if (e.status === 404)
    return "Not found, or the token cannot see it (private repo/org without access, an org that hasn't approved this OAuth app, or a scope missing from the «Estándar» preset).";
  if (e.status === 401)
    return "GitHub rejected the token: it expired, was just renewed, or the authorization was revoked. Retry once; if it fails again, the user should reconnect the connector.";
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

/** GitHub accounts of this connection from the verified token, primary first. */
function linkedAccounts(extra: Record<string, unknown> | undefined): { login: string; token: string; expiresAt?: number }[] {
  const list = Array.isArray(extra?.accounts)
    ? (extra.accounts as { login?: unknown; token?: unknown; expiresAt?: unknown }[]).flatMap((a) =>
        a && typeof a.login === "string" && typeof a.token === "string" && a.token
          ? [{ login: a.login, token: a.token, expiresAt: typeof a.expiresAt === "number" ? a.expiresAt : undefined }]
          : [],
      )
    : [];
  if (list.length) return list;
  const token = extra?.githubToken;
  return typeof token === "string" && token ? [{ login: typeof extra?.login === "string" ? extra.login : "", token }] : [];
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
        inputSchema: def.allAccounts ? def.input : def.input.extend({ account: accountParam }),
        annotations: {
          title: def.title,
          readOnlyHint: def.kind === "read",
          destructiveHint: def.kind !== "read",
          idempotentHint: def.kind === "read",
          openWorldHint: true,
        },
      },
      async (args: Record<string, unknown>, ctx: ServerContext) => {
        const linked = linkedAccounts(ctx.http?.authInfo?.extra);
        if (!linked.length) return errorResult("Not authenticated: no GitHub token for this session.");
        const { account, ...rest } = args ?? {};
        const wanted = typeof account === "string" ? account.trim().replace(/^@/, "").toLowerCase() : "";
        const selected = wanted ? linked.findIndex((a) => a.login.toLowerCase() === wanted) : 0;
        if (selected < 0) {
          return errorResult(
            `The GitHub account "${wanted}" is not linked to this connection. Linked accounts: ${linked.map((a) => a.login).join(", ")}. ` +
              "To link another account, the user reconnects the connector and ticks «Conectar varias cuentas de GitHub» on the permissions page.",
          );
        }
        const accounts: LinkedAccount[] = linked.map((a, i) => ({
          login: a.login,
          primary: i === 0,
          selected: i === selected,
          expiresAt: a.expiresAt,
          client: new GitHub(a.token),
        }));
        const max = typeof rest.max_chars === "number" ? rest.max_chars : config.maxOutputChars;
        try {
          const result = await def.run(rest, accounts[selected].client, {
            login: accounts[selected].login,
            githubScopes: selected === 0 ? (ctx.http?.authInfo?.extra?.githubScopes as string | undefined) : undefined,
            maxChars: max,
            accounts,
          });
          return okResult(result, max);
        } catch (e) {
          return failure(e);
        }
      },
    );
  }
}
