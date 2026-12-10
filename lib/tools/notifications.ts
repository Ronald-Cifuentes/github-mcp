// Notifications and subscriptions.
import { z } from "zod";
import { compact } from "../github/shape";
import { page, perPage, tool } from "./define";

type O = Record<string, any>;

const notification = (n: O) => ({
  id: n.id,
  unread: n.unread,
  reason: n.reason,
  repo: n.repository?.full_name,
  type: n.subject?.type,
  title: n.subject?.title,
  updated_at: n.updated_at,
  subject_api_url: n.subject?.url,
});

export const notificationTools = [
  tool({
    name: "list_notifications",
    title: "Notificaciones",
    kind: "read",
    description: "List your GitHub notifications (optionally for one repository). filter: default (unread), include_read, only_participating.",
    input: z.object({
      filter: z.enum(["default", "include_read", "only_participating"]).optional(),
      owner: z.string().optional(),
      repo: z.string().optional(),
      since: z.string().optional(),
      before: z.string().optional(),
      page,
      perPage,
    }),
    run: async (a, gh) => {
      const query = {
        all: a.filter === "include_read" ? true : undefined,
        participating: a.filter === "only_participating" ? true : undefined,
        since: a.since,
        before: a.before,
        page: a.page,
        per_page: a.perPage ?? 50,
      };
      const items =
        a.owner && a.repo
          ? await gh.get<O[]>("/repos/{owner}/{repo}/notifications", { pathParams: { owner: a.owner, repo: a.repo }, query })
          : await gh.get<O[]>("/notifications", { query });
      return items.map(notification);
    },
  }),

  tool({
    name: "get_notification_details",
    title: "Detalle de notificación",
    kind: "read",
    description: "Get a notification thread by id.",
    input: z.object({ notificationID: z.string().min(1) }),
    run: async (a, gh) => notification(await gh.get<O>("/notifications/threads/{thread_id}", { pathParams: { thread_id: a.notificationID } })),
  }),

  tool({
    name: "dismiss_notification",
    title: "Marcar notificación",
    kind: "write",
    description: "Mark a notification thread as read, or as done (removes it from the inbox).",
    input: z.object({ threadID: z.string().min(1), state: z.enum(["read", "done"]) }),
    run: async (a, gh) => {
      const pathParams = { thread_id: a.threadID };
      if (a.state === "done") await gh.delete("/notifications/threads/{thread_id}", { pathParams });
      else await gh.patch("/notifications/threads/{thread_id}", { pathParams });
      return { thread: a.threadID, marked: a.state };
    },
  }),

  tool({
    name: "mark_all_notifications_read",
    title: "Marcar todas como leídas",
    kind: "write",
    description: "Mark all notifications as read (optionally only for one repository, up to lastReadAt).",
    input: z.object({ owner: z.string().optional(), repo: z.string().optional(), lastReadAt: z.string().optional() }),
    run: async (a, gh) => {
      const body = { last_read_at: a.lastReadAt, read: true };
      if (a.owner && a.repo) await gh.put("/repos/{owner}/{repo}/notifications", { pathParams: { owner: a.owner, repo: a.repo }, body });
      else await gh.put("/notifications", { body });
      return { marked_read: a.owner && a.repo ? `${a.owner}/${a.repo}` : "all" };
    },
  }),

  tool({
    name: "manage_notification_subscription",
    title: "Suscripción a un hilo",
    kind: "write",
    description: "Ignore, watch or delete your subscription to a notification thread.",
    input: z.object({ notificationID: z.string().min(1), action: z.enum(["ignore", "watch", "delete"]) }),
    run: async (a, gh) => {
      const pathParams = { thread_id: a.notificationID };
      if (a.action === "delete") {
        await gh.delete("/notifications/threads/{thread_id}/subscription", { pathParams });
        return { unsubscribed: a.notificationID };
      }
      return compact(await gh.put("/notifications/threads/{thread_id}/subscription", { pathParams, body: { ignored: a.action === "ignore" } }));
    },
  }),

  tool({
    name: "manage_repository_notification_subscription",
    title: "Seguir/ignorar un repositorio",
    kind: "write",
    description: "Watch, ignore or stop watching a repository.",
    input: z.object({ owner: z.string().min(1), repo: z.string().min(1), action: z.enum(["ignore", "watch", "delete"]) }),
    run: async (a, gh) => {
      const pathParams = { owner: a.owner, repo: a.repo };
      if (a.action === "delete") {
        await gh.delete("/repos/{owner}/{repo}/subscription", { pathParams });
        return { unwatched: `${a.owner}/${a.repo}` };
      }
      return compact(
        await gh.put("/repos/{owner}/{repo}/subscription", {
          pathParams,
          body: a.action === "watch" ? { subscribed: true, ignored: false } : { subscribed: false, ignored: true },
        }),
      );
    },
  }),
];
