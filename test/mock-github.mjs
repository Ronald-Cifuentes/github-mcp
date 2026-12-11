// Mock of the parts of github.com / api.github.com used by the e2e test.
import http from "node:http";
import sodium from "libsodium-wrappers";

await sodium.ready;
const keypair = sodium.crypto_box_keypair();

const TOKEN = "gho_mocktoken";
const OTHER_TOKEN = "gho_othertoken";
const SECOND_TOKEN = "gho_secondtoken";
// An expiring-token chain like GitHub's: each refresh token works once and invalidates the previous access token.
const chain = { n: 1, access: "gho_exp_1", refresh: "ghr_exp_1", refreshCalls: 0, expiresIn: 1800 };
const expiringResponse = () => ({
  access_token: chain.access,
  refresh_token: chain.refresh,
  expires_in: chain.expiresIn,
  refresh_token_expires_in: 15897600,
  scope: "repo,workflow",
  token_type: "bearer",
});
const PORT = Number(process.env.MOCK_PORT || 4010);
const BLOB_PORT = PORT + 1;

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
};
const readBody = (req) =>
  new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });

const repoObj = (owner, name, extra = {}) => ({
  id: 1,
  node_id: "R_x",
  name,
  full_name: `${owner}/${name}`,
  private: true,
  visibility: "private",
  owner: { login: owner, id: 123, type: "User", site_admin: false, avatar_url: "x" },
  html_url: `https://github.com/${owner}/${name}`,
  url: `https://api.github.com/repos/${owner}/${name}`,
  clone_url: `https://github.com/${owner}/${name}.git`,
  ssh_url: `git@github.com:${owner}/${name}.git`,
  default_branch: "main",
  ...extra,
});

