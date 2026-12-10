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

export const contextTools = [
  tool({
    name: "get_me",
    title: "Mi usuario de GitHub",
    kind: "read",
    description: "Get the authenticated GitHub user (login, profile, plan) and the OAuth scopes granted to this connector. Call this first when you need to know who 'me' is.",
    input: z.object({}),
    run: async (_a, gh) => {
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
