// GitHub Discussions (GraphQL).
import { z } from "zod";
import { owner, repo, tool } from "./define";

type O = Record<string, any>;

export const discussionTools = [
  tool({
    name: "list_discussion_categories",
    title: "Categorías de discusiones",
    kind: "read",
    description: "List discussion categories of a repository (ids are needed to filter or create discussions).",
    input: z.object({ owner, repo }),
    run: async (a, gh) => {
      const d = await gh.graphql<O>(
        `query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){discussionCategories(first:50){nodes{id name emoji description isAnswerable}}}}`,
        { owner: a.owner, repo: a.repo },
      );
      return d.repository?.discussionCategories?.nodes ?? [];
    },
  }),

  tool({
    name: "list_discussions",
    title: "Listar discusiones",
    kind: "read",
    description: "List discussions of a repository (most recently updated first), optionally filtered by category id.",
    input: z.object({
      owner,
      repo,
      category_id: z.string().optional(),
      first: z.number().int().min(1).max(100).optional().describe("Default 25"),
      after: z.string().optional().describe("Pagination cursor"),
    }),
    run: async (a, gh) => {
      const d = await gh.graphql<O>(
        `query($owner:String!,$repo:String!,$first:Int!,$after:String,$cat:ID){repository(owner:$owner,name:$repo){
          discussions(first:$first,after:$after,categoryId:$cat,orderBy:{field:UPDATED_AT,direction:DESC}){
            totalCount pageInfo{hasNextPage endCursor}
            nodes{number title url createdAt updatedAt closed author{login} category{name} answerChosenAt comments{totalCount}}}}}`,
        { owner: a.owner, repo: a.repo, first: a.first ?? 25, after: a.after ?? null, cat: a.category_id ?? null },
      );
      const c = d.repository?.discussions;
      return {
        total_count: c?.totalCount,
        next_cursor: c?.pageInfo?.hasNextPage ? c.pageInfo.endCursor : undefined,
        items: c?.nodes?.map((n: O) => ({
          number: n.number,
          title: n.title,
          category: n.category?.name,
          author: n.author?.login,
          comments: n.comments?.totalCount,
          answered: !!n.answerChosenAt,
          closed: n.closed,
          updated_at: n.updatedAt,
          url: n.url,
        })),
      };
    },
  }),

  tool({
    name: "get_discussion",
    title: "Leer discusión",
    kind: "read",
    description: "Get a discussion with its body and accepted answer.",
    input: z.object({ owner, repo, discussionNumber: z.number().int().min(1) }),
    run: async (a, gh) => {
      const d = await gh.graphql<O>(
        `query($owner:String!,$repo:String!,$n:Int!){repository(owner:$owner,name:$repo){discussion(number:$n){
          id number title body url createdAt closed locked author{login} category{name}
          answer{id body author{login} createdAt}}}}`,
        { owner: a.owner, repo: a.repo, n: a.discussionNumber },
      );
      return d.repository?.discussion;
    },
  }),

  tool({
    name: "get_discussion_comments",
    title: "Comentarios de una discusión",
    kind: "read",
    description: "Get comments (and first replies) of a discussion.",
    input: z.object({
      owner,
      repo,
      discussionNumber: z.number().int().min(1),
      first: z.number().int().min(1).max(100).optional(),
      after: z.string().optional(),
    }),
    run: async (a, gh) => {
      const d = await gh.graphql<O>(
        `query($owner:String!,$repo:String!,$n:Int!,$first:Int!,$after:String){repository(owner:$owner,name:$repo){discussion(number:$n){
          comments(first:$first,after:$after){totalCount pageInfo{hasNextPage endCursor}
            nodes{id body createdAt isAnswer author{login} replies(first:10){nodes{id body createdAt author{login}}}}}}}}`,
        { owner: a.owner, repo: a.repo, n: a.discussionNumber, first: a.first ?? 30, after: a.after ?? null },
      );
      const c = d.repository?.discussion?.comments;
      return {
        total_count: c?.totalCount,
        next_cursor: c?.pageInfo?.hasNextPage ? c.pageInfo.endCursor : undefined,
        comments: c?.nodes?.map((n: O) => ({
          id: n.id,
          author: n.author?.login,
          created_at: n.createdAt,
          is_answer: n.isAnswer,
          body: n.body,
          replies: n.replies?.nodes?.map((r: O) => ({ id: r.id, author: r.author?.login, body: r.body })),
        })),
      };
    },
  }),
];
