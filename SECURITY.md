# Seguridad / Security

## Reportar una vulnerabilidad

No abras un issue público. Usa **Security → Report a vulnerability** en este repositorio (reporte privado de GitHub).
Please do not open a public issue: use **Security → Report a vulnerability** (GitHub private vulnerability reporting).

## Modelo de seguridad

- **Cada persona actúa con su propia cuenta.** El servidor es un servidor de autorización OAuth 2.1 que usa GitHub como
  identidad; nunca usa credenciales del operador para actuar en nombre de nadie.
- **Sin base de datos.** El token de GitHub de cada persona viaja cifrado (JWE `dir` + `A256GCM`, algoritmos fijados) dentro de
  los tokens que guarda su cliente MCP. Cada token lleva un propósito (`access`, `refresh`, `code`…) y no sirve para otro.
- **Tokens del servidor:** acceso 1 h, refresh 90 días; en cada refresh se revalida el token contra GitHub.
- **Tokens de GitHub que caducan (8 h):** el refresh token de GitHub (un solo uso, 6 meses) viaja cifrado junto al de acceso. El
  servidor lo usa en el refresh de Claude cuando faltan menos de 2 h, y un token de acceso del servidor nunca dura más que el de
  GitHub que lleva dentro (si este caducó, `/mcp` responde 401 para que el cliente renueve).
- **Varias cuentas por conexión (hasta 8):** durante el paso de vincular cuentas, cada cuenta ya autorizada espera en su propia
  cookie `__Host-`, `HttpOnly`, cifrada, ligada al identificador de ese flujo y con caducidad de 15 minutos. El formulario de la lista
  exige la misma protección CSRF que el consentimiento, la persona ve qué cuentas se incluyen antes de terminar, y quitar una cuenta
  o cancelar revoca su token en GitHub. Revocar la conexión (RFC 7009) revoca el token de todas sus cuentas.
- **PKCE S256 obligatorio**, `iss` en la respuesta de autorización, validación de `resource`, redirecciones solo hacia Claude
  (`https://claude.ai/api/mcp/auth_callback`) y loopback.
- **Consentimiento por cliente** (requisito de MCP para proxies OAuth): muestra cliente, scopes y URL de retorno; protegido contra
  CSRF (cookie `SameSite=Strict` + valor ligado a la solicitud + `Sec-Fetch-Site`) y contra iframes (CSP `frame-ancestors 'none'`).
- **El login termina en el mismo navegador donde empezó:** el `state` enviado a GitHub lleva un nonce que también vive en una
  cookie de 15 minutos; sin ella el callback se rechaza (evita el login CSRF / reenvío del callback).
- **Herramientas:** el token solo se envía a `api.github.com` / `uploads.github.com` (también en redirecciones, en cualquier
  mayúscula o minúscula, y descartando cualquier `Authorization` que pase quien llama); fuera de GitHub solo se siguen descargas
  GET/HEAD por HTTPS, nunca un cuerpo; los parámetros de ruta no aceptan segmentos `.` ni `..`; las herramientas que modifican datos
  van marcadas `destructiveHint` para que el cliente pida confirmación, y `github_graphql_query` (solo lectura) analiza el documento
  con el parser de referencia de GraphQL y rechaza cualquier operación que no sea `query`.
- **Límites de entrada:** cuerpos de 64 KB como máximo también sin `Content-Length` (chunked), registro dinámico con 10 URIs de
  retorno como máximo, caché CIMD acotada; `/mcp` no lee cuerpos grandes o de tamaño desconocido solo para el registro.

## Límites conocidos (riesgos residuales)

- **Renovaciones simultáneas de tokens de GitHub que caducan.** GitHub invalida su refresh token en cuanto se usa. Si el cliente
  envía dos refresh a la vez, el servidor comparte el resultado de la primera renovación durante 2 minutos, pero solo dentro de la
  misma instancia; si caen en instancias distintas, una de las dos sesiones puede quedar sin acceso y habrá que volver a conectar.
  Las peticiones en curso con el token de acceso anterior reciben 401 de GitHub justo después de una renovación.
- **Sin estado = sin revocación individual en el servidor.** Un refresh token o un código de autorización robado sirve hasta que
  caduca (90 días / 2 minutos, este último además ligado a PKCE) o hasta que la persona revoca la app en
  <https://github.com/settings/applications>. Cambiar `TOKEN_SECRET` invalida todas las sesiones a la vez.
- **Confianza en quien opera el servidor:** los tokens de GitHub se descifran en memoria en cada petición. Quien controle el
  despliegue o `TOKEN_SECRET` podría leerlos. Si no confías en el operador, despliega tu propia copia.
- **Inyección de instrucciones:** contenido de repos o issues puede intentar manipular al modelo. Las acciones que modifican datos
  piden confirmación; revisa lo que apruebas y bloquea las herramientas que no uses.
- **Scopes de OAuth App:** son amplios (por ejemplo, `repo` da acceso a todos tus repos). Usa el nivel «Estándar» si no necesitas
  administración.
- **Sin límite de peticiones propio:** depende de la protección DDoS de la plataforma.

## Checklist para desplegar tu propia copia

1. `TOKEN_SECRET` aleatorio y largo (`openssl rand -base64 48`), solo en el entorno *Production*.
2. `GITHUB_CLIENT_SECRET` solo en *Production*; nunca en el repositorio.
3. Vercel → Settings → Security → **Git Fork Protection** activado (los PR desde forks no se despliegan sin tu aprobación).
4. 2FA en tus cuentas de GitHub y Vercel: quien entre en ellas controla el servidor.
5. Si es solo para ti, define `ALLOWED_GITHUB_USERS`.
6. Si un secreto se expone, rótalo de inmediato.
