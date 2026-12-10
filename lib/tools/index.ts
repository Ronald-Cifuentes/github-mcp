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

export const SERVER_INSTRUCTIONS = `Unified GitHub MCP server acting as the authenticated user (OAuth or token).
- Prefer the specialized tools (repos, files, branches, issues, pull requests, Actions, releases, webhooks, secrets, Pages, security, notifications, gists, discussions).
- For anything else the GitHub API allows (org/team admin, rulesets, environments, deployments, packages, codespaces, projects, etc.):
  1) github_find_endpoints to locate the REST endpoint, 2) github_endpoint_details for its parameters,
  3) github_api_read (GET) or github_api_write (POST/PUT/PATCH/DELETE). GraphQL: github_graphql_query / github_graphql_mutation.
- To upload a whole project use push_files (one commit, creates the branch, works on empty repos).
- Destructive or irreversible actions (deleting repos/branches/releases, transferring, force-pushing, merging, changing visibility) need explicit user confirmation first.
- Read-only tools are annotated readOnlyHint; everything else changes state.
- Call get_me to learn the user's login and granted scopes. A 403 naming missing scopes usually means the user connected with the
  «Estándar» preset: tell them to open /oauth/forget on this server, reconnect the connector and choose «Control total».`;

export function registerAllTools(server: McpServer) {
  registerTools(server, ALL_TOOLS);
}
