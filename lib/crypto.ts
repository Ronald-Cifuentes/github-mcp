// Tokens sin estado: todo lo que el servidor necesita recordar viaja cifrado (JWE dir + A256GCM).
import { EncryptJWT, jwtDecrypt, base64url } from "jose";
import { config } from "./config";

const encoder = new TextEncoder();
let cachedKeys: { material: string; jwe: Uint8Array; mac: CryptoKey } | null = null;

function keyMaterial(): string {
  const material = config.tokenSecret || config.githubClientSecret;
  if (!material) {
    throw new Error(
      "Falta configuración: define GITHUB_CLIENT_SECRET (o TOKEN_SECRET) en las variables de entorno.",
    );
  }
  return material;
}

async function hkdf(material: string, info: string): Promise<Uint8Array> {
  const ikm = await crypto.subtle.importKey("raw", encoder.encode(material), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode("github-mcp/v1"), info: encoder.encode(info) },
    ikm,
    256,
  );
  return new Uint8Array(bits);
}

async function keys() {
  const material = keyMaterial();
  if (cachedKeys && cachedKeys.material === material) return cachedKeys;
  const jwe = await hkdf(material, "jwe");
  const macRaw = await hkdf(material, "hmac");
  const mac = await crypto.subtle.importKey("raw", macRaw as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
  cachedKeys = { material, jwe, mac };
  return cachedKeys;
}

export type Purpose = "client" | "authreq" | "ghstate" | "code" | "access" | "refresh" | "consent" | "pending";

export async function seal(purpose: Purpose, payload: Record<string, unknown>, ttlSeconds: number): Promise<string> {
  const { jwe } = await keys();
  return new EncryptJWT({ ...payload, pur: purpose })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttlSeconds)
    .encrypt(jwe);
}

export async function unseal<T extends Record<string, unknown>>(
  purpose: Purpose,
  token: string,
): Promise<T & { exp: number; iat: number }> {
  const { jwe } = await keys();
  if (token.length > 16384) throw new Error("token demasiado grande");
  const { payload } = await jwtDecrypt(token, jwe, {
    clockTolerance: 30,
    keyManagementAlgorithms: ["dir"],
    contentEncryptionAlgorithms: ["A256GCM"],
  });
  if (payload.pur !== purpose) throw new Error(`token con propósito inesperado (${String(payload.pur)})`);
  return payload as T & { exp: number; iat: number };
}

export async function tryUnseal<T extends Record<string, unknown>>(purpose: Purpose, token: string | null | undefined) {
  if (!token) return null;
  try {
    return await unseal<T>(purpose, token);
  } catch {
    return null;
  }
}

/** Secreto determinista para clientes registrados dinámicamente como confidenciales. */
export async function clientSecretFor(clientId: string): Promise<string> {
  const { mac } = await keys();
  const sig = await crypto.subtle.sign("HMAC", mac, encoder.encode(`client-secret:${clientId}`));
  return base64url.encode(new Uint8Array(sig));
}

export async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return base64url.encode(new Uint8Array(digest));
}

export function timingSafeEqual(a: string, b: string): boolean {
  const ab = encoder.encode(a);
  const bb = encoder.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}
