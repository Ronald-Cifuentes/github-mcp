import { headers } from "next/headers";
import type { CSSProperties, ReactNode } from "react";
import { config, MCP_PATH } from "@/lib/config";
import { ALL_TOOLS } from "@/lib/tools";

export const dynamic = "force-dynamic";

const card: CSSProperties = { background: "#151b23", border: "1px solid #3d444d", borderRadius: 12, padding: "18px 20px", marginTop: 16 };
const code: CSSProperties = { background: "#0d1117", border: "1px solid #3d444d", borderRadius: 6, padding: "2px 6px", fontSize: 14, wordBreak: "break-all" };

function Check({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <li style={{ listStyle: "none", margin: "6px 0" }}>
      <span style={{ color: ok ? "#3fb950" : "#f85149", fontWeight: 700 }}>{ok ? "✓" : "✗"}</span> {children}
    </li>
  );
}

export default async function Home() {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const base = config.baseUrl ?? `${proto}://${host}`;
  const ready = config.oauthConfigured && config.allowedUsers.length > 0;

  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: "32px 20px 64px" }}>
      <h1 style={{ marginBottom: 4 }}>GitHub MCP · servidor unificado</h1>
      <p style={{ color: "#9198a1", marginTop: 0 }}>
        {ALL_TOOLS.length} herramientas: las del servidor oficial de GitHub más acceso completo a la API REST y GraphQL.
      </p>

      <section style={card}>
        <h2 style={{ marginTop: 0, fontSize: 18 }}>Estado</h2>
        <ul style={{ padding: 0, margin: 0 }}>
          <Check ok={config.oauthConfigured}>GitHub OAuth App configurada (GITHUB_CLIENT_ID y GITHUB_CLIENT_SECRET)</Check>
          <Check ok={config.allowedUsers.length > 0}>
            Cuentas permitidas (ALLOWED_GITHUB_USERS): {config.allowedUsers.length ? config.allowedUsers.join(", ") : "ninguna"}
          </Check>
          <Check ok={Boolean(config.baseUrl)}>URL pública fija: {config.baseUrl ?? "(se usa la de la petición)"}</Check>
        </ul>
      </section>

      <section style={card}>
        <h2 style={{ marginTop: 0, fontSize: 18 }}>{ready ? "Conectar en Claude" : "Configuración"}</h2>
        <ol style={{ paddingLeft: 20 }}>
          <li>
            Crea una OAuth App en{" "}
            <a style={{ color: "#4493f8" }} href="https://github.com/settings/applications/new">
              github.com/settings/applications/new
            </a>{" "}
            con <b>Homepage URL</b> <code style={code}>{base}</code> y <b>Authorization callback URL</b>{" "}
            <code style={code}>{`${base}/oauth/callback`}</code>. Genera un <i>client secret</i>.
          </li>
          <li>
            En Vercel → Settings → Environment Variables define <code style={code}>GITHUB_CLIENT_ID</code>,{" "}
            <code style={code}>GITHUB_CLIENT_SECRET</code> y <code style={code}>ALLOWED_GITHUB_USERS</code> (tu usuario de GitHub) y vuelve a
            desplegar.
          </li>
          <li>
            En Claude → Customize → Connectors → <b>Add custom connector</b>, pega <code style={code}>{`${base}${MCP_PATH}`}</code> y pulsa{" "}
            <b>Connect</b>.
          </li>
        </ol>
      </section>

      <section style={card}>
        <h2 style={{ marginTop: 0, fontSize: 18 }}>Endpoints</h2>
        <ul style={{ paddingLeft: 20 }}>
          <li>
            MCP: <code style={code}>{`${base}${MCP_PATH}`}</code>
          </li>
          <li>
            Metadatos OAuth: <code style={code}>{`${base}/.well-known/oauth-authorization-server`}</code>
          </li>
        </ul>
      </section>
    </main>
  );
}
