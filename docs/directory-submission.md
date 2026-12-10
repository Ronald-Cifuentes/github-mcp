# Envío al directorio de conectores de Claude

Portal: <https://claude.ai/directory/manage> → **Submit new** → **MCP connector**. Los textos del listado van en inglés porque el
directorio es global; los campos entre corchetes los completas tú.

## 1. Connection

- **Server URL:** `https://mcp-github.vercel.app/mcp` (una sola URL para todos).

## 2. Tools

Se sincronizan solas desde el servidor: 101 herramientas, todas con `title` y `readOnlyHint` o `destructiveHint`.

## 3. Listing

- **Name:** GitHub Total Control
- **One-liner:** Operate GitHub from Claude with your own account: repos, files, PRs, issues, Actions, releases, settings, secrets and the full REST/GraphQL API.
- **Description:**

  > GitHub Total Control is an open-source remote MCP server that lets Claude operate GitHub with your own account and permissions. Each person signs in with GitHub through OAuth; the server keeps no database, stores nothing between requests and never acts with anyone else's credentials.
  >
  > What it covers:
  > • Repositories: create, configure, transfer, delete, topics, collaborators, branch protection
  > • Code: read files, commit one or many files, branches, tags, comparisons
  > • Issues and pull requests: create, review, comment, merge, sub-issues, labels
  > • GitHub Actions: runs, jobs, logs, re-runs and workflow dispatch
  > • Releases and assets, GitHub Pages, webhooks, deploy keys, Actions/Dependabot/Codespaces secrets and variables
  > • Security alerts, notifications, gists and discussions
  > • Any other GitHub REST or GraphQL endpoint through endpoint search plus separate read and write tools
  > • Several GitHub accounts in one connection: list_accounts shows them and every tool takes an optional account
  >
  > Read-only tools are annotated read-only and every tool that changes data is annotated destructive, so Claude asks before running it. When connecting, people choose between «Control total» and the narrower «Estándar» permission set.
  >
  > Independent project, not affiliated with or endorsed by GitHub or Anthropic. Source code: https://github.com/Ronald-Cifuentes/github-mcp

- **Categories:** Developer tools (y Productivity si el portal lo ofrece).
- **Documentation URL:** <https://github.com/Ronald-Cifuentes/github-mcp#readme>
- **Privacy policy URL:** <https://mcp-github.vercel.app/privacy>
- **Support contact:** <https://github.com/Ronald-Cifuentes/github-mcp/issues> y [tu correo verificado]
- **Icon:** `public/icon.png` (512 × 512), también en <https://mcp-github.vercel.app/icon.png>
- **Slug** (permanente): `github-total-control`

## 4. Use cases

- **Primary use cases:**
  - Create and configure repositories from a conversation
  - Read, write and commit code across branches
  - Triage issues and review, comment on and merge pull requests
  - Inspect and re-run GitHub Actions workflows and read their logs
  - Manage releases, Pages, webhooks, secrets and variables
  - Reach any other GitHub REST or GraphQL endpoint
  - Work across a personal and a work GitHub account in the same conversation
- **What users need before connecting:** a GitHub account. For private repositories of organizations with OAuth app access
  restrictions, an organization owner must approve the app.
- **Reads or writes data:** both.

## 5. Company

- **Company name:** [Ronald Cifuentes]
- **Website:** <https://mcp-github.vercel.app>
- **Primary contact:** [tu correo]

## 6. Authentication

- **Authentication requirement:** Required.
- **Method:** OAuth 2.0. El servidor admite el Client ID Metadata Document de Claude y el registro dinámico, así que no hace falta
  que Anthropic guarde un cliente OAuth: deja vacíos client ID y secret.

## 7. Data handling

- **Underlying API:** a third party's API that you don't control (GitHub REST/GraphQL API, used with each person's own OAuth
  authorization). Es la respuesta veraz; la política del directorio pide demostrar control sobre las APIs conectadas, así que este
  es el punto con más riesgo de rechazo.
- **Personal health data:** no. **Sponsored content:** no.

## 8. Test & launch

Texto para los revisores (las credenciales van en el campo del portal, que solo ven ellos):

> 1. Add the connector and click Connect.
> 2. On the consent page choose «Control total» and click «Continuar con GitHub».
> 3. Sign in to GitHub with the test account provided in this form and click Authorize. GitHub may ask to confirm access
>    (sudo mode) with the account's password or 2FA code, also provided here.
> 4. Try: "Who am I on GitHub?", "List my repositories", "Create a private repository called review-test",
>    "Open an issue in demo-repo", "Show the latest Actions run in demo-repo", "Delete the review-test repository".

**Cuenta de prueba:** una cuenta de GitHub aparte de la tuya, con un repo `demo-repo` que tenga issues, un pull request y un
workflow de Actions con ejecuciones.

## 9. Compliance

Siete declaraciones obligatorias. La de *first-party API usage* no encaja del todo: la API es de GitHub. Respóndela igual que en
el paso 7.

## 10. Review and submit

Revisa las advertencias de calidad que muestre el portal y envía.
