// MCP endpoint: Streamable HTTP (mcp-handler) protected by OAuth bearer tokens.
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { config, MCP_PATH, SERVER_NAME, SERVER_VERSION } from "./config";
import { verifyMcpToken } from "./oauth/handlers";
import { registerAllTools, SERVER_INSTRUCTIONS } from "./tools";

const mcpHandler = createMcpHandler(
  (server) => {
    registerAllTools(server);
  },
  {
    serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
    instructions: SERVER_INSTRUCTIONS,
  },
);

export async function handleMcp(req: Request): Promise<Response> {
  const configuredBase = config.baseUrl;
  const authed = withMcpAuth(mcpHandler, verifyMcpToken, {
    required: true,
    resourceMetadataPath: `/.well-known/oauth-protected-resource${MCP_PATH}`,
    ...(configuredBase ? { resourceUrl: configuredBase } : {}),
  });
  return authed(req);
}
