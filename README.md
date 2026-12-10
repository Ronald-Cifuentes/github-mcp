# GitHub Total Control

Proyecto independiente y de código abierto; no está afiliado ni respaldado por GitHub ni por Anthropic.

> **English:** an open-source remote MCP server that lets Claude (or any MCP client) operate GitHub with each user's own account
> through OAuth: 101 tools plus full REST/GraphQL access, and several GitHub accounts in one connection (every tool takes an optional
> `account`). GitHub tokens that expire (8 h) are renewed automatically. Use the hosted instance at `https://mcp-github.vercel.app/mcp`, or deploy
> your own copy with the button below (you'll need a GitHub OAuth App). Security model and known limits: [SECURITY.md](SECURITY.md).
> Privacy: <https://mcp-github.vercel.app/privacy>. Not affiliated with GitHub or Anthropic.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FRonald-Cifuentes%2Fgithub-mcp&env=GITHUB_CLIENT_ID,GITHUB_CLIENT_SECRET,TOKEN_SECRET&envDescription=GitHub%20OAuth%20App%20client%20ID%20and%20secret%2C%20plus%20a%20long%20random%20TOKEN_SECRET&envLink=https%3A%2F%2Fgithub.com%2FRonald-Cifuentes%2Fgithub-mcp%2Fblob%2Fmain%2FSECURITY.md&project-name=github-mcp&repository-name=github-mcp)

Servidor [MCP](https://modelcontextprotocol.io) para que Claude controle **todo GitHub** con tu cuenta. Reúne en un solo conector:

- **Las herramientas del servidor oficial de GitHub** (mismos nombres: `get_file_contents`, `push_files`, `issue_write`, `pull_request_read`, `actions_list`…).
- **Lo que al oficial le falta**: editar la configuración del repo, transferirlo, colaboradores, ramas protegidas, webhooks, deploy keys, *secrets* cifrados, variables de Actions, GitHub Pages, releases y subida de assets.
- **Acceso universal a la API**: `github_api_read` / `github_api_write` llaman a cualquier endpoint REST, `github_graphql_query` / `github_graphql_mutation` a GraphQL, y `github_find_endpoints` / `github_endpoint_details` buscan entre las ~1300 operaciones de la [descripción OpenAPI oficial](https://github.com/github/rest-api-description). Si la API de GitHub lo permite a tu usuario, este servidor lo puede hacer.

101 herramientas en total, separadas en lectura (marcadas `readOnlyHint`: Claude puede ejecutarlas sin pedir confirmación) y escritura (marcadas para que Claude pida confirmación). Se despliega en **Vercel** y se conecta a **claude.ai, Claude Desktop, la app móvil y Claude Code**.

## Usarlo (cualquier persona)

1. Abre el enlace de instalación (formulario ya lleno): <https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=GitHub%20Total%20Control&connectorUrl=https%3A%2F%2Fmcp-github.vercel.app%2Fmcp> y pulsa **Add**. A mano: *Customize → Connectors* → **Add custom connector** → `https://mcp-github.vercel.app/mcp` (en *OAuth client* deja **Use Claude's published identity**). Agregar conectores desde la app móvil está en beta; si falla, hazlo desde claude.ai en el navegador o desde Claude Desktop.
2. Pulsa **Connect**, elige el nivel de permisos (y, si quieres, **Conectar varias cuentas de GitHub**) y autoriza con **tu** GitHub:
   - **Control total** (por defecto): todo lo que tu cuenta puede hacer, incluido borrar repos y administrar organizaciones, webhooks y llaves.
   - **Estándar**: repos, archivos, PRs, issues, Actions, proyectos, gists y notificaciones; sin borrar repos ni administrar organizaciones.
3. Las siguientes conexiones desde el mismo navegador no vuelven a mostrar la pantalla de permisos (y GitHub tampoco, si ya autorizaste esos permisos).

Para cambiar de nivel o activar varias cuentas: abre `https://mcp-github.vercel.app/oauth/forget` y vuelve a conectar el conector.

### Varias cuentas de GitHub en una conexión

En la pantalla de permisos marca **Conectar varias cuentas de GitHub**. Tras autorizar la primera aparece una lista con
**Añadir otra cuenta de GitHub**: GitHub muestra su selector de cuentas (`prompt=select_account`), eliges otra cuenta o entras con
otra, y vuelves a la lista. Puedes quitar cuentas o elegir la principal antes de **Terminar** (hasta 8 por conexión).

- `list_accounts` muestra las cuentas vinculadas (login, scopes, caducidad del token).
- Todas las demás herramientas aceptan `account` (login de GitHub) para actuar con esa cuenta; sin él usan la principal.
- Para añadir o quitar cuentas más tarde, desconecta y vuelve a conectar el conector.

**Organizaciones**: GitHub activa por defecto las restricciones de OAuth Apps en organizaciones nuevas. En la pantalla de autorización de GitHub pulsa **Grant** junto a la organización (si eres owner) o **Request** (un owner debe aprobarla); si no, Claude no verá sus repos privados.

Nada más: no hay que crear tokens ni variables. Cada persona autoriza con su propia cuenta y Claude actúa **solo con los permisos de esa persona**; nadie usa las credenciales de otro. La OAuth App configurada en el servidor es solo la identidad del servidor ante GitHub (como el botón «Sign in with GitHub» de cualquier web) y la crea una única vez quien lo despliega.

## Seguridad

Detalle completo, límites conocidos y cómo reportar vulnerabilidades: [SECURITY.md](SECURITY.md). Privacidad: <https://mcp-github.vercel.app/privacy>.

- **OAuth 2.1 con GitHub como identidad**: Claude obtiene un token propio del servidor (cifrado, ligado a tu usuario); el token de GitHub nunca se expone.
- **Cada usuario usa su propia cuenta**: el servidor guarda el token de GitHub de cada persona solo dentro de su propio token cifrado. Opcionalmente, `ALLOWED_GITHUB_USERS` restringe quién puede conectarse (vacío o `*` = cualquiera); las cuentas no permitidas se rechazan y su token se revoca.
- Redirecciones permitidas solo hacia Claude (`https://claude.ai/api/mcp/auth_callback`) y loopback (Claude Code). PKCE S256 obligatorio.
- Pantalla de consentimiento propia por cliente (requisito de MCP para servidores proxy): muestra el cliente, los scopes de GitHub y la URL de retorno; protegida contra CSRF (cookie `SameSite=Strict` + valor ligado a la solicitud) y contra iframes. La decisión se recuerda un año en una cookie cifrada, ligada a ese cliente y esa URL de retorno exactos.
- Tokens del servidor: acceso 1 hora, refresh 90 días (se renueva al usarse). En cada refresh se comprueba de nuevo el token de GitHub, así que revocar la app en GitHub corta el acceso.
- Tokens de GitHub que caducan: las OAuth Apps creadas desde agosto de 2026 emiten por defecto tokens de 8 horas con un refresh token de un solo uso. El servidor guarda ese refresh token (cifrado, dentro del token de Claude), renueva el de GitHub antes de que caduque y nunca entrega a Claude un token que dure más que el de GitHub que lleva dentro. Si GitHub rechaza la renovación, Claude pide volver a conectar.
- Sin base de datos: códigos y tokens viajan cifrados (JWE A256GCM) con una clave derivada de `TOKEN_SECRET` (o del client secret).
- El token de GitHub solo se envía a `api.github.com`/`uploads.github.com`; en redirecciones a otros hosts (logs, artefactos) se elimina.
- Las herramientas destructivas están marcadas como tales para que Claude pida confirmación; puedes bloquear las que quieras en *Customize → Connectors*.
- Revocar todo: borra la autorización en <https://github.com/settings/applications> o cambia `TOKEN_SECRET`. Revocar la conexión desde el cliente (RFC 7009) revoca en GitHub el token de cada cuenta vinculada.

## Desplegar tu propia copia en Vercel (solo quien opera el servidor, una vez)

1. **Importa el repo** con el botón *Deploy with Vercel* de arriba o en <https://vercel.com/new> (framework: Next.js, sin cambios). Anota el dominio de producción, p. ej. `https://github-mcp-xxxx.vercel.app`.
2. **Crea una GitHub OAuth App** en <https://github.com/settings/applications/new>:
   - *Homepage URL*: `https://TU-DOMINIO`
   - *Authorization callback URL*: `https://TU-DOMINIO/oauth/callback`
   - Pulsa *Generate a new client secret*. Puedes dejar marcada la caducidad de tokens (*Expire user authorization tokens*): el servidor los renueva solo.
3. **Variables de entorno** en Vercel → *Settings → Environment Variables* (los valores no secretos, `ALLOWED_GITHUB_USERS` y `GITHUB_CLIENT_ID`, también pueden ir en `mcp.config.json`; las variables de entorno tienen prioridad):

   | Variable | Valor |
   | --- | --- |
   | `GITHUB_CLIENT_ID` | Client ID de la OAuth App |
   | `GITHUB_CLIENT_SECRET` | Client secret de la OAuth App |
   | `ALLOWED_GITHUB_USERS` | *(opcional)* restringe el acceso a estos usuarios (separados por coma); vacío o `*` = cualquiera |
   | `TOKEN_SECRET` | *(recomendado)* cadena aleatoria larga, p. ej. `openssl rand -base64 48` |

4. **Redeploy** (*Deployments → … → Redeploy*). La página principal del dominio muestra el estado y las URLs exactas.

## Conectar

- **claude.ai / Desktop**: *Customize → Connectors → Add custom connector*, URL `https://TU-DOMINIO/mcp`, y *Connect*. Autoriza en GitHub y listo; el conector queda disponible en todos tus chats, también en la app móvil (agregarlo desde el móvil está en beta).
- **Claude Code**: `claude mcp add --transport http github https://TU-DOMINIO/mcp` y luego `/mcp` para iniciar sesión.

## Variables opcionales

| Variable | Uso |
| --- | --- |
| `PUBLIC_BASE_URL` | URL pública fija (por defecto el dominio de producción de Vercel) |
| `GITHUB_OAUTH_SCOPES` | Scopes del nivel «Control total» (por defecto: todos los necesarios para controlarlo todo) |
| `GITHUB_OAUTH_SCOPES_STANDARD` | Scopes del nivel «Estándar» |
| `ACCESS_TOKEN_TTL_SECONDS` / `REFRESH_TOKEN_TTL_SECONDS` | Vida de los tokens (1 hora / 90 días) |
| `MCP_API_KEYS` + `GITHUB_TOKEN` | Modo alternativo sin OAuth: clientes que envían `Authorization: Bearer <clave>` usan el PAT `GITHUB_TOKEN` |
| `ALLOWED_REDIRECT_URIS` | Redirecciones OAuth extra (otros clientes MCP) |
| `GITHUB_API_URL`, `GITHUB_UPLOADS_URL`, `GITHUB_WEB_URL` | GitHub Enterprise |
| `MAX_OUTPUT_CHARS` | Tamaño de cada respuesta (60 000 por defecto; cada llamada puede pedir hasta 140 000 con `max_chars`, por debajo del límite de ~150 000 caracteres de Claude) |
| `GITHUB_EXPIRING_TOKENS` | `true` pide a GitHub tokens que caducan (añade `offline_access`) aunque la OAuth App no los exija |
| `GITHUB_RENEW_MARGIN_SECONDS` | Renueva el token de GitHub en el refresh del cliente cuando le queda menos de esto (7200). Un valor ≥ 28800 renueva en cada refresh, útil para probar la renovación |

## Desarrollo

```bash
npm install
npm run build && npm test   # pruebas de punta a punta contra un GitHub simulado
npm run catalog             # regenera lib/catalog/rest-catalog.json desde la OpenAPI oficial
```

Hecho con Next.js, [`mcp-handler`](https://github.com/vercel-labs/mcp-handler) y el SDK v2 de MCP.
