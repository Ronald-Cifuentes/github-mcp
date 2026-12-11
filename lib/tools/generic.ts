// Universal tools: any REST endpoint, any GraphQL operation, plus endpoint discovery.
// Together they guarantee coverage of everything the GitHub API allows for the user.
import { z } from "zod";
import { endpointDetails, searchEndpoints } from "../catalog/search";
import type { HttpMethod, ResponseFormat } from "../github/client";
import { compact, pickFields } from "../github/shape";
import { maxChars, tool, ToolInputError } from "./define";
import { Kind, parse, type OperationDefinitionNode } from "graphql";

const pathSchema = z
  .string()
  .min(1)
  .describe(
    "REST path, either templated ('/repos/{owner}/{repo}/issues' + path_params) or literal ('/repos/octo/hello/issues'). Full https://api.github.com or https://uploads.github.com URLs are also accepted.",
  );
const pathParams = z
  .record(z.string(), z.union([z.string(), z.number()]))
  .optional()
  .describe("Values for {placeholders} in path, e.g. {owner:'octo', repo:'hello'}");
const query = z.record(z.string(), z.unknown()).optional().describe("Query-string parameters");
const headers = z
  .record(z.string(), z.string())
  .optional()
  .describe("Extra request headers, e.g. {Accept:'application/vnd.github.diff'} or {Accept:'application/vnd.github.raw+json'}");
const fields = z
  .array(z.string())
  .optional()
  .describe("Keep only these fields (dot paths allowed, e.g. ['name','owner.login']) to save context");
const raw = z.boolean().optional().describe("Return the full payload (by default API URL fields and user objects are compacted)");
const format = z
  .enum(["auto", "json", "text", "base64"])
  .optional()
  .describe("Response decoding. 'auto' = JSON/text, binary as base64");

function shape(data: unknown, opts: { raw?: boolean; fields?: string[] }) {
  let out = opts.raw ? data : compact(data);
  if (opts.fields?.length) out = pickFields(out, opts.fields);
  return out;
}

function nextLink(headers: Headers): string | undefined {
  return headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
}

/**
 * Operation types (query, mutation, subscription) of a GraphQL document, read with the reference parser so that
 * commas, comments, strings and block strings are handled exactly as GitHub's server handles them. A regular
 * expression is not enough: `,mutation { … }` is a valid mutation (commas are insignificant in GraphQL).
 */
