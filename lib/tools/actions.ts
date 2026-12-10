// GitHub Actions: workflows, runs, jobs, artifacts, triggers and logs.
import { z } from "zod";
import { compact } from "../github/shape";
import { maxChars, owner, page, perPage, repo, tool, ToolInputError } from "./define";

type O = Record<string, any>;
const rp = (a: { owner: string; repo: string }) => ({ owner: a.owner, repo: a.repo });
const resourceId = z.union([z.string(), z.number()]).optional();

const run = (r: O) => ({
  id: r.id,
  name: r.name,
  title: r.display_title,
  status: r.status,
  conclusion: r.conclusion,
  event: r.event,
  branch: r.head_branch,
  sha: r.head_sha?.slice(0, 7),
  run_number: r.run_number,
  attempt: r.run_attempt,
  actor: r.actor?.login,
  created_at: r.created_at,
  updated_at: r.updated_at,
  html_url: r.html_url,
});

const job = (j: O) => ({
  id: j.id,
  name: j.name,
  status: j.status,
  conclusion: j.conclusion,
  started_at: j.started_at,
  completed_at: j.completed_at,
  failed_steps: j.steps?.filter((s: O) => s.conclusion === "failure").map((s: O) => `${s.number}. ${s.name}`),
  html_url: j.html_url,
});

const tail = (text: string, lines: number) => {
  const clean = text.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /gm, "").replace(/\x1b\[[0-9;]*m/g, "");
  const all = clean.split("\n");
  return all.length > lines ? `…(${all.length - lines} earlier lines omitted)\n${all.slice(-lines).join("\n")}` : clean;
};

