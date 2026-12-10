// End-to-end test: mock GitHub + production build of the server.
// Usage: npm run build && npm test
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const PORT = 3999;
const MOCK = 4010;
let BASE = `http://localhost:${PORT}`;
const CLAUDE_CB = "https://claude.ai/api/mcp/auth_callback";
let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? "✓" : "✗"} ${msg}`);
  if (!cond) failures++;
};

const env = {
  ...process.env,
  PORT: String(PORT),
  NEXT_TELEMETRY_DISABLED: "1",
  GITHUB_CLIENT_ID: "mock-client",
  GITHUB_CLIENT_SECRET: "mock-secret-value-0123456789abcdef",
  ALLOWED_GITHUB_USERS: "ronald-cifuentes",
  PUBLIC_BASE_URL: BASE,
  GITHUB_API_URL: `http://127.0.0.1:${MOCK}`,
  GITHUB_UPLOADS_URL: `http://127.0.0.1:${MOCK}`,
  GITHUB_WEB_URL: `http://127.0.0.1:${MOCK}`,
  MCP_API_KEYS: "static-test-key",
  GITHUB_TOKEN: "gho_mocktoken",
};

const mock = spawn(process.execPath, ["test/mock-github.mjs"], { env: { ...env, MOCK_PORT: String(MOCK) }, stdio: "inherit" });
const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], { env, stdio: ["ignore", "ignore", "inherit"] });
const extra = [];
const stop = () => {
  mock.kill();
  app.kill();
  for (const p of extra) p.kill();
};
process.on("exit", stop);

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/.well-known/oauth-authorization-server`);
      if (r.ok) return;
    } catch {}
    await sleep(500);
  }
  throw new Error("server did not start");
}

const b64url = (buf) => buf.toString("base64url");

async function oauthFlow({ loginAs, clientId, redirectUri = CLAUDE_CB, preset } = {}) {
  let client = { client_id: clientId };
  if (!clientId) {
    const reg = await fetch(`${BASE}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [CLAUDE_CB], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }),
    });
    client = await reg.json();
  }
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const authUrl = new URL(`${BASE}/oauth/authorize`);
  Object.entries({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st-123",
    scope: "github offline_access",
    resource: `${BASE}/mcp`,
  }).forEach(([k, v]) => authUrl.searchParams.set(k, v));
  const consent = await fetch(authUrl);
  const html = await consent.text();
  const csrfCookie = (consent.headers.get("set-cookie") ?? "").split(";")[0];
  const requestToken = html.match(/name="request" value="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&");
  const approve = await fetch(`${BASE}/oauth/authorize`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: csrfCookie, "sec-fetch-site": "same-origin" },
    body: new URLSearchParams({ request: requestToken ?? "", decision: "approve", ...(preset ? { preset } : {}) }),
  });
  const ghAuthorize = new URL(approve.headers.get("location"));
  const cookie = (approve.headers.get("set-cookie") ?? "").split(";")[0];
  if (loginAs) ghAuthorize.searchParams.set("login_as", loginAs);
  const ghRedirect = await fetch(ghAuthorize, { redirect: "manual" });
  const callback = await fetch(ghRedirect.headers.get("location"), { redirect: "manual" });
  return { client, verifier, consent, html, approve, ghAuthorize, callback, cookie, authUrl, csrfCookie, requestToken };
}

async function rpc(token, body) {
  const r = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  const dataLine = text.split("\n").find((l) => l.startsWith("data:"));
  let parsed;
  try {
    parsed = JSON.parse(dataLine ? dataLine.slice(5) : text);
  } catch {
    parsed = text;
  }
  return { status: r.status, headers: r.headers, body: parsed };
}