function operationTypes(document: string): Set<string> {
  let parsed;
  try {
    parsed = parse(document, { noLocation: true, maxTokens: 50_000 });
  } catch (e) {
    throw new ToolInputError(`Invalid GraphQL document: ${(e as Error).message}`);
  }
  return new Set(
    parsed.definitions.filter((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION).map((d) => d.operation),
  );
}

export const genericTools = [
  tool({
    name: "github_api_read",
    title: "API GitHub: leer (GET)",
    kind: "read",
    description: `Reads any endpoint of the GitHub REST API with GET/HEAD (docs: https://docs.github.com/rest), for data the specialized tools don't cover.
github_find_endpoints and github_endpoint_details locate endpoints and their parameters.
Supports automatic pagination (paginate=true), field selection (fields) and raw/diff/text formats via headers/format.`,
    input: z.object({
      path: pathSchema,
      method: z.enum(["GET", "HEAD"]).optional().describe("Default GET"),
      path_params: pathParams,
      query,
      headers,
      paginate: z.boolean().optional().describe("Follow pagination and merge pages (GET lists only)"),
      max_items: z.number().int().min(1).max(5000).optional().describe("Item cap when paginating (default 300)"),
      fields,
      raw,
      format,
      max_chars: maxChars,
    }),
    run: async (a, gh) => {
      const method = (a.method ?? "GET") as HttpMethod;
      if (a.paginate && method === "GET") {
        const { items, extra, truncated } = await gh.paginate(
          a.path,
          { pathParams: a.path_params as Record<string, string | number>, query: a.query, headers: a.headers },
          a.max_items ?? 300,
        );
        return { ...extra, count: items.length, truncated, items: shape(items, a) };
      }
      const res = await gh.request(method, a.path, {
        pathParams: a.path_params as Record<string, string | number>,
        query: a.query,
        headers: a.headers,
        format: a.format as ResponseFormat | undefined,
      });
      if (method === "HEAD") return { status: res.status, headers: Object.fromEntries(res.headers.entries()) };
      const next = nextLink(res.headers);
      const data = shape(res.data, a);
      return next ? { data, next_page_url: next } : data;
    },
  }),

  tool({
    name: "github_api_write",
    title: "API GitHub: escribir (POST/PUT/PATCH/DELETE)",
    kind: "destructive",
    description: `Calls any mutating endpoint of the GitHub REST API (docs: https://docs.github.com/rest) with POST, PUT, PATCH or DELETE:
repository settings, collaborators, teams, org admin, rulesets, environments, packages, codespaces, deployments, reactions, etc.
github_find_endpoints and github_endpoint_details locate the endpoint and its body fields. Secrets go through secrets_write (values must be
encrypted) and multi-file commits through push_files.
Set uploads=true (or pass an uploads.github.com URL) for release asset uploads with body_base64.`,
    input: z.object({
      method: z.enum(["POST", "PUT", "PATCH", "DELETE"]),
      path: pathSchema,
      path_params: pathParams,
      query,
      body: z
        .union([z.record(z.string(), z.unknown()), z.array(z.unknown()), z.string()])
        .optional()
        .describe("JSON request body"),
      body_base64: z.string().optional().describe("Binary body as base64 (sent as-is; set Content-Type in headers)"),
      uploads: z.boolean().optional().describe("Send to uploads.github.com"),
      headers,
      fields,
      raw,
      max_chars: maxChars,
    }),
    run: async (a, gh) => {
      if (a.body !== undefined && a.body_base64) throw new ToolInputError("Use either body or body_base64, not both");
      const res = await gh.request(a.method as HttpMethod, a.path, {
        pathParams: a.path_params as Record<string, string | number>,
        query: a.query,
        body: a.body,
        rawBody: a.body_base64 ? new Uint8Array(Buffer.from(a.body_base64, "base64")) : undefined,
        headers: a.headers,
        uploads: a.uploads,
      });
      return { status: res.status, data: shape(res.data, a) };
    },
  }),

  tool({
    name: "github_graphql_query",
    title: "GraphQL GitHub: consulta",
    kind: "read",
    description: `Runs a read-only query against the GitHub GraphQL API (docs: https://docs.github.com/graphql): Projects v2, discussions, sponsors, complex cross-object reads, etc.
Mutations are rejected here; use github_graphql_mutation.`,
    input: z.object({
      query: z.string().min(1).describe("GraphQL query document"),
      variables: z.record(z.string(), z.unknown()).optional(),
      max_chars: maxChars,
    }),
    run: async (a, gh) => {
      if ([...operationTypes(a.query)].some((op) => op !== "query")) {
        throw new ToolInputError("This document contains a mutation (or subscription); use github_graphql_mutation.");
      }
      return gh.graphql(a.query, a.variables ?? {});
    },
  }),

  tool({
    name: "github_graphql_mutation",
    title: "GraphQL GitHub: mutación",
    kind: "destructive",
    description: "Runs a mutation against the GitHub GraphQL API (docs: https://docs.github.com/graphql), e.g. Projects v2 items/fields, discussions, marking PRs ready/draft, enabling auto-merge.",
    input: z.object({
      query: z.string().min(1).describe("GraphQL mutation document"),
      variables: z.record(z.string(), z.unknown()).optional(),
      max_chars: maxChars,
    }),
    run: async (a, gh) => {
      if (!operationTypes(a.query).has("mutation")) throw new ToolInputError("No mutation found; use github_graphql_query for reads.");
      return gh.graphql(a.query, a.variables ?? {});
    },
  }),

  tool({
    name: "github_find_endpoints",
    title: "Buscar endpoints de la API",
    kind: "read",
    description: `Search the catalog of all ~1300 GitHub REST API operations (from GitHub's official OpenAPI description) by keywords,
e.g. "create repository secret", "branch protection", "add collaborator", "org members". Returns method, path and summary.`,
    input: z.object({
      query: z.string().min(1),
      method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional(),
      limit: z.number().int().min(1).max(50).optional(),
      include_deprecated: z.boolean().optional(),
    }),
    run: async (a) => searchEndpoints(a.query, { method: a.method, limit: a.limit, includeDeprecated: a.include_deprecated }),
  }),

  tool({
    name: "github_endpoint_details",
    title: "Detalle de un endpoint",
    kind: "read",
    description: "Show parameters and body fields of a REST operation, by operation_id (e.g. 'repos/update') or 'METHOD /path'.",
    input: z.object({
      operation: z.string().min(1).describe("operation_id or 'METHOD /path'"),
    }),
    run: async (a) => {
      const details = await endpointDetails(a.operation);
      if (!details) throw new ToolInputError(`Operation not found: ${a.operation}. Use github_find_endpoints.`);
      return details;
    },
  }),
];
