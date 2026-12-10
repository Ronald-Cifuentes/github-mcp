import type { McpServer } from "@modelcontextprotocol/server";
import { actionTools } from "./actions";
import { adminTools } from "./admin";
import { contextTools } from "./context";
import { registerTools, type ToolDef } from "./define";
import { discussionTools } from "./discussions";
import { fileTools } from "./files";
import { genericTools } from "./generic";
import { gistTools } from "./gists";
import { gitTools } from "./git";
import { issueTools } from "./issues";
import { notificationTools } from "./notifications";
import { pullTools } from "./pulls";
import { releaseTools } from "./releases";
import { repoTools } from "./repos";
import { securityTools } from "./security";

export const ALL_TOOLS: ToolDef[] = [
  ...contextTools,
  ...repoTools,
  ...fileTools,
  ...gitTools,
  ...issueTools,
  ...pullTools,
  ...actionTools,
  ...releaseTools,
  ...adminTools,
  ...securityTools,
  ...notificationTools,
  ...gistTools,
  ...discussionTools,
  ...genericTools,
];

export const SERVER_INSTRUCTIONS = `GitHub Total Control: MCP server that acts as the authenticated GitHub user (OAuth); every call runs with that user's own permissions.
- Specialized tools cover repositories, files, branches, issues, pull requests, Actions, releases, webhooks, secrets, Pages,
  security alerts, notifications, gists and discussions.
- Other endpoints of the GitHub REST API (https://docs.github.com/rest): github_find_endpoints searches the official OpenAPI
  description, github_endpoint_details shows parameters, github_api_read performs GET/HEAD and github_api_write performs
  POST/PUT/PATCH/DELETE. GitHub GraphQL API (https://docs.github.com/graphql): github_graphql_query and github_graphql_mutation.
- push_files commits several files in one commit, creating the branch if needed, and works on empty repositories.
- Read-only tools are annotated readOnlyHint; tools that change data are annotated destructiveHint.
- One connection can link several GitHub accounts. list_accounts lists them, primary first; every other tool takes an optional
  \`account\` (GitHub login) to act as that account, and without it acts as the primary account.
- get_me returns the login and the OAuth scopes granted to this connection. A 403 naming missing scopes means the connection was
  authorized with the «Estándar» preset; the preset can be reset at /oauth/forget on this server before reconnecting.`;

export function registerAllTools(server: McpServer) {
  registerTools(server, ALL_TOOLS);
}
