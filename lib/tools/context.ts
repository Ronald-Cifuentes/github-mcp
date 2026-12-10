// Users, organizations and teams.
import { z } from "zod";
import type { GitHub } from "../github/client";
import { userSummary } from "../github/shape";
import { page, perPage, tool, type ToolCtx } from "./define";

type O = Record<string, any>;

export async function currentLogin(gh: GitHub, ctx: ToolCtx): Promise<string> {
  if (ctx.login && ctx.login !== "static") return ctx.login;
  const me = await gh.get<O>("/user");
  return me.login;
}

const isoTime = (epoch?: number) => (typeof epoch === "number" ? new Date(epoch * 1000).toISOString() : undefined);

export const contextTools = [
  tool({
    name: "list_accounts",
    title: "Cuentas de GitHub conectadas",
    kind: "read",
    allAccounts: true,
    description:
      "List every GitHub account linked to this connection (login, name, OAuth scopes, token expiry), primary first. " +
      "Any other tool acts as one of them through its optional `account` parameter; without it, the primary account.",
    input: z.object({}),
    run: async (_a, _gh, ctx) => {
      const accounts = await Promise.all(
        ctx.accounts.map(async (acct) => {
          const base = { login: acct.login, primary: acct.primary, token_expires_at: isoTime(acct.expiresAt) };
          try {
            const res = await acct.client.request<O>("GET", "/user");
            return {
              ...base,
              login: res.data.login ?? acct.login,
              name: res.data.name ?? undefined,
              id: res.data.id,
              html_url: res.data.html_url,
              token_scopes: res.headers.get("x-oauth-scopes") ?? undefined,
              token_expires_at: base.token_expires_at ?? res.headers.get("github-authentication-token-expiration") ?? undefined,
            };
          } catch (e) {
            return { ...base, error: e instanceof Error ? e.message : String(e) };
          }
        }),
      );
      return {
        count: accounts.length,
        accounts,
        usage: "Pass account=<login> to any tool to act as that account; without it, tools use the primary account.",
        add_or_remove_accounts:
          "Reconnect the connector in Claude (Customize → Connectors → this connector → Disconnect, then Connect) and tick " +
          "«Conectar varias cuentas de GitHub» on the permissions page; GitHub then shows its account picker for each account.",
      };
    },
  }),

  tool({
    name: "get_me",
    title: "Mi usuario de GitHub",
    kind: "read",
    description:
      "Get the GitHub user this call acts as (login, profile, plan), the OAuth scopes granted and when the token expires. " +
      "linked_accounts lists every account linked to this connection.",
    input: z.object({}),
    run: async (_a, gh, ctx) => {
      const res = await gh.request<O>("GET", "/user");
      const u = res.data;
      return {
        login: u.login,
        id: u.id,
        name: u.name,
        email: u.email,
        company: u.company,
        location: u.location,
        bio: u.bio,
        blog: u.blog || undefined,
        public_repos: u.public_repos,
        total_private_repos: u.total_private_repos,
        owned_private_repos: u.owned_private_repos,
        plan: u.plan?.name,
        two_factor_authentication: u.two_factor_authentication,
        created_at: u.created_at,
        html_url: u.html_url,
        token_scopes: res.headers.get("x-oauth-scopes") ?? undefined,
        token_expires_at: res.headers.get("github-authentication-token-expiration") ?? undefined,
        linked_accounts: ctx.accounts.map((a) => a.login),
        // Stated here too because a client may still hold a tool list cached before the `account` parameter existed.
        account_selection:
          ctx.accounts.length > 1
            ? "Every tool accepts account=<login> to act as one of linked_accounts; without it, the first (primary) account is used."
            : undefined,
      };
    },
  }),

  tool({
    name: "list_organizations",
    title: "Mis organizaciones",
    kind: "read",
    description: "List organizations the authenticated user belongs to.",
    input: z.object({ page, perPage }),
    run: async (a, gh) => {
      const orgs = await gh.get<O[]>("/user/orgs", { query: { page: a.page, per_page: a.perPage ?? 100 } });
      return orgs.map((o) => ({ login: o.login, id: o.id, description: o.description }));
    },
  }),

  tool({
    name: "search_users",
    title: "Buscar usuarios",
    kind: "read",
    description: "Search GitHub users with GitHub search syntax (e.g. 'location:Bogota language:typescript').",
    input: z.object({
      query: z.string().min(1),
      sort: z.enum(["followers", "repositories", "joined"]).optional(),
      order: z.enum(["asc", "desc"]).optional(),
      page,
      perPage,
    }),
    run: async (a, gh) => {
      const r = await gh.get<O>("/search/users", {
        query: { q: a.query, sort: a.sort, order: a.order, page: a.page, per_page: a.perPage ?? 30 },
      });
      return { total_count: r.total_count, items: r.items.map(userSummary) };
    },
  }),

  tool({
    name: "search_orgs",
    title: "Buscar organizaciones",
    kind: "read",
    description: "Search GitHub organizations (adds type:org to the query).",
    input: z.object({
      query: z.string().min(1),
      sort: z.enum(["followers", "repositories", "joined"]).optional(),
      order: z.enum(["asc", "desc"]).optional(),
      page,
      perPage,
    }),
    run: async (a, gh) => {
      const q = /\btype:org\b/.test(a.query) ? a.query : `${a.query} type:org`;
      const r = await gh.get<O>("/search/users", {
        query: { q, sort: a.sort, order: a.order, page: a.page, per_page: a.perPage ?? 30 },
      });
      return { total_count: r.total_count, items: r.items.map(userSummary) };
    },
  }),

  tool({
    name: "get_teams",
    title: "Mis equipos",
    kind: "read",
    description: "List the teams (across organizations) the authenticated user belongs to.",
    input: z.object({}),
    run: async (_a, gh) => {
      const { items } = await gh.paginate("/user/teams", {}, 500);
      return (items as O[]).map((t) => ({
        org: t.organization?.login,
        slug: t.slug,
        name: t.name,
        privacy: t.privacy,
        description: t.description || undefined,
      }));
    },
  }),

  tool({
    name: "get_team_members",
    title: "Miembros de un equipo",
    kind: "read",
    description: "List members of a team in an organization.",
    input: z.object({ org: z.string().min(1), team_slug: z.string().min(1) }),
    run: async (a, gh) => {
      const { items } = await gh.paginate(
        "/orgs/{org}/teams/{team_slug}/members",
        { pathParams: { org: a.org, team_slug: a.team_slug } },
        1000,
      );
      return (items as O[]).map((u) => u.login);
    },
  }),
];
