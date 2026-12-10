// Code scanning, Dependabot and secret scanning alerts; security advisories.
import { z } from "zod";
import { compact } from "../github/shape";
import { page, perPage, tool, ToolInputError } from "./define";

type O = Record<string, any>;

const ALERT_PATH = {
  code_scanning: "code-scanning",
  dependabot: "dependabot",
  secret_scanning: "secret-scanning",
} as const;

const alertSummary = (kind: keyof typeof ALERT_PATH, x: O) => {
  const common = { number: x.number, state: x.state, created_at: x.created_at, html_url: x.html_url, repo: x.repository?.full_name };
  if (kind === "code_scanning")
    return { ...common, rule: x.rule?.id, severity: x.rule?.security_severity_level ?? x.rule?.severity, tool: x.tool?.name, location: x.most_recent_instance?.location?.path };
  if (kind === "dependabot")
    return { ...common, package: x.dependency?.package?.name, ecosystem: x.dependency?.package?.ecosystem, severity: x.security_advisory?.severity, summary: x.security_advisory?.summary, manifest: x.dependency?.manifest_path };
  return { ...common, secret_type: x.secret_type_display_name ?? x.secret_type, resolution: x.resolution, validity: x.validity };
};

export const securityTools = [
  tool({
    name: "security_alerts_read",
    title: "Ver alertas de seguridad",
    kind: "read",
    description: `List or get security alerts. kind: code_scanning | dependabot | secret_scanning.
Omit repo to list across an organization (owner = org).`,
    input: z.object({
      kind: z.enum(["code_scanning", "dependabot", "secret_scanning"]),
      action: z.enum(["list", "get"]),
      owner: z.string().min(1),
      repo: z.string().optional(),
      alert_number: z.number().int().optional(),
      state: z.string().optional(),
      severity: z.string().optional(),
      ref: z.string().optional().describe("code_scanning: branch ref"),
      tool_name: z.string().optional(),
      ecosystem: z.string().optional(),
      package: z.string().optional(),
      secret_type: z.string().optional(),
      resolution: z.string().optional(),
      page,
      perPage,
    }),
    run: async (a, gh) => {
      const seg = ALERT_PATH[a.kind];
      if (a.action === "list") {
        const path = a.repo ? `/repos/{owner}/{repo}/${seg}/alerts` : `/orgs/{owner}/${seg}/alerts`;
        const query: O = { state: a.state, page: a.page, per_page: a.perPage ?? 30 };
        if (a.kind === "code_scanning") Object.assign(query, { severity: a.severity, ref: a.ref, tool_name: a.tool_name });
        if (a.kind === "dependabot") Object.assign(query, { severity: a.severity, ecosystem: a.ecosystem, package: a.package });
        if (a.kind === "secret_scanning") Object.assign(query, { secret_type: a.secret_type, resolution: a.resolution });
        const items = await gh.get<O[]>(path, { pathParams: { owner: a.owner, ...(a.repo ? { repo: a.repo } : {}) }, query });
        return items.map((x) => alertSummary(a.kind, x));
      }
      if (!a.repo || !a.alert_number) throw new ToolInputError("repo and alert_number are required");
      return compact(
        await gh.get(`/repos/{owner}/{repo}/${seg}/alerts/{alert_number}`, {
          pathParams: { owner: a.owner, repo: a.repo, alert_number: a.alert_number },
        }),
      );
    },
  }),

  tool({
    name: "update_security_alert",
    title: "Cerrar/reabrir alerta de seguridad",
    kind: "write",
    description: `Update a security alert. code_scanning/dependabot: state 'open'|'dismissed' with dismissed_reason/dismissed_comment.
secret_scanning: state 'open'|'resolved' with resolution/resolution_comment.`,
    input: z.object({
      kind: z.enum(["code_scanning", "dependabot", "secret_scanning"]),
      owner: z.string().min(1),
      repo: z.string().min(1),
      alert_number: z.number().int(),
      state: z.string().min(1),
      dismissed_reason: z.string().optional(),
      dismissed_comment: z.string().optional(),
      resolution: z.string().optional(),
      resolution_comment: z.string().optional(),
    }),
    run: async (a, gh) => {
      const body =
        a.kind === "secret_scanning"
          ? { state: a.state, resolution: a.resolution, resolution_comment: a.resolution_comment }
          : { state: a.state, dismissed_reason: a.dismissed_reason, dismissed_comment: a.dismissed_comment };
      const updated = await gh.patch<O>(`/repos/{owner}/{repo}/${ALERT_PATH[a.kind]}/alerts/{alert_number}`, {
        pathParams: { owner: a.owner, repo: a.repo, alert_number: a.alert_number },
        body,
      });
      return alertSummary(a.kind, updated);
    },
  }),

  tool({
    name: "security_advisories",
    title: "Avisos de seguridad (advisories)",
    kind: "read",
    description:
      "Read security advisories: list_global / get_global (GitHub Advisory Database, filter by ecosystem, severity, cve_id, affects), list_repository (repo advisories) or list_org.",
    input: z.object({
      action: z.enum(["list_global", "get_global", "list_repository", "list_org"]),
      owner: z.string().optional(),
      repo: z.string().optional(),
      ghsa_id: z.string().optional(),
      ecosystem: z.string().optional(),
      severity: z.enum(["unknown", "low", "medium", "high", "critical"]).optional(),
      cve_id: z.string().optional(),
      affects: z.string().optional().describe("Package name, optionally 'name@version'"),
      state: z.string().optional(),
      page,
      perPage,
    }),
    run: async (a, gh) => {
      const paging = { page: a.page, per_page: a.perPage ?? 30 };
      switch (a.action) {
        case "list_global": {
          const items = await gh.get<O[]>("/advisories", {
            query: { ...paging, ecosystem: a.ecosystem, severity: a.severity, cve_id: a.cve_id, affects: a.affects },
          });
          return items.map((x) => ({ ghsa_id: x.ghsa_id, cve_id: x.cve_id, severity: x.severity, summary: x.summary, published_at: x.published_at, html_url: x.html_url }));
        }
        case "get_global":
          if (!a.ghsa_id) throw new ToolInputError("ghsa_id is required");
          return compact(await gh.get("/advisories/{ghsa_id}", { pathParams: { ghsa_id: a.ghsa_id } }));
        case "list_repository":
          if (!a.owner || !a.repo) throw new ToolInputError("owner and repo are required");
          return compact(await gh.get("/repos/{owner}/{repo}/security-advisories", { pathParams: { owner: a.owner, repo: a.repo }, query: { ...paging, state: a.state } }));
        case "list_org":
          if (!a.owner) throw new ToolInputError("owner (org) is required");
          return compact(await gh.get("/orgs/{org}/security-advisories", { pathParams: { org: a.owner }, query: { ...paging, state: a.state } }));
      }
    },
  }),
];
