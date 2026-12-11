// End-to-end test: mock GitHub + production build of the server.
// Usage: npm run build && npm test
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { EncryptJWT, jwtDecrypt } from "jose";
import { request as httpRequest } from "node:http";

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
  ALLOWED_GITHUB_USERS: "ronald-cifuentes,ronald-second,ronald-exp",
  PUBLIC_BASE_URL: BASE,
  GITHUB_API_URL: `http://127.0.0.1:${MOCK}`,
  GITHUB_UPLOADS_URL: `http://127.0.0.1:${MOCK}`,
  GITHUB_WEB_URL: `http://127.0.0.1:${MOCK}`,
  MCP_API_KEYS: "static-test-key",
  GITHUB_TOKEN: "gho_mocktoken",
};

const mock = spawn(process.execPath, ["test/mock-github.mjs"], { env: { ...env, MOCK_PORT: String(MOCK) }, stdio: "inherit" });
const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], { env, stdio: ["ignore", "pipe", "inherit"] });
let appStdout = "";
app.stdout.on("data", (chunk) => (appStdout += chunk));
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

async function oauthFlow({ loginAs, clientId, redirectUri = CLAUDE_CB, preset, multi } = {}) {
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
    body: new URLSearchParams({ request: requestToken ?? "", decision: "approve", ...(preset ? { preset } : {}), ...(multi ? { multi: "1" } : {}) }),
  });
  const ghAuthorize = new URL(approve.headers.get("location"));
  const setCookies = approve.headers.getSetCookie().map((c) => c.split(";")[0]);
  const cookie = setCookies.find((c) => c.startsWith("ghmcp-consent=")) ?? "";
  const flowCookie = setCookies.find((c) => c.startsWith("ghmcp-flow-")) ?? "";
  if (loginAs) ghAuthorize.searchParams.set("login_as", loginAs);
  const ghRedirect = await fetch(ghAuthorize, { redirect: "manual" });
  const callbackUrl = ghRedirect.headers.get("location");
  const callback = await fetch(callbackUrl, { redirect: "manual", headers: { cookie: flowCookie } });
  return { client, verifier, consent, html, approve, ghAuthorize, callback, callbackUrl, cookie, flowCookie, authUrl, csrfCookie, requestToken };
}

// Seals and opens tokens exactly like the server (HKDF-derived key, JWE dir + A256GCM) to test tokens from earlier versions.
async function serverKey() {
  const enc = new TextEncoder();
  const ikm = await crypto.subtle.importKey("raw", enc.encode(env.GITHUB_CLIENT_SECRET), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: enc.encode("github-mcp/v1"), info: enc.encode("jwe") }, ikm, 256);
  return new Uint8Array(bits);
}
async function sealLikeServer(purpose, payload, ttl) {
  return new EncryptJWT({ ...payload, pur: purpose })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttl)
    .encrypt(await serverKey());
}
async function openLikeServer(token) {
  return (await jwtDecrypt(token, await serverKey())).payload;
}

/** Minimal cookie jar: keeps name=value pairs and applies deletions (Max-Age=0). */
function cookieJar() {
  const jar = new Map();
  return {
    update(res) {
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(";");
        const i = pair.indexOf("=");
        const name = pair.slice(0, i);
        if (/Max-Age=0/i.test(c)) jar.delete(name);
        else jar.set(name, pair.slice(i + 1));
      }
    },
    header: () => [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
    names: () => [...jar.keys()],
  };
}

async function exchangeCode(code, clientId, verifier, redirectUri = CLAUDE_CB) {
  const r = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier }),
  });
  return { status: r.status, body: await r.json() };
}

async function refreshWith(refreshToken, clientId) {
  const r = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId }),
  });
  return { status: r.status, body: await r.json() };
}