export const actionTools = [
  tool({
    name: "actions_list",
    title: "Listar workflows/ejecuciones de Actions",
    kind: "read",
    description: `List GitHub Actions resources. method:
- list_workflows
- list_workflow_runs (resource_id = workflow id or file name to filter; filters: branch, event, status, actor, created)
- list_workflow_jobs (resource_id = run id)
- list_workflow_run_artifacts (resource_id = run id)
- list_artifacts (whole repository)
- list_runners (self-hosted runners)`,
    input: z.object({
      method: z.enum([
        "list_workflows",
        "list_workflow_runs",
        "list_workflow_jobs",
        "list_workflow_run_artifacts",
        "list_artifacts",
        "list_runners",
      ]),
      owner,
      repo,
      resource_id: resourceId,
      branch: z.string().optional(),
      event: z.string().optional(),
      status: z.string().optional().describe("queued, in_progress, completed, success, failure, ..."),
      actor: z.string().optional(),
      created: z.string().optional().describe("Date filter, e.g. '>=2026-01-01'"),
      filter: z.enum(["latest", "all"]).optional().describe("Jobs of the latest attempt or all attempts"),
      page,
      perPage,
    }),
    run: async (a, gh) => {
      const base = rp(a);
      const paging = { page: a.page, per_page: a.perPage ?? 30 };
      const need = () => {
        if (a.resource_id === undefined) throw new ToolInputError(`resource_id is required for ${a.method}`);
        return String(a.resource_id);
      };
      switch (a.method) {
        case "list_workflows": {
          const r = await gh.get<O>("/repos/{owner}/{repo}/actions/workflows", { pathParams: base, query: { per_page: 100 } });
          return r.workflows.map((w: O) => ({ id: w.id, name: w.name, path: w.path, state: w.state, html_url: w.html_url }));
        }
        case "list_workflow_runs": {
          const query = { ...paging, branch: a.branch, event: a.event, status: a.status, actor: a.actor, created: a.created };
          const r =
            a.resource_id !== undefined
              ? await gh.get<O>("/repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs", {
                  pathParams: { ...base, workflow_id: String(a.resource_id) },
                  query,
                })
              : await gh.get<O>("/repos/{owner}/{repo}/actions/runs", { pathParams: base, query });
          return { total_count: r.total_count, runs: r.workflow_runs.map(run) };
        }
        case "list_workflow_jobs": {
          const r = await gh.get<O>("/repos/{owner}/{repo}/actions/runs/{run_id}/jobs", {
            pathParams: { ...base, run_id: need() },
            query: { ...paging, filter: a.filter },
          });
          return { total_count: r.total_count, jobs: r.jobs.map(job) };
        }
        case "list_workflow_run_artifacts": {
          const r = await gh.get<O>("/repos/{owner}/{repo}/actions/runs/{run_id}/artifacts", { pathParams: { ...base, run_id: need() }, query: paging });
          return r.artifacts.map((x: O) => ({ id: x.id, name: x.name, size_in_bytes: x.size_in_bytes, expired: x.expired, created_at: x.created_at }));
        }
        case "list_artifacts": {
          const r = await gh.get<O>("/repos/{owner}/{repo}/actions/artifacts", { pathParams: base, query: paging });
          return { total_count: r.total_count, artifacts: r.artifacts.map((x: O) => ({ id: x.id, name: x.name, size_in_bytes: x.size_in_bytes, expired: x.expired, run_id: x.workflow_run?.id })) };
        }
        case "list_runners":
          return compact(await gh.get("/repos/{owner}/{repo}/actions/runners", { pathParams: base, query: paging }));
      }
    },
  }),

  tool({
    name: "actions_get",
    title: "Detalle de workflow/ejecución/job",
    kind: "read",
    description: `Get one GitHub Actions resource by id. method: get_workflow (id or file name), get_workflow_run, get_workflow_job,
get_workflow_run_usage (timing), download_workflow_run_artifact (returns a short-lived download URL), get_workflow_run_logs_url.`,
    input: z.object({
      method: z.enum([
        "get_workflow",
        "get_workflow_run",
        "get_workflow_job",
        "get_workflow_run_usage",
        "download_workflow_run_artifact",
        "get_workflow_run_logs_url",
      ]),
      owner,
      repo,
      resource_id: z.union([z.string(), z.number()]),
    }),
    run: async (a, gh) => {
      const id = String(a.resource_id);
      const base = rp(a);
      switch (a.method) {
        case "get_workflow":
          return compact(await gh.get("/repos/{owner}/{repo}/actions/workflows/{id}", { pathParams: { ...base, id } }));
        case "get_workflow_run":
          return run(await gh.get<O>("/repos/{owner}/{repo}/actions/runs/{id}", { pathParams: { ...base, id } }));
        case "get_workflow_job": {
          const j = await gh.get<O>("/repos/{owner}/{repo}/actions/jobs/{id}", { pathParams: { ...base, id } });
          return { ...job(j), steps: j.steps?.map((s: O) => ({ n: s.number, name: s.name, status: s.status, conclusion: s.conclusion })) };
        }
        case "get_workflow_run_usage":
          return gh.get("/repos/{owner}/{repo}/actions/runs/{id}/timing", { pathParams: { ...base, id } });
        case "download_workflow_run_artifact": {
          const r = await gh.request<O>("GET", "/repos/{owner}/{repo}/actions/artifacts/{id}/zip", { pathParams: { ...base, id }, noFollow: true });
          return { download_url: r.data?.location, note: "URL expires in about 1 minute" };
        }
        case "get_workflow_run_logs_url": {
          const r = await gh.request<O>("GET", "/repos/{owner}/{repo}/actions/runs/{id}/logs", { pathParams: { ...base, id }, noFollow: true });
          return { download_url: r.data?.location, note: "ZIP archive; URL expires in about 1 minute. Use get_job_logs to read logs as text." };
        }
      }
    },
  }),

  tool({
    name: "actions_run_trigger",
    title: "Ejecutar/cancelar/re-ejecutar workflows",
    kind: "destructive",
    description: `Act on GitHub Actions. method: run_workflow (workflow_id = id or file name, ref defaults to the default branch, inputs),
rerun_workflow_run, rerun_failed_jobs, rerun_job (job_id), cancel_workflow_run, force_cancel_workflow_run, delete_workflow_run,
delete_workflow_run_logs, enable_workflow, disable_workflow.`,
    input: z.object({
      method: z.enum([
        "run_workflow",
        "rerun_workflow_run",
        "rerun_failed_jobs",
        "rerun_job",
        "cancel_workflow_run",
        "force_cancel_workflow_run",
        "delete_workflow_run",
        "delete_workflow_run_logs",
        "enable_workflow",
        "disable_workflow",
      ]),
      owner,
      repo,
      workflow_id: z.union([z.string(), z.number()]).optional(),
      run_id: z.number().int().optional(),
      job_id: z.number().int().optional(),
      ref: z.string().optional(),
      inputs: z.record(z.string(), z.unknown()).optional(),
      enable_debug_logging: z.boolean().optional(),
    }),
    run: async (a, gh) => {
      const base = rp(a);
      const runId = () => {
        if (!a.run_id) throw new ToolInputError(`run_id is required for ${a.method}`);
        return { ...base, run_id: a.run_id };
      };
      const wf = () => {
        if (a.workflow_id === undefined) throw new ToolInputError(`workflow_id is required for ${a.method}`);
        return { ...base, workflow_id: String(a.workflow_id) };
      };
      switch (a.method) {
        case "run_workflow": {
          const ref = a.ref ?? (await gh.get<O>("/repos/{owner}/{repo}", { pathParams: base })).default_branch;
          const r = await gh.request("POST", "/repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches", {
            pathParams: wf(),
            body: { ref, inputs: a.inputs },
          });
          return { dispatched: true, workflow: String(a.workflow_id), ref, response: r.data ?? undefined };
        }
        case "rerun_workflow_run":
          await gh.post("/repos/{owner}/{repo}/actions/runs/{run_id}/rerun", { pathParams: runId(), body: { enable_debug_logging: a.enable_debug_logging } });
          return { rerun: a.run_id };
        case "rerun_failed_jobs":
          await gh.post("/repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs", { pathParams: runId(), body: { enable_debug_logging: a.enable_debug_logging } });
          return { rerun_failed_jobs: a.run_id };
        case "rerun_job":
          if (!a.job_id) throw new ToolInputError("job_id is required");
          await gh.post("/repos/{owner}/{repo}/actions/jobs/{job_id}/rerun", { pathParams: { ...base, job_id: a.job_id }, body: { enable_debug_logging: a.enable_debug_logging } });
          return { rerun_job: a.job_id };
        case "cancel_workflow_run":
          await gh.post("/repos/{owner}/{repo}/actions/runs/{run_id}/cancel", { pathParams: runId() });
          return { cancelled: a.run_id };
        case "force_cancel_workflow_run":
          await gh.post("/repos/{owner}/{repo}/actions/runs/{run_id}/force-cancel", { pathParams: runId() });
          return { force_cancelled: a.run_id };
        case "delete_workflow_run":
          await gh.delete("/repos/{owner}/{repo}/actions/runs/{run_id}", { pathParams: runId() });
          return { deleted_run: a.run_id };
        case "delete_workflow_run_logs":
          await gh.delete("/repos/{owner}/{repo}/actions/runs/{run_id}/logs", { pathParams: runId() });
          return { deleted_logs: a.run_id };
        case "enable_workflow":
          await gh.put("/repos/{owner}/{repo}/actions/workflows/{workflow_id}/enable", { pathParams: wf() });
          return { enabled: String(a.workflow_id) };
        case "disable_workflow":
          await gh.put("/repos/{owner}/{repo}/actions/workflows/{workflow_id}/disable", { pathParams: wf() });
          return { disabled: String(a.workflow_id) };
      }
    },
  }),

  tool({
    name: "get_job_logs",
    title: "Logs de jobs de Actions",
    kind: "read",
    description:
      "Read GitHub Actions logs as text: one job (job_id), or the jobs of a run (run_id; failed_only=true to get just the failing ones). Returns the last tail_lines lines of each.",
    input: z.object({
      owner,
      repo,
      job_id: z.number().int().optional(),
      run_id: z.number().int().optional(),
      failed_only: z.boolean().optional().describe("Default true when run_id is used"),
      tail_lines: z.number().int().min(10).max(5000).optional().describe("Default 300"),
      max_chars: maxChars,
    }),
    run: async (a, gh) => {
      const lines = a.tail_lines ?? 300;
      const logs = async (jobId: number) =>
        tail(
          (
            await gh.request<string>("GET", "/repos/{owner}/{repo}/actions/jobs/{job_id}/logs", {
              pathParams: { ...rp(a), job_id: jobId },
              format: "text",
            })
          ).data,
          lines,
        );
      if (a.job_id) return { job_id: a.job_id, logs: await logs(a.job_id) };
      if (!a.run_id) throw new ToolInputError("Provide job_id or run_id");
      const r = await gh.get<O>("/repos/{owner}/{repo}/actions/runs/{run_id}/jobs", {
        pathParams: { ...rp(a), run_id: a.run_id },
        query: { per_page: 100, filter: "latest" },
      });
      const failedOnly = a.failed_only ?? true;
      const jobs = (r.jobs as O[]).filter((j) => !failedOnly || ["failure", "timed_out", "cancelled"].includes(j.conclusion));
      if (!jobs.length) return { run_id: a.run_id, message: failedOnly ? "No failed jobs in this run" : "No jobs" };
      const out = [];
      for (const j of jobs.slice(0, 6)) {
        out.push({ job_id: j.id, name: j.name, conclusion: j.conclusion, failed_steps: job(j).failed_steps, logs: await logs(j.id).catch((e) => `(could not fetch logs: ${e.message})`) });
      }
      return { run_id: a.run_id, jobs: out, ...(jobs.length > 6 ? { note: `${jobs.length - 6} more jobs omitted` } : {}) };
    },
  }),
];
