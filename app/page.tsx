import { headers } from "next/headers";
import type { CSSProperties, ReactNode } from "react";
import { claudeInstallLink, config, MCP_PATH } from "@/lib/config";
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
  const ready = config.oauthConfigured;

  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: "32px 20px 64px" }}>
      <h1 style={{ marginBottom: 4 }}>GitHub Total Control</h1>
      <p style={{ color: "#9198a1", marginTop: 0 }}>
        {ALL_TOOLS.length} herramientas: las del servidor oficial de GitHub más acceso completo a la API REST y GraphQL.
      </p>

      <section style={card}>
        <h2 style={{ marginTop: 0, fontSize: 18 }}>Estado</h2>
        <ul style={{ padding: 0, margin: 0 }}>
          <Check ok={config.oauthConfigured}>GitHub OAuth App configurada (GITHUB_CLIENT_ID y GITHUB_CLIENT_SECRET)</Check>
          <Check ok>
            Acceso:{" "}
            {config.openAccess
              ? "abierto: cualquier persona se conecta con su propia cuenta de GitHub y solo usa sus propios permisos"
              : `restringido a ${config.allowedUsers.join(", ")} (ALLOWED_GITHUB_USERS)`}
          </Check>
          <Check ok={Boolean(config.baseUrl)}>URL pública fija: {config.baseUrl ?? "(se usa la de la petición)"}</Check>
        </ul>
      </section>

      {ready && (
        <section style={card}>
          <h2 style={{ marginTop: 0, fontSize: 18 }}>Usar este MCP (cualquier persona)</h2>
          <a
            href={claudeInstallLink(base)}
            style={{ display: "block", textAlign: "center", textDecoration: "none", fontWeight: 600, padding: "12px 14px", borderRadius: 8, background: "#238636", color: "#fff", margin: "8px 0 12px" }}
          >
            Agregar a Claude
          </a>
          <ol style={{ paddingLeft: 20 }}>
            <li>
              El botón abre claude.ai con el formulario lleno; pulsa <b>Add</b>. (A mano: Customize → Connectors → <b>Add custom connector</b> →{" "}
              <code style={code}>{`${base}${MCP_PATH}`}</code>.) Agregarlo desde la app móvil está en beta; si falla, hazlo desde claude.ai en el navegador o desde Claude Desktop.
            </li>
            <li>
              Pulsa <b>Connect</b>, elige <b>Control total</b> o <b>Estándar</b> (y, si quieres, <b>Conectar varias cuentas de GitHub</b>), y
              autoriza con <b>tu</b> GitHub. No hay que crear nada más; las siguientes conexiones no vuelven a preguntar.
            </li>
          </ol>
          <p style={{ color: "#9198a1", fontSize: 14, marginBottom: 0 }}>
            ¿Organizaciones? GitHub bloquea por defecto las OAuth Apps en organizaciones nuevas: en la pantalla de GitHub pulsa{" "}
            <b>Grant</b> (si eres owner) o <b>Request</b>. Para cambiar de nivel de permisos abre{" "}
            <a href="/oauth/forget" style={{ color: "inherit" }}>
              /oauth/forget
            </a>{" "}
            y reconecta el conector. Revocar: <a href="https://github.com/settings/applications" style={{ color: "inherit" }}>github.com/settings/applications</a>.
          </p>
        </section>
      )}

      <section style={card}>
        <h2 style={{ marginTop: 0, fontSize: 18 }}>{ready ? "Desplegar tu propia copia (opcional)" : "Configuración"}</h2>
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
            <code style={code}>GITHUB_CLIENT_SECRET</code> (y, si quieres restringir el acceso, <code style={code}>ALLOWED_GITHUB_USERS</code>) y
            vuelve a desplegar. Esto lo hace solo quien despliega el servidor, una vez.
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
      <p style={{ color: "#9198a1", fontSize: 14, marginTop: 24 }}>
        <a href="https://github.com/Ronald-Cifuentes/github-mcp" style={{ color: "inherit" }}>Código fuente</a> ·{" "}
        <a href="/privacy" style={{ color: "inherit" }}>Privacidad</a> ·{" "}
        <a href="https://github.com/Ronald-Cifuentes/github-mcp/blob/main/SECURITY.md" style={{ color: "inherit" }}>Seguridad</a>
        <br />
        Proyecto independiente y de código abierto; no está afiliado ni respaldado por GitHub ni por Anthropic.
      </p>
    </main>
  );
}