async function callTool(token, name, args = {}) {
  const r = await rpc(token, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } });
  const text = r.body?.result?.content?.[0]?.text ?? JSON.stringify(r.body);
  return { status: r.status, isError: Boolean(r.body?.result?.isError || r.body?.error), text };
}

async function postAccounts(jar, page, action) {
  const request = page.match(/name="request" value="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "";
  const res = await fetch(`${BASE}/oauth/accounts`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: jar.header(), "sec-fetch-site": "same-origin" },
    body: new URLSearchParams({ request, action }),
  });
  jar.update(res);
  return res;
}

async function githubRoundTrip(jar, ghAuthorize, loginAs) {
  const gh = new URL(ghAuthorize);
  if (loginAs) gh.searchParams.set("login_as", loginAs);
  const ghRedirect = await fetch(gh, { redirect: "manual" });
  const cb = await fetch(ghRedirect.headers.get("location"), { redirect: "manual", headers: { cookie: jar.header() } });
  jar.update(cb);
  return cb;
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

  const privacy = await fetch(`${BASE}/privacy`);
  ok(privacy.status === 200 && (await privacy.text()).includes("Política de privacidad"), "privacy policy page");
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
  ok(flow.ghAuthorize.searchParams.get("scope").includes("delete_repo") && flow.ghAuthorize.searchParams.get("scope").includes("admin:enterprise"), "default preset = Control total");

  console.log("— callback must finish in the browser that started the flow (login CSRF)");
  const replay = await oauthFlow();
  const noCookie = await fetch(replay.callbackUrl.replace(/code=[^&]+/, "code=mock-code-2"), { redirect: "manual" });
  ok(noCookie.status === 400 && (await noCookie.text()).includes("mismo navegador"), `callback without the flow cookie is rejected (${noCookie.status})`);
  const secondFlow = await oauthFlow();
  const crossed = await fetch(replay.callbackUrl, { redirect: "manual", headers: { cookie: secondFlow.flowCookie } });
  ok(crossed.status === 400, "callback with another flow's cookie is rejected");
  ok(/Max-Age=0/.test(replay.callback.headers.getSetCookie().join("\n")), "flow cookie is cleared after the callback");

  console.log("— input hardening");
  const tooMany = await fetch(`${BASE}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: Array.from({ length: 11 }, (_, i) => `http://localhost:${4000 + i}/callback`) }),
  });
  ok(tooMany.status === 400, "DCR rejects more than 10 redirect URIs");
  const huge = await fetch(`${BASE}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: [CLAUDE_CB], client_name: "x".repeat(70000) }),
  });
  ok(huge.status === 413, `oversized registration body is rejected (${huge.status})`);
  const bigToken = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "grant_type=refresh_token&refresh_token=" + "a".repeat(70000),
  });
  ok(bigToken.status === 413, `oversized token request is rejected (${bigToken.status})`);
  const weakPkce = new URL(flow.authUrl);
  weakPkce.searchParams.set("code_challenge", "short");
  const weakRes = await fetch(weakPkce, { redirect: "manual" });
  ok(weakRes.status === 302 && new URL(weakRes.headers.get("location")).searchParams.get("error") === "invalid_request", "malformed PKCE challenge is rejected");
  const evilCimdUser = await fetch(`${BASE}/oauth/authorize?response_type=code&client_id=${encodeURIComponent("https://claude.ai@evil.example/x")}&redirect_uri=${encodeURIComponent(CLAUDE_CB)}&code_challenge=${"a".repeat(43)}&code_challenge_method=S256`);
  ok(evilCimdUser.status === 400, "CIMD client_id with userinfo/host tricks is rejected");
  for (const bad of ["https://evil.claude.ai/oauth/x", "https://claude.ai/oauth/x?u=1", "https://anthropic.com/oauth/x", "https://claude.ai:8443/oauth/x"]) {
    const r = await fetch(`${BASE}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(bad)}&redirect_uri=${encodeURIComponent(CLAUDE_CB)}&code_challenge=${"a".repeat(43)}&code_challenge_method=S256`);
    ok(r.status === 400, `CIMD fetch limited to exact trusted hosts (${bad})`);
  }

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
  ok(flow.cookie.startsWith("ghmcp-consent=") && flow.approve.headers.getSetCookie().every((c) => /HttpOnly/i.test(c)), "approval sets HttpOnly consent + flow cookies");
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
  ok(cimd.html.includes("(claude.ai)") && cimd.html.includes("dirección local"), "consent names the CIMD host and warns about a loopback redirect");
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
  ok(init.status === 200 && init.body?.result?.serverInfo?.name === "github-total-control", `initialize (${init.status})`);
  ok(init.body?.result?.capabilities?.tools?.listChanged === false, "2025-era initialize advertises tools.listChanged=false");
  const list = await rpc(tokens.access_token, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  const tools = list.body?.result?.tools ?? [];
  ok(tools.length >= 80, `tools/list → ${tools.length} tools`);
  const del = tools.find((t) => t.name === "delete_repository");
  ok(del?.annotations?.destructiveHint === true && tools.find((t) => t.name === "get_me")?.annotations?.readOnlyHint === true, "annotations");
  const readNamed = tools.filter((t) => /(^(?!mark_).*_read$|^get_|^list_|^search_)/.test(t.name));
  const wrong = readNamed.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name);
  ok(wrong.length === 0, `every read/get/list/search tool is read-only (${wrong.join(", ") || "ok"})`);
  const untitled = tools.filter((t) => !t.title && !t.annotations?.title).map((t) => t.name);
  ok(untitled.length === 0, `every tool has a title (${untitled.join(", ") || "ok"})`);
  const notFlagged = tools.filter((t) => t.annotations?.readOnlyHint !== true && t.annotations?.destructiveHint !== true).map((t) => t.name);
  ok(notFlagged.length === 0, `every state-changing tool is annotated destructiveHint (${notFlagged.join(", ") || "ok"})`);
  const generic = tools.filter((t) => /^github_(api|graphql)_/.test(t.name));
  ok(generic.length === 4 && generic.every((t) => /https:\/\/docs\.github\.com\/(rest|graphql)/.test(t.description)), "custom query tools reference the GitHub API docs");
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
  r = await call("get_file_contents", { owner: "Ronald-Cifuentes", repo: "demo", path: "../../../user/keys" });
  ok(r.isError && r.text.includes("Invalid path parameter"), `path traversal in a path parameter is blocked (${r.text.slice(0, 80)})`);
  r = await call("create_or_update_file", { owner: "..", repo: "..", path: "user/following/x", content: "x", message: "m" });
  ok(r.isError && r.text.includes("Invalid path parameter"), "traversal through owner/repo is blocked");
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
  ok(r.isError && r.text.includes("use github_graphql_mutation"), "query tool rejects mutations");
  // Commas are insignificant in GraphQL, so this is a mutation too; a regular expression missed it.
  r = await call("github_graphql_query", { query: ",mutation { addStar(input:{starrableId:\"x\"}) { clientMutationId } }" });
  ok(r.isError && r.text.includes("use github_graphql_mutation"), "query tool rejects a mutation hidden behind a comma");
  r = await call("github_graphql_query", { query: "fragment F on Mutation { addStar(input:{starrableId:\"x#\"}) { clientMutationId } }\nmutation { ...F }" });
  ok(r.isError && r.text.includes("use github_graphql_mutation"), "query tool rejects a mutation hidden behind a '#' inside a string");
  r = await call("github_graphql_query", { query: "{ viewer { login } } # mutation { addStar }" });
  ok(!r.isError && r.text.includes("Ronald-Cifuentes"), "a comment that mentions a mutation is still a query");
  r = await call("github_graphql_query", { query: "{ viewer { login }" });
  ok(r.isError && r.text.includes("Invalid GraphQL document"), "an unparsable document is refused before reaching GitHub");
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
  // A client that asks to be told about tool-list changes, like Claude does.
  const client = new Client({ name: "sdk-e2e", version: "1.0.0" }, { listChanged: { tools: { onChanged: () => {} } } });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${refreshed.access_token}` } } }));
  ok(client.getServerCapabilities()?.tools?.listChanged === false, "server does not advertise tools.listChanged (static tool list)");
  ok(client._autoOpenedSubscription === undefined, "client opens no long-lived subscriptions/listen stream (serverless would hit the 60 s timeout)");
  const sdkTools = await client.listTools();
  ok(sdkTools.tools.length >= 80, `SDK listTools → ${sdkTools.tools.length}`);
  const sdkCall = await client.callTool({ name: "get_me", arguments: {} });
  ok(JSON.stringify(sdkCall).includes("Ronald-Cifuentes"), "SDK callTool get_me");
  await client.close();

  console.log("— the GitHub client never sends bodies or tokens outside GitHub");
  const outsideBefore = (await (await fetch(`http://127.0.0.1:${MOCK + 1}/__outside`)).json()).length;
  r = await call("github_api_write", { method: "POST", path: "/repos/Ronald-Cifuentes/demo/redirect-post", body: { secret: "s3cr3t-body" } });
  const outsideAfterPost = await (await fetch(`http://127.0.0.1:${MOCK + 1}/__outside`)).json();
  ok(r.isError && r.text.includes("not followed") && outsideAfterPost.length === outsideBefore, "a POST that GitHub redirects to another host is not followed");
  r = await call("github_api_read", { path: "/repos/Ronald-Cifuentes/demo/actions/jobs/1/logs", headers: { authorization: "Bearer caller-supplied" }, format: "text" });
  const outsideAfterGet = await (await fetch(`http://127.0.0.1:${MOCK + 1}/__outside`)).json();
  ok(!r.isError && outsideAfterGet.length > 0 && outsideAfterGet.every((x) => x.authorization === null), "a caller-supplied Authorization header is dropped and none reaches a host outside GitHub");

  console.log("— bounded request bodies");
  // Each oversized request goes on its own connection: a server that stops reading early would spoil a pooled socket.
  const rawPost = (path, headers, body, { chunked = false } = {}) =>
    new Promise((resolve) => {
      const rq = httpRequest(`${BASE}${path}`, {
        method: "POST",
        agent: false,
        headers: chunked ? headers : { ...headers, "content-length": Buffer.byteLength(body) },
      }, (rs) => {
        rs.resume();
        resolve(rs.statusCode);
      });
      rq.on("error", () => resolve("reset"));
      if (chunked) for (let i = 0; i < body.length; i += 16384) rq.write(body.slice(i, i + 16384));
      rq.end(chunked ? undefined : body);
    });
  const bigForm = "a=".padEnd(200 * 1024, "x");
  const chunkedToken = await rawPost("/oauth/token", { "content-type": "application/x-www-form-urlencoded" }, bigForm, { chunked: true });
  ok(chunkedToken === 413 || chunkedToken === "reset", `a chunked body without Content-Length is still capped at /oauth/token (${chunkedToken})`);
  const chunkedConsent = await rawPost("/oauth/authorize", { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" }, bigForm, { chunked: true });
  ok(chunkedConsent === 413 || chunkedConsent === "reset", `a chunked body is capped at the consent form too (${chunkedConsent})`);
  const largeBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { pad: "x".repeat(300 * 1024) } });
  const largeStatus = await rawPost("/mcp", { "content-type": "application/json", accept: "application/json, text/event-stream" }, largeBody);
  await new Promise((resolve) => setTimeout(resolve, 200));
  ok((largeStatus === 401 || largeStatus === "reset") && /\[mcp\] POST 401 rpc=\? auth=none/.test(appStdout), `a large unauthenticated body is not parsed just to log it (${largeStatus})`);

  console.log("— token revocation (RFC 7009)");
  for (const [label, token, expected] of [
    ["unknown token", "not-a-real-token", "revoke token not recognized"],
    ["valid access token", refreshed.access_token, "revoke login=Ronald-Cifuentes github=revoked"],
  ]) {
    const r = await fetch(`${BASE}/oauth/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "e2e-revoke" },
      body: new URLSearchParams({ token }),
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    ok(r.status === 200, `revoke ${label} → 200 (${r.status})`);
    ok(appStdout.includes(`[oauth] ${expected} ua=e2e-revoke`), `revoke ${label} leaves a log line`);
  }
  ok(!appStdout.includes(refreshed.access_token), "revoke logs never contain the token");
  ok(/\[mcp\] POST 200 rpc=tools\/list tools=101 auth=bearer/.test(appStdout), "logs name the JSON-RPC method and how many tools tools/list returns");
  ok(/rpc=tools\/call:secrets_write /.test(appStdout) && !appStdout.includes("s3cr3t-value"), "logs name the tool called but never its arguments");

  console.log("— several GitHub accounts in one connection");
  const consentHtml = (await oauthFlow()).html;
  ok(consentHtml.includes('name="multi"') && consentHtml.includes("Conectar varias cuentas"), "consent page offers linking several accounts");
  ok(consentHtml.includes("sin verificar"), "a dynamically registered client name is marked as unverified");
  ok(!consentHtml.includes("ronald-second") && consentHtml.includes("que autorizó quien administra"), "the public consent page does not list the allowed logins");
  const multi = await oauthFlow({ multi: true });
  ok(multi.ghAuthorize.searchParams.get("prompt") === "select_account", "linking several accounts asks GitHub for its account picker");
  const jar = cookieJar();
  jar.update(multi.callback);
  let page = await multi.callback.text();
  ok(multi.callback.status === 200 && page.includes("@Ronald-Cifuentes") && page.includes('action="/oauth/accounts"'), "after the first account the accounts page appears");
  ok(jar.names().some((n) => n.startsWith("ghmcp-acct-")) && multi.callback.headers.getSetCookie().filter((c) => c.startsWith("ghmcp-acct-0=")).every((c) => /HttpOnly/i.test(c) && /SameSite=Lax/i.test(c)), "linked accounts wait in sealed HttpOnly cookies");
  const forged = await fetch(`${BASE}/oauth/accounts`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
    body: new URLSearchParams({ request: page.match(/name="request" value="([^"]+)"/)[1].replace(/&amp;/g, "&"), action: "finish" }),
  });
  ok(forged.status === 403, `accounts form without its CSRF cookie is rejected (${forged.status})`);
  const replayed = await fetch(multi.callbackUrl, { redirect: "manual", headers: { cookie: jar.header() } });
  const replayedPage = await replayed.text();
  ok(replayed.status === 200 && replayedPage.includes("ya se había usado") && (replayedPage.match(/<li>/g) ?? []).length === 1, "replaying a used callback shows the linked accounts again without using the code");
  jar.update(replayed);
  page = replayedPage; // each accounts page carries a fresh CSRF value; act on the latest one
  const strangerReplay = await fetch(multi.callbackUrl, { redirect: "manual" });
  ok(strangerReplay.status === 400, `a callback replayed from another browser is still refused (${strangerReplay.status})`);
  let res = await postAccounts(jar, page, "add");
  const addGh = new URL(res.headers.get("location") ?? "http://x/");
  ok(res.status === 303 && addGh.pathname === "/login/oauth/authorize" && addGh.searchParams.get("prompt") === "select_account", "«add another account» goes back to GitHub's account picker");
  let cb = await githubRoundTrip(jar, addGh, "second");
  page = await cb.text();
  ok(cb.status === 200 && page.includes("@Ronald-Cifuentes") && page.includes("@Ronald-Second"), "the second account joins the list");
  res = await postAccounts(jar, page, "add");
  cb = await githubRoundTrip(jar, res.headers.get("location"), "second");
  page = await cb.text();
  ok((page.match(/<li>/g) ?? []).length === 2 && page.includes("ya estaba en la lista"), "adding the same account again does not duplicate it");
  res = await postAccounts(jar, page, "primary:1");
  page = await res.text();
  ok(page.indexOf("@Ronald-Second") < page.indexOf("@Ronald-Cifuentes") && page.includes("es ahora la cuenta principal"), "an account can be made primary");
  res = await postAccounts(jar, page, "primary:1");
  page = await res.text();
  res = await postAccounts(jar, page, "finish");
  const multiBack = new URL(res.headers.get("location") ?? "http://x/");
  ok(res.status === 303 && multiBack.origin + multiBack.pathname === CLAUDE_CB && multiBack.searchParams.get("code") && multiBack.searchParams.get("state") === "st-123", "finishing returns the code to Claude");
  ok(!jar.names().some((n) => n.startsWith("ghmcp-acct-")), "finishing clears the linked-account cookies");
  const multiTok = await exchangeCode(multiBack.searchParams.get("code"), multi.client.client_id, multi.verifier);
  ok(multiTok.status === 200 && multiTok.body.access_token, "token exchange with several accounts");
  const listed = await rpc(multiTok.body.access_token, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  const toolsByName = Object.fromEntries((listed.body?.result?.tools ?? []).map((t) => [t.name, t]));
  ok(toolsByName.get_me?.inputSchema?.properties?.account && toolsByName.create_repository?.inputSchema?.properties?.account, "every tool takes an optional account");
  ok(toolsByName.list_accounts && !toolsByName.list_accounts.inputSchema?.properties?.account && toolsByName.list_accounts.annotations?.readOnlyHint === true, "list_accounts covers all accounts and is read-only");
  r = await callTool(multiTok.body.access_token, "get_me");
  ok(!r.isError && r.text.includes('"login": "Ronald-Cifuentes"') && r.text.includes("Ronald-Second"), "get_me acts as the primary account and lists the linked ones");
  ok(r.text.includes("account=<login>"), "get_me explains how to pick an account (for clients with a cached tool list)");
  r = await callTool(multiTok.body.access_token, "get_me", { account: "@ronald-second" });
  ok(!r.isError && r.text.includes('"login": "Ronald-Second"'), "account= selects another linked account (case-insensitive, @ optional)");
  r = await callTool(multiTok.body.access_token, "create_repository", { name: "second-repo", account: "Ronald-Second" });
  ok(!r.isError && r.text.includes("Ronald-Second/second-repo"), "write tools act as the selected account");
  r = await callTool(multiTok.body.access_token, "get_me", { account: "nobody" });
  ok(r.isError && r.text.includes("not linked") && r.text.includes("Ronald-Second"), "an unknown account is refused and the linked ones are named");
  r = await callTool(multiTok.body.access_token, "get_me", { account: "../evil" });
  ok(r.isError, "account must look like a GitHub login");
  r = await callTool(multiTok.body.access_token, "list_accounts");
  ok(!r.isError && r.text.includes('"count": 2') && r.text.includes('"primary": true'), "list_accounts lists both accounts");
  const multiRef = await refreshWith(multiTok.body.refresh_token, multi.client.client_id);
  r = await callTool(multiRef.body.access_token ?? "", "get_me", { account: "Ronald-Second" });
  ok(multiRef.status === 200 && !r.isError && r.text.includes('"login": "Ronald-Second"'), "refresh keeps every linked account");
  const again2 = await fetch(multi.authUrl, { redirect: "manual", headers: { cookie: multi.cookie } });
  ok(again2.status === 302 && new URL(again2.headers.get("location")).searchParams.get("prompt") === "select_account", "a remembered «several accounts» choice goes straight to GitHub's account picker");
  const cancelFlow = await oauthFlow({ multi: true });
  const cancelJar = cookieJar();
  cancelJar.update(cancelFlow.callback);
  res = await postAccounts(cancelJar, await cancelFlow.callback.text(), "cancel");
  ok(res.status === 303 && new URL(res.headers.get("location")).searchParams.get("error") === "access_denied", "cancel returns access_denied to Claude");
  const tooBig = await callTool(multiTok.body.access_token, "github_api_read", { path: "/user", max_chars: 400000 });
  ok(tooBig.isError, "max_chars is capped below Claude's ~150,000-character limit");
  const revMulti = await fetch(`${BASE}/oauth/revoke`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: multiRef.body.refresh_token }),
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  ok(revMulti.status === 200 && /\[oauth\] revoke login=Ronald-Cifuentes github=revoked login=Ronald-Second github=revoked/.test(appStdout), "revoking the connection revokes every linked account at GitHub");

  console.log("— consent saved before multi-account support");
  // Rewrite a decision the server just saved into the format earlier versions used (no `m`).
  const savedConsent = await openLikeServer(decodeURIComponent(flow.cookie.slice("ghmcp-consent=".length)));
  const oldConsent = await sealLikeServer("consent", { e: savedConsent.e.map((entry) => ({ k: entry.k, p: "standard" })) }, 3600);
  const oldRes = await fetch(flow.authUrl, { redirect: "manual", headers: { cookie: `ghmcp-consent=${encodeURIComponent(oldConsent)}` } });
  const oldHtml = await oldRes.text();
  ok(oldRes.status === 200 && oldHtml.includes('name="multi"') && /value="standard" checked/.test(oldHtml), "an old saved decision shows the page once, with its preset preselected");

  console.log("— tokens issued before multi-account support");
  const v1Access = await sealLikeServer("access", { gt: "gho_mocktoken", gs: "repo", gl: "Ronald-Cifuentes", gi: 123, cid: flow.client.client_id, sc: "github" }, 3600);
  r = await callTool(v1Access, "get_me");
  ok(!r.isError && r.text.includes('"login": "Ronald-Cifuentes"') && r.text.includes('"linked_accounts"') && !r.text.includes("account_selection"), "an old access token still works");
  const v1Refresh = await sealLikeServer("refresh", { gt: "gho_mocktoken", gs: "repo", gl: "Ronald-Cifuentes", gi: 123, cid: flow.client.client_id, sc: "github" }, 3600);
  const v1Ref = await refreshWith(v1Refresh, flow.client.client_id);
  r = await callTool(v1Ref.body.access_token ?? "", "get_me");
  ok(v1Ref.status === 200 && !r.isError && r.text.includes("Ronald-Cifuentes"), "an old refresh token is upgraded to the new format");
  const expiredInside = await sealLikeServer("access", { a: [{ t: "gho_mocktoken", l: "Ronald-Cifuentes", i: 123, e: Math.floor(Date.now() / 1000) - 10 }], gt: "gho_mocktoken", gs: "repo", gl: "Ronald-Cifuentes", gi: 123, cid: flow.client.client_id, sc: "github" }, 3600);
  const expiredRpc = await rpc(expiredInside, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  ok(expiredRpc.status === 401, `an access token carrying an expired GitHub token answers 401 so Claude refreshes (${expiredRpc.status})`);

  console.log("— GitHub tokens that expire (8 h) are renewed with their refresh token");
  const exp = await oauthFlow({ loginAs: "expiring" });
  const expBack = new URL(exp.callback.headers.get("location") ?? "http://x/");
  const expTok = await exchangeCode(expBack.searchParams.get("code"), exp.client.client_id, exp.verifier);
  ok(expTok.status === 200 && expTok.body.expires_in <= 1500 && expTok.body.expires_in > 1400, `the access token ends before the GitHub token inside it (${expTok.body.expires_in}s)`);
  ok(/callback ok login=Ronald-Exp .*expiring=yes\(refreshable\)/.test(appStdout), "the callback records that GitHub issued a refreshable token");
  ok(/token issued \(authorization_code\) login=Ronald-Exp accounts=Ronald-Exp access_ttl=1[45]\d\ds github_expires=20\d\d-.+ refreshable=1\/1/.test(appStdout), "logs show the access token lifetime and the GitHub expiry");
  r = await callTool(expTok.body.access_token, "get_me");
  ok(!r.isError && r.text.includes("Ronald-Exp") && r.text.includes("token_expires_at"), "get_me shows when the GitHub token expires");
  const chain0 = await (await fetch(`http://127.0.0.1:${MOCK}/__chain`)).json();
  const exp1 = await refreshWith(expTok.body.refresh_token, exp.client.client_id);
  const chain1 = await (await fetch(`http://127.0.0.1:${MOCK}/__chain`)).json();
  ok(exp1.status === 200 && chain1.refreshCalls === chain0.refreshCalls + 1 && chain1.n === chain0.n + 1, "refresh renews the GitHub token with GitHub's refresh token");
  r = await callTool(exp1.body.access_token, "get_me");
  ok(!r.isError && r.text.includes("Ronald-Exp"), "the renewed GitHub token works");
  r = await callTool(expTok.body.access_token, "get_me");
  ok(r.isError && r.text.includes("Retry once"), "the replaced GitHub token is rejected with an actionable hint");
  const [c1, c2] = await Promise.all([refreshWith(exp1.body.refresh_token, exp.client.client_id), refreshWith(exp1.body.refresh_token, exp.client.client_id)]);
  const chain2 = await (await fetch(`http://127.0.0.1:${MOCK}/__chain`)).json();
  const [m1, m2] = await Promise.all([callTool(c1.body.access_token ?? "", "get_me"), callTool(c2.body.access_token ?? "", "get_me")]);
  ok(c1.status === 200 && c2.status === 200 && chain2.refreshCalls === chain1.refreshCalls + 1 && !m1.isError && !m2.isError, "two simultaneous refreshes use GitHub's single-use refresh token once and both work");
  const retry = await refreshWith(exp1.body.refresh_token, exp.client.client_id);
  r = await callTool(retry.body.access_token ?? "", "get_me");
  ok(retry.status === 200 && !r.isError, "a retried refresh (lost response) gets the same renewed token");
  await fetch(`http://127.0.0.1:${MOCK}/__chain/revoke`, { method: "POST" });
  const dead = await refreshWith(c1.body.refresh_token, exp.client.client_id);
  ok(dead.status === 400 && dead.body.error === "invalid_grant", "a GitHub refresh token GitHub rejects ends the connection with invalid_grant");

  console.log("— open access (ALLOWED_GITHUB_USERS=*): every user connects with their own account");
  const OPEN_PORT = 3997;
  extra.push(
    spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(OPEN_PORT)], {
      env: { ...env, PORT: String(OPEN_PORT), PUBLIC_BASE_URL: `http://localhost:${OPEN_PORT}`, ALLOWED_GITHUB_USERS: "*", GITHUB_EXPIRING_TOKENS: "true" },
      stdio: ["ignore", "ignore", "inherit"],
    }),
  );
  BASE = `http://localhost:${OPEN_PORT}`;
  await waitUp();
  const other = await oauthFlow({ loginAs: "other" });
  const otherBack = new URL(other.callback.headers.get("location") ?? "http://x/");
  ok(other.callback.status === 302 && otherBack.searchParams.get("code"), "another GitHub account can connect");
  ok(other.ghAuthorize.searchParams.get("scope").split(" ").includes("offline_access"), "GITHUB_EXPIRING_TOKENS=true asks GitHub for expiring tokens");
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
