# GitHub MCP · servidor unificado

Servidor [MCP](https://modelcontextprotocol.io) para que Claude controle **todo GitHub** con tu cuenta. Reúne en un solo conector:

- **Las herramientas del servidor oficial de GitHub** (mismos nombres: `get_file_contents`, `push_files`, `issue_write`, `pull_request_read`, `actions_list`…).
- **Lo que al oficial le falta**: editar la configuración del repo, transferirlo, colaboradores, ramas protegidas, webhooks, deploy keys, *secrets* cifrados, variables de Actions, GitHub Pages, releases y subida de assets.
- **Acceso universal a la API**: `github_api_read` / `github_api_write` llaman a cualquier endpoint REST, `github_graphql_query` / `github_graphql_mutation` a GraphQL, y `github_find_endpoints` / `github_endpoint_details` buscan entre las ~1300 operaciones de la [descripción OpenAPI oficial](https://github.com/github/rest-api-description). Si la API de GitHub lo permite a tu usuario, este servidor lo puede hacer.

91 herramientas en total. Se despliega en **Vercel** y se conecta a **claude.ai, Claude Desktop, la app móvil y Claude Code**.

## Usarlo (cualquier persona)

1. En Claude → *Customize → Connectors* → **Add custom connector**, pega `https://mcp-github.vercel.app/mcp`.
2. Pulsa **Connect**, inicia sesión con **tu** GitHub y pulsa **Authorize**.

Nada más: no hay que crear tokens ni variables. Cada persona autoriza con su propia cuenta y Claude actúa **solo con los permisos de esa persona**; nadie usa las credenciales de otro. La OAuth App configurada en el servidor es solo la identidad del servidor ante GitHub (como el botón «Sign in with GitHub» de cualquier web) y la crea una única vez quien lo despliega.

## Seguridad

- **OAuth 2.1 con GitHub como identidad**: Claude obtiene un token propio del servidor (cifrado, ligado a tu usuario); el token de GitHub nunca se expone.
- **Cada usuario usa su propia cuenta**: el servidor guarda el token de GitHub de cada persona solo dentro de su propio token cifrado. Opcionalmente, `ALLOWED_GITHUB_USERS` restringe quién puede conectarse (vacío o `*` = cualquiera); las cuentas no permitidas se rechazan y su token se revoca.
- Redirecciones permitidas solo hacia Claude (`https://claude.ai/api/mcp/auth_callback`) y loopback (Claude Code). PKCE S256 obligatorio.
- Sin base de datos: códigos y tokens viajan cifrados (JWE A256GCM) con una clave derivada de `TOKEN_SECRET` (o del client secret).
- El token de GitHub solo se envía a `api.github.com`/`uploads.github.com`; en redirecciones a otros hosts (logs, artefactos) se elimina.
- Las herramientas destructivas están marcadas como tales para que Claude pida confirmación; puedes bloquear las que quieras en *Customize → Connectors*.
- Revocar todo: borra la autorización en <https://github.com/settings/applications> o cambia `TOKEN_SECRET`.

## Desplegar tu propia copia en Vercel (solo quien opera el servidor, una vez)

1. **Importa el repo** en <https://vercel.com/new> (framework: Next.js, sin cambios). Anota el dominio de producción, p. ej. `https://github-mcp-xxxx.vercel.app`.
2. **Crea una GitHub OAuth App** en <https://github.com/settings/applications/new>:
   - *Homepage URL*: `https://TU-DOMINIO`
   - *Authorization callback URL*: `https://TU-DOMINIO/oauth/callback`
   - Pulsa *Generate a new client secret*.
3. **Variables de entorno** en Vercel → *Settings → Environment Variables* (los valores no secretos, `ALLOWED_GITHUB_USERS` y `GITHUB_CLIENT_ID`, también pueden ir en `mcp.config.json`; las variables de entorno tienen prioridad):

   | Variable | Valor |
   | --- | --- |
   | `GITHUB_CLIENT_ID` | Client ID de la OAuth App |
   | `GITHUB_CLIENT_SECRET` | Client secret de la OAuth App |
   | `ALLOWED_GITHUB_USERS` | *(opcional)* restringe el acceso a estos usuarios (separados por coma); vacío o `*` = cualquiera |
   | `TOKEN_SECRET` | *(recomendado)* cadena aleatoria larga, p. ej. `openssl rand -base64 48` |

4. **Redeploy** (*Deployments → … → Redeploy*). La página principal del dominio muestra el estado y las URLs exactas.

## Conectar

- **claude.ai / Desktop / móvil**: *Customize → Connectors → Add custom connector*, URL `https://TU-DOMINIO/mcp`, y *Connect*. Autoriza en GitHub y listo; el conector queda disponible en todos tus chats.
- **Claude Code**: `claude mcp add --transport http github https://TU-DOMINIO/mcp` y luego `/mcp` para iniciar sesión.

## Variables opcionales

| Variable | Uso |
| --- | --- |
| `PUBLIC_BASE_URL` | URL pública fija (por defecto el dominio de producción de Vercel) |
| `GITHUB_OAUTH_SCOPES` | Scopes pedidos a GitHub (por defecto: todos los necesarios para controlarlo todo) |
| `ACCESS_TOKEN_TTL_SECONDS` / `REFRESH_TOKEN_TTL_SECONDS` | Vida de los tokens (1 día / 1 año) |
| `MCP_API_KEYS` + `GITHUB_TOKEN` | Modo alternativo sin OAuth: clientes que envían `Authorization: Bearer <clave>` usan el PAT `GITHUB_TOKEN` |
| `ALLOWED_REDIRECT_URIS` | Redirecciones OAuth extra (otros clientes MCP) |
| `GITHUB_API_URL`, `GITHUB_UPLOADS_URL`, `GITHUB_WEB_URL` | GitHub Enterprise |
| `MAX_OUTPUT_CHARS` | Tamaño máximo de cada respuesta (60 000) |

## Desarrollo

```bash
npm install
npm run build && npm test   # pruebas de punta a punta contra un GitHub simulado
npm run catalog             # regenera lib/catalog/rest-catalog.json desde la OpenAPI oficial
```

Hecho con Next.js, [`mcp-handler`](https://github.com/vercel-labs/mcp-handler) y el SDK v2 de MCP.