try {
  await waitUp();
  console.log("— discovery");
  const prm = await (await fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`)).json();
  ok(prm.resource === `${BASE}/mcp` && prm.authorization_servers[0] === BASE, "protected resource metadata");
  const asm = await (await fetch(`${BASE}/.well-known/oauth-authorization-server`)).json();
  ok(asm.client_id_metadata_document_supported && asm.token_endpoint_auth_methods_supported.includes("none") && asm.registration_endpoint, "authorization server metadata (CIMD + DCR)");
  ok(asm.code_challenge_methods_supported?.includes("S256") && asm.scopes_supported.includes("offline_access"), "PKCE S256 + offline_access advertised");

  const unauth = await rpc(null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const www = unauth.headers.get("www-authenticate") ?? "";
  ok(unauth.status === 401 && www.includes(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`), `401 + WWW-Authenticate (${www.slice(0, 120)})`);

  const browser = await fetch(`${BASE}/mcp`, { headers: { accept: "text/html,application/xhtml+xml", "sec-fetch-dest": "document" } });
  const browserHtml = await browser.text();
  ok(
    browser.status === 401 &&
      (browser.headers.get("content-type") ?? "").includes("text/html") &&
      browserHtml.includes("Agregar a Claude") &&
      browserHtml.includes(`connectorUrl=${encodeURIComponent(`${BASE}/mcp`)}`) &&
      (browser.headers.get("www-authenticate") ?? "").includes("resource_metadata="),
    "browser opening /mcp gets a help page with the one-tap install link (still 401 + WWW-Authenticate)",
  );
  const sse = await fetch(`${BASE}/mcp`, { headers: { accept: "text/event-stream" } });
  ok(sse.status === 401 && !(sse.headers.get("content-type") ?? "").includes("text/html"), "MCP clients still get the protocol 401");

  console.log("— registration policy");
  const evil = await fetch(`${BASE}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"] }),
  });
  ok(evil.status === 400 && (await evil.json()).error === "invalid_redirect_uri", "rejects non-allowlisted redirect URI");

  console.log("— OAuth flow");
  const flow = await oauthFlow();
  ok(flow.consent.status === 200 && flow.html.includes("Continuar con GitHub"), "consent page");
  ok(flow.approve.status === 303 && flow.ghAuthorize.pathname === "/login/oauth/authorize", "redirects to GitHub authorize");
  ok(flow.ghAuthorize.searchParams.get("redirect_uri") === `${BASE}/oauth/callback`, "GitHub callback URL");
  const back = new URL(flow.callback.headers.get("location"));
  ok(back.origin + back.pathname === CLAUDE_CB && back.searchParams.get("state") === "st-123" && back.searchParams.get("code"), "callback returns code + state to Claude");
  ok(back.searchParams.get("iss") === BASE, "iss parameter");
  ok(flow.html.includes("Control total") && flow.html.includes("delete_repo") && flow.html.includes(CLAUDE_CB), "consent shows presets, GitHub scopes and redirect URI");
  ok(flow.ghAuthorize.searchParams.get("scope").includes("delete_repo"), "default preset = Control total");

  console.log("— consent CSRF protection");
  ok(/^ghmcp-csrf=/.test(flow.csrfCookie) && /SameSite=Strict/i.test(flow.consent.headers.get("set-cookie") ?? ""), "consent page sets a SameSite=Strict CSRF cookie");
  const fresh = await fetch(flow.authUrl);
  const freshToken = (await fresh.text()).match(/name="request" value="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "";
  const freshCookie = (fresh.headers.get("set-cookie") ?? "").split(";")[0];
  const postNoCookie = await fetch(`${BASE}/oauth/authorize`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ request: freshToken, decision: "approve" }),
  });
  ok(postNoCookie.status === 403, `approval without the CSRF cookie is rejected (${postNoCookie.status})`);
  const postCrossSite = await fetch(`${BASE}/oauth/authorize`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: freshCookie, "sec-fetch-site": "cross-site" },
    body: new URLSearchParams({ request: freshToken, decision: "approve" }),
  });
  ok(postCrossSite.status === 403, `cross-site approval is rejected (${postCrossSite.status})`);
  const postWrongCookie = await fetch(`${BASE}/oauth/authorize`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: "ghmcp-csrf=AAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
    body: new URLSearchParams({ request: freshToken, decision: "approve" }),
  });
  ok(postWrongCookie.status === 403, "approval with someone else's CSRF value is rejected");

  console.log("— remembered consent + presets");
  ok(flow.cookie.startsWith("ghmcp-consent=") && /HttpOnly/i.test(flow.approve.headers.get("set-cookie")), "approval sets an HttpOnly consent cookie");
  const again = await fetch(flow.authUrl, { redirect: "manual", headers: { cookie: flow.cookie } });
  const againLoc = new URL(again.headers.get("location") ?? "http://x/");
  ok(again.status === 302 && againLoc.pathname === "/login/oauth/authorize" && againLoc.searchParams.get("scope").includes("delete_repo"), "second connect skips the consent page");
  const otherClient = await (await fetch(`${BASE}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Otro", redirect_uris: [CLAUDE_CB], token_endpoint_auth_method: "none" }),
  })).json();
  const otherUrl = new URL(flow.authUrl);
  otherUrl.searchParams.set("client_id", otherClient.client_id);
  const otherRes = await fetch(otherUrl, { redirect: "manual", headers: { cookie: flow.cookie } });
  ok(otherRes.status === 200 && (await otherRes.text()).includes("Continuar con GitHub"), "consent is per client (a different client still sees it)");
  const std = await oauthFlow({ preset: "standard" });
  const stdScope = std.ghAuthorize.searchParams.get("scope");
  ok(stdScope.includes("repo") && !stdScope.includes("delete_repo") && !stdScope.includes("admin:org"), `Estándar preset scopes (${stdScope})`);
  const stdAgain = await fetch(std.authUrl, { redirect: "manual", headers: { cookie: std.cookie } });
  ok(!(new URL(stdAgain.headers.get("location") ?? "http://x/").searchParams.get("scope") ?? "delete_repo").includes("delete_repo"), "remembered preset is reused");
  const forget = await fetch(`${BASE}/oauth/forget`);
  ok(forget.status === 200 && /Max-Age=0/.test(forget.headers.get("set-cookie") ?? ""), "/oauth/forget clears the decision");

  const badVerifier = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: back.searchParams.get("code"), redirect_uri: CLAUDE_CB, client_id: flow.client.client_id, code_verifier: "wrong" }),
  });
  ok(badVerifier.status === 400 && (await badVerifier.json()).error === "invalid_grant", "PKCE mismatch → invalid_grant");

  const tokRes = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: back.searchParams.get("code"), redirect_uri: CLAUDE_CB, client_id: flow.client.client_id, code_verifier: flow.verifier }),
  });
  const tokens = await tokRes.json();
  ok(tokRes.status === 200 && tokens.access_token && tokens.refresh_token && tokens.token_type === "Bearer", "token exchange");

  console.log("— CIMD (Claude Code loopback, document unreachable → trusted-host fallback)");
  const cimdId = "https://claude.ai/oauth/claude-code-client-metadata";
  const loop = "http://localhost:51234/callback";
  const cimd = await oauthFlow({ clientId: cimdId, redirectUri: loop });
  const cimdBack = new URL(cimd.callback.headers.get("location") ?? "http://x/");
  ok(cimd.consent.status === 200 && cimdBack.origin === "http://localhost:51234" && cimdBack.searchParams.get("code"), "CIMD client + loopback redirect");
  const cimdTok = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: cimdBack.searchParams.get("code") ?? "", redirect_uri: loop, client_id: cimdId, code_verifier: cimd.verifier }),
  });
  ok(cimdTok.status === 200 && (await cimdTok.json()).access_token, "CIMD token exchange");
  const evilCimd = await fetch(`${BASE}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(cimdId)}&redirect_uri=${encodeURIComponent("https://evil.example/cb")}&code_challenge=x&code_challenge_method=S256`);
  ok(evilCimd.status === 400, "CIMD client cannot use a foreign redirect URI");

  const intruder = await oauthFlow({ loginAs: "other" });
  ok(intruder.callback.status === 403, "non-allowlisted GitHub account is rejected");

  console.log("— MCP over HTTP (2025-era client)");
  const init = await rpc(tokens.access_token, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } },
  });
  ok(init.status === 200 && init.body?.result?.serverInfo?.name === "github-mcp", `initialize (${init.status})`);
  const list = await rpc(tokens.access_token, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  const tools = list.body?.result?.tools ?? [];
  ok(tools.length >= 80, `tools/list → ${tools.length} tools`);
  const del = tools.find((t) => t.name === "delete_repository");
  ok(del?.annotations?.destructiveHint === true && tools.find((t) => t.name === "get_me")?.annotations?.readOnlyHint === true, "annotations");
  const readNamed = tools.filter((t) => /(^(?!mark_).*_read$|^get_|^list_|^search_)/.test(t.name));
  const wrong = readNamed.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name);
  ok(wrong.length === 0, `every read/get/list/search tool is read-only (${wrong.join(", ") || "ok"})`);
  const writeNamed = tools.filter((t) => /_write$/.test(t.name));
  ok(writeNamed.length >= 8 && writeNamed.every((t) => t.annotations?.readOnlyHint === false), `write tools are not read-only (${writeNamed.length})`);

  const call = async (name, args = {}) => {
    const r = await rpc(tokens.access_token, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } });
    const text = r.body?.result?.content?.[0]?.text ?? JSON.stringify(r.body);
    return { isError: r.body?.result?.isError, text };
  };

  console.log("— tools");
  let r = await call("get_me");
  ok(!r.isError && r.text.includes("Ronald-Cifuentes"), "get_me");
  r = await call("create_repository", { name: "demo", description: "test" });
  ok(!r.isError && r.text.includes("Ronald-Cifuentes/demo") && r.text.includes('"created": true'), "create_repository");
  r = await call("secrets_write", { action: "set", owner: "Ronald-Cifuentes", repo: "demo", name: "API_KEY", value: "s3cr3t-value" });
  ok(!r.isError && r.text.includes("created"), `secrets_write set (${r.text.slice(0, 80)})`);
  r = await call("push_files", {
    owner: "Ronald-Cifuentes",
    repo: "demo",
    branch: "main",
    message: "add files",
    files: [
      { path: "a.txt", content: "A" },
      { path: "b.txt", content: "B" },
    ],
  });
  ok(!r.isError && r.text.includes('"commit": "c2"'), `push_files (${r.text.slice(0, 100)})`);
  r = await call("get_job_logs", { owner: "Ronald-Cifuentes", repo: "demo", job_id: 1 });
  ok(!r.isError && r.text.includes("Error: boom") && !r.text.includes("2026-12-09T"), `get_job_logs follows redirect without token (${r.text.slice(0, 80)})`);
  r = await call("get_file_contents", { owner: "Ronald-Cifuentes", repo: "demo", path: "README.md" });
  ok(!r.isError && r.text.includes("hola"), "get_file_contents decodes base64");
  r = await call("github_find_endpoints", { query: "create repository secret" });
  ok(!r.isError && r.text.includes("/repos/{owner}/{repo}/actions/secrets/{secret_name}"), "github_find_endpoints");
  r = await call("github_endpoint_details", { operation: "POST /user/repos" });
  ok(!r.isError && r.text.includes("auto_init"), "github_endpoint_details");
  r = await call("github_api_read", { path: "/user/repos", paginate: true, fields: ["full_name"] });
  ok(!r.isError && r.text.includes('"count": 3'), `github_api_read pagination (${r.text.slice(0, 60)})`);
  r = await call("github_api_read", { path: "/repos/{owner}/{repo}", path_params: { owner: "Ronald-Cifuentes", repo: "demo" } });
  ok(!r.isError && !r.text.includes("node_id") && r.text.includes('"owner": "Ronald-Cifuentes"'), "compaction");
  r = await call("github_api_read", { path: "https://evil.example/steal" });
  ok(r.isError && r.text.includes("For security"), "refuses non-GitHub hosts");
  r = await call("github_api_read", { path: "/repos/nope/nope" });
  ok(r.isError && r.text.includes("404") && r.text.includes("hint"), "404 error with hint");
  r = await call("github_graphql_query", { query: "{ viewer { login } }" });
  ok(!r.isError && r.text.includes("Ronald-Cifuentes"), "github_graphql_query");
  r = await call("github_graphql_query", { query: "mutation { addStar(input:{starrableId:\"x\"}) { clientMutationId } }" });
  ok(r.isError, "query tool rejects mutations");
  r = await call("search_repositories", { query: "hello" });
  ok(!r.isError && r.text.includes("octo/hello"), "search_repositories");

  console.log("— refresh + static key");
  const refreshRes = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: flow.client.client_id }),
  });
  const refreshed = await refreshRes.json();
  ok(refreshRes.status === 200 && refreshed.access_token && refreshed.refresh_token !== tokens.refresh_token, "refresh token rotation");
  const badRefresh = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "garbage", client_id: flow.client.client_id }),
  });
  ok(badRefresh.status === 400 && (await badRefresh.json()).error === "invalid_grant", "bad refresh → invalid_grant");
  const staticList = await rpc("static-test-key", { jsonrpc: "2.0", id: 9, method: "tools/list" });
  ok((staticList.body?.result?.tools ?? []).length >= 80, "static API key mode");
  const wrongKey = await rpc("wrong-key", { jsonrpc: "2.0", id: 9, method: "tools/list" });
  ok(wrongKey.status === 401, "wrong bearer → 401");

  console.log("— official MCP client SDK (current protocol)");
  const client = new Client({ name: "sdk-e2e", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${refreshed.access_token}` } } }));
  const sdkTools = await client.listTools();
  ok(sdkTools.tools.length >= 80, `SDK listTools → ${sdkTools.tools.length}`);
  const sdkCall = await client.callTool({ name: "get_me", arguments: {} });
  ok(JSON.stringify(sdkCall).includes("Ronald-Cifuentes"), "SDK callTool get_me");
  await client.close();

  console.log("— open access (ALLOWED_GITHUB_USERS=*): every user connects with their own account");
  const OPEN_PORT = 3997;
  extra.push(
    spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(OPEN_PORT)], {
      env: { ...env, PORT: String(OPEN_PORT), PUBLIC_BASE_URL: `http://localhost:${OPEN_PORT}`, ALLOWED_GITHUB_USERS: "*" },
      stdio: ["ignore", "ignore", "inherit"],
    }),
  );
  BASE = `http://localhost:${OPEN_PORT}`;
  await waitUp();
  const other = await oauthFlow({ loginAs: "other" });
  const otherBack = new URL(other.callback.headers.get("location") ?? "http://x/");
  ok(other.callback.status === 302 && otherBack.searchParams.get("code"), "another GitHub account can connect");
  const otherTokRes = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: otherBack.searchParams.get("code") ?? "", redirect_uri: CLAUDE_CB, client_id: other.client.client_id, code_verifier: other.verifier }),
  });
  const otherTok = await otherTokRes.json();
  const otherMe = await rpc(otherTok.access_token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_me", arguments: {} } });
  ok(JSON.stringify(otherMe.body).includes("intruder") && !JSON.stringify(otherMe.body).includes("Ronald-Cifuentes"), "each user acts only with their own GitHub identity");
} catch (e) {
  failures++;
  console.error(e);
} finally {
  stop();
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
}
