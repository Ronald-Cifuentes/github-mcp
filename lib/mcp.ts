// MCP endpoint: Streamable HTTP (mcp-handler) protected by OAuth bearer tokens.
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { baseUrlFor, claudeInstallLink, config, MCP_PATH, SERVER_NAME, SERVER_VERSION } from "./config";
import { logSafe, verifyMcpToken } from "./oauth/handlers";
import { mcpHelpPage } from "./oauth/html";
import { ALL_TOOLS, registerAllTools, SERVER_INSTRUCTIONS } from "./tools";

const mcpHandler = createMcpHandler(
  (server) => {
    registerAllTools(server);
    // The tool list never changes at runtime. Advertising listChanged makes 2026-era clients keep a
    // subscriptions/listen stream open, which on serverless runs until the 60 s function timeout and reopens forever.
    server.server.registerCapabilities({ tools: { listChanged: false } });
  },
  {
    serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
    instructions: SERVER_INSTRUCTIONS,
  },
);

function isBrowserNavigation(req: Request) {
  if (req.method !== "GET" || req.headers.has("authorization")) return false;
  const accept = req.headers.get("accept") ?? "";
  return req.headers.get("sec-fetch-dest") === "document" || (accept.includes("text/html") && !accept.includes("text/event-stream"));
}

/** JSON-RPC methods of a request (tool names for tools/call), for the log line; never arguments. */
async function rpcMethods(req: Request): Promise<string> {
  if (req.method !== "POST") return "-";
  // Only small bodies of known size: never buffer a large or chunked body (possibly unauthenticated) just to log it.
  const length = Number(req.headers.get("content-length") ?? "");
  if (!Number.isFinite(length) || length <= 0 || length > 256 * 1024) return "?";
  try {
    const body: unknown = JSON.parse(await req.clone().text());
    return (Array.isArray(body) ? body : [body])
      .map((m: { method?: unknown; params?: { name?: unknown } }) => {
        if (typeof m?.method !== "string") return "response";
        return m.method === "tools/call" && typeof m.params?.name === "string" ? `tools/call:${m.params.name}` : m.method;
      })
      .join(",")
      .slice(0, 200);
  } catch {
    return "?";
  }
}

export async function handleMcp(req: Request): Promise<Response> {
  const configuredBase = config.baseUrl;
  if (isBrowserNavigation(req)) {
    // A person opened the connector URL in a browser: explain what to do (keeping the 401 + WWW-Authenticate for clients).
    const base = baseUrlFor(req);
    console.log(`[mcp] GET 401 browser help page`);
    return mcpHelpPage({
      mcpUrl: `${base}${MCP_PATH}`,
      installLink: claudeInstallLink(base),
      wwwAuthenticate: `Bearer error="invalid_token", error_description="No authorization provided", resource_metadata="${base}/.well-known/oauth-protected-resource${MCP_PATH}"`,
    });
  }
  const authed = withMcpAuth(mcpHandler, verifyMcpToken, {
    required: true,
    resourceMetadataPath: `/.well-known/oauth-protected-resource${MCP_PATH}`,
    ...(configuredBase ? { resourceUrl: configuredBase } : {}),
  });
  const methods = await rpcMethods(req);
  const res = await authed(req);
  // One line per request (no tokens, no arguments) to diagnose client connections from Vercel's runtime logs.
  const listed = methods.split(",").includes("tools/list") ? ` tools=${ALL_TOOLS.length}` : "";
  console.log(
    `[mcp] ${req.method} ${res.status} rpc=${logSafe(methods)}${listed} auth=${req.headers.has("authorization") ? "bearer" : "none"} ua=${logSafe((req.headers.get("user-agent") ?? "").slice(0, 60))}`,
  );
  return res;
}
