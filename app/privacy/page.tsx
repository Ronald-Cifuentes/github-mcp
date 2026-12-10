import type { CSSProperties } from "react";

export const metadata = { title: "Privacidad · GitHub Total Control" };

const box: CSSProperties = { maxWidth: 760, margin: "0 auto", padding: "32px 20px 64px" };
const h2: CSSProperties = { fontSize: 18, marginTop: 28 };

export default function Privacy() {
  return (
    <main style={box}>
      <h1>Política de privacidad</h1>
      <p style={{ color: "#9198a1" }}>Servidor MCP de código abierto: https://github.com/Ronald-Cifuentes/github-mcp · English below.</p>

      <h2 style={h2}>Qué datos se procesan</h2>
      <ul>
        <li>
          <b>Tus tokens de GitHub</b>: GitHub los emite cuando autorizas la app (uno por cuenta que vincules y, si GitHub emite
          tokens que caducan, también su token de renovación). El servidor no los guarda: viajan cifrados (AES-256-GCM) dentro de los
          tokens que guarda tu cliente MCP (por ejemplo, Claude) y solo se descifran en memoria para llamar a la API de GitHub o renovarlos.
        </li>
        <li>
          <b>Tu usuario y tu ID de GitHub</b> (de cada cuenta vinculada) y los permisos concedidos: van dentro de esos mismos tokens
          cifrados.
        </li>
        <li>
          <b>Lo que pides a GitHub</b>: las peticiones y respuestas pasan por el servidor de forma transitoria; no se almacenan.
        </li>
        <li>
          <b>Registros técnicos</b> (Vercel): eventos de conexión con tu usuario de GitHub y los permisos concedidos, y por cada
          petición MCP el método (por ejemplo <code>tools/list</code> o el nombre de la herramienta llamada), el código de respuesta y el
          agente de usuario. Nunca tokens, argumentos ni contenido. Se conservan según la
          retención de registros de Vercel.
        </li>
        <li>
          <b>Cookies</b> del dominio del servidor, todas HttpOnly: la decisión de permisos recordada (cifrada, 1 año), la protección
          CSRF del formulario (24 h), la que liga el inicio y el final del login al mismo navegador (15 min) y, solo mientras vinculas
          varias cuentas, una cookie cifrada por cuenta ya autorizada (15 min; se borran al terminar o cancelar). No hay analítica ni
          seguimiento.
        </li>
      </ul>

      <h2 style={h2}>Para qué</h2>
      <p>Únicamente para autenticarte con GitHub y ejecutar, con tus propios permisos, las acciones que tu cliente MCP solicita.</p>

      <h2 style={h2}>Terceros</h2>
      <p>GitHub (la API que se usa), Vercel (alojamiento y registros) y tu cliente MCP, que guarda los tokens del servidor.</p>

      <h2 style={h2}>Retención y control</h2>
      <ul>
        <li>No hay base de datos: el servidor no guarda nada tuyo entre peticiones.</li>
        <li>
          Revoca el acceso cuando quieras en{" "}
          <a href="https://github.com/settings/applications" style={{ color: "inherit" }}>
            github.com/settings/applications
          </a>
          ; los tokens del servidor dejan de funcionar con GitHub de inmediato.
        </li>
        <li>
          Borra la decisión de permisos recordada en <a href="/oauth/forget" style={{ color: "inherit" }}>/oauth/forget</a>.
        </li>
      </ul>

      <h2 style={h2}>Contacto</h2>
      <p>
        Dudas o soporte:{" "}
        <a href="https://github.com/Ronald-Cifuentes/github-mcp/issues" style={{ color: "inherit" }}>
          issues del repositorio
        </a>
        . Problemas de seguridad: reporte privado de vulnerabilidades en la pestaña Security del repositorio.
      </p>

      <hr style={{ margin: "36px 0", borderColor: "#3d444d" }} />
      <h1 style={{ fontSize: 22 }}>Privacy policy (English)</h1>
      <p>
        The server stores nothing between requests. Your GitHub OAuth tokens (one per linked account, plus GitHub's refresh token when
        GitHub issues expiring tokens) are kept only encrypted (AES-256-GCM) inside the tokens held by your MCP client and are decrypted
        in memory to call the GitHub API or renew them. Requests and responses pass through transiently.
        Vercel runtime logs record connection events (GitHub login and granted scopes) and per-request MCP method (such as the name of
        the tool called), status and user agent, never tokens, arguments or content. Cookies are HttpOnly and limited to remembered consent (1 year), CSRF protection (24 h) and binding the
        login to the same browser (15 min) and, only while you link several accounts, one encrypted cookie per authorized account
        (15 min, deleted when you finish or cancel); no analytics or tracking. Third parties: GitHub, Vercel and your MCP client. Revoke access
        at github.com/settings/applications. Contact: the repository issues; security reports through private vulnerability reporting.
      </p>
    </main>
  );
}