// Stands in for any host outside GitHub (blob storage, or an attacker's server).
const outside = [];
const blobServer = http.createServer((req, res) => {
  if (req.url === "/__outside") return json(res, 200, outside);
  outside.push({ method: req.method, url: req.url, authorization: req.headers.authorization ?? null });
  if (req.headers.authorization) return json(res, 400, { message: "Authorization must not be forwarded to blob storage" });
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("2026-12-09T10:00:00.0000000Z line one\n2026-12-09T10:00:01.0000000Z \x1b[31mError: boom\x1b[0m\n");
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const p = url.pathname;
  const body = await readBody(req);
  const auth = req.headers.authorization ?? "";
  const m = req.method;

  // ---- OAuth (web) ----
  if (p === "/login/oauth/authorize") {
    const redirect = new URL(url.searchParams.get("redirect_uri"));
    const codes = { other: "OTHERCODE", second: "SECONDCODE", expiring: "EXPCODE" };
    redirect.searchParams.set("code", codes[url.searchParams.get("login_as")] ?? "MOCKCODE");
    redirect.searchParams.set("state", url.searchParams.get("state"));
    res.writeHead(302, { location: redirect.toString() });
    return res.end();
  }
  if (p === "/login/oauth/access_token" && m === "POST") {
    const b = JSON.parse(body.toString() || "{}");
    if (b.client_id !== "mock-client" || b.client_secret !== "mock-secret-value-0123456789abcdef") return json(res, 200, { error: "incorrect_client_credentials" });
    if (b.code === "MOCKCODE") return json(res, 200, { access_token: TOKEN, scope: "repo,workflow,admin:org", token_type: "bearer" });
    if (b.code === "OTHERCODE") return json(res, 200, { access_token: OTHER_TOKEN, scope: "repo", token_type: "bearer" });
    if (b.code === "SECONDCODE") return json(res, 200, { access_token: SECOND_TOKEN, scope: "repo,workflow,admin:org", token_type: "bearer" });
    if (b.code === "EXPCODE") return json(res, 200, expiringResponse());
    if (b.grant_type === "refresh_token") {
      chain.refreshCalls++;
      if (b.refresh_token !== chain.refresh) return json(res, 200, { error: "bad_refresh_token", error_description: "The refresh token passed is incorrect or expired." });
      chain.n++;
      chain.access = `gho_exp_${chain.n}`;
      chain.refresh = `ghr_exp_${chain.n}`;
      await new Promise((r) => setTimeout(r, 150)); // lets concurrent refreshes overlap
      return json(res, 200, expiringResponse());
    }
    return json(res, 200, { error: "bad_verification_code" });
  }
  // Test hooks.
  if (p === "/__chain") return json(res, 200, { ...chain });
  if (p === "/__chain/revoke" && m === "POST") {
    chain.refresh = `ghr_revoked_${chain.n}`;
    return json(res, 200, {});
  }

  // ---- API ----
  if (p.startsWith("/applications/") && m === "DELETE") return json(res, 204);
  const token = auth.replace(/^Bearer /, "");
  const identities = {
    [TOKEN]: { login: "Ronald-Cifuentes", id: 123 },
    [OTHER_TOKEN]: { login: "intruder", id: 666 },
    [SECOND_TOKEN]: { login: "Ronald-Second", id: 456 },
    [chain.access]: { login: "Ronald-Exp", id: 789 },
  };
  const who = identities[token];
  if (!who) return json(res, 401, { message: "Bad credentials" });
  const login = who.login;

  if (p === "/user" && m === "GET") {
    const extraHeaders = token === chain.access ? { "github-authentication-token-expiration": new Date(Date.now() + chain.expiresIn * 1000).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC") } : {};
    return json(res, 200, { login, id: who.id, name: "Ronald", plan: { name: "pro" } }, { "x-oauth-scopes": "repo, workflow, admin:org", ...extraHeaders });
  }
  if (p === "/user/repos" && m === "POST") {
    const b = JSON.parse(body.toString());
    return json(res, 201, repoObj(login, b.name, { private: b.private, description: b.description }));
  }
  if (p === "/user/repos" && m === "GET") {
    const page = Number(url.searchParams.get("page") || 1);
    const items = page === 1 ? [repoObj(login, "a"), repoObj(login, "b")] : [repoObj(login, "c")];
    const headers = page === 1 ? { link: `<http://127.0.0.1:${PORT}/user/repos?per_page=100&page=2>; rel="next"` } : {};
    return json(res, 200, items, headers);
  }
  if (p === "/repos/Ronald-Cifuentes/demo" && m === "GET") return json(res, 200, repoObj(login, "demo"));
  if (p === "/repos/Ronald-Cifuentes/demo/actions/secrets/public-key")
    return json(res, 200, { key_id: "kid-1", key: sodium.to_base64(keypair.publicKey, sodium.base64_variants.ORIGINAL) });
  const secretMatch = p.match(/^\/repos\/Ronald-Cifuentes\/demo\/actions\/secrets\/([A-Z_]+)$/);
  if (secretMatch && m === "PUT") {
    const b = JSON.parse(body.toString());
    try {
      const plain = sodium.crypto_box_seal_open(sodium.from_base64(b.encrypted_value, sodium.base64_variants.ORIGINAL), keypair.publicKey, keypair.privateKey);
      if (sodium.to_string(plain) !== "s3cr3t-value") return json(res, 422, { message: "decrypted value mismatch" });
    } catch {
      return json(res, 422, { message: "could not decrypt" });
    }
    if (b.key_id !== "kid-1") return json(res, 422, { message: "bad key id" });
    return json(res, 201, {});
  }
  if (p === "/repos/Ronald-Cifuentes/demo/git/ref/heads/main") return json(res, 200, { ref: "refs/heads/main", object: { sha: "c1", type: "commit" } });
  if (p === "/repos/Ronald-Cifuentes/demo/git/commits/c1") return json(res, 200, { sha: "c1", tree: { sha: "t1" } });
  if (p === "/repos/Ronald-Cifuentes/demo/git/trees" && m === "POST") {
    const b = JSON.parse(body.toString());
    if (b.base_tree !== "t1" || !Array.isArray(b.tree) || b.tree.length < 2) return json(res, 422, { message: "bad tree" });
    return json(res, 201, { sha: "t2" });
  }
  if (p === "/repos/Ronald-Cifuentes/demo/git/commits" && m === "POST") {
    const b = JSON.parse(body.toString());
    if (b.tree !== "t2" || b.parents?.[0] !== "c1") return json(res, 422, { message: "bad commit" });
    return json(res, 201, { sha: "c2", html_url: "https://github.com/Ronald-Cifuentes/demo/commit/c2" });
  }
  if (p === "/repos/Ronald-Cifuentes/demo/git/refs/heads/main" && m === "PATCH") return json(res, 200, { object: { sha: "c2" } });
  if (p === "/repos/Ronald-Cifuentes/demo/redirect-post" && m === "POST") {
    res.writeHead(307, { location: `http://127.0.0.1:${BLOB_PORT}/collect` });
    return res.end();
  }
  if (p === "/repos/Ronald-Cifuentes/demo/actions/jobs/1/logs") {
    res.writeHead(302, { location: `http://127.0.0.1:${BLOB_PORT}/logs/1.txt` });
    return res.end();
  }
  if (p === "/repos/Ronald-Cifuentes/demo/contents/README.md" && m === "GET")
    return json(res, 200, { type: "file", path: "README.md", sha: "s1", size: 5, content: Buffer.from("hola\n").toString("base64"), encoding: "base64" });
  if (p === "/graphql" && m === "POST") {
    const b = JSON.parse(body.toString());
    if (/viewer/.test(b.query)) return json(res, 200, { data: { viewer: { login } } });
    return json(res, 200, { errors: [{ message: "unknown field" }] });
  }
  if (p === "/search/repositories") return json(res, 200, { total_count: 1, incomplete_results: false, items: [repoObj("octo", "hello")] });
  return json(res, 404, { message: "Not Found", documentation_url: "https://docs.github.com/rest" });
});

server.listen(PORT, "127.0.0.1");
blobServer.listen(BLOB_PORT, "127.0.0.1");
console.log(`mock github on ${PORT} (blob ${BLOB_PORT})`);
