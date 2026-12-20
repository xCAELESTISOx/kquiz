import { Hono } from "hono";
import type { AuthVariables } from "../auth/sessions.js";
import type { Db } from "../db/client.js";
import { LOG_ID, saveSessionLog, sessionLogSchema } from "../sessionLogs.js";

/**
 * PUT /api/session-logs/:id: the app keeps a log of each session here for Claude to read (MCP
 * get_session_log), sending only what changed since its last save.
 */
export function sessionLogRoutes(db: Db, now: () => Date) {
  const app = new Hono<{ Variables: AuthVariables }>();

  app.put("/:id", async (c) => {
    const id = c.req.param("id");
    if (!LOG_ID.test(id)) return c.json({ error: "invalid_id" }, 400);
    const log = sessionLogSchema.safeParse(await c.req.json().catch(() => null));
    if (!log.success) return c.json({ error: "invalid_request", issues: log.error.issues }, 400);
    const saved = saveSessionLog(db, c.get("user").id, id, log.data, now());
    if (saved.status === "not_yours") return c.json({ error: "conflict" }, 409);
    // The part sent starts past what is kept: the app sends again from `tasks` and `events`.
    if (saved.status === "gap") return c.json({ error: "gap", tasks: saved.tasks, events: saved.events }, 409);
    return c.json({ ok: true, tasks: saved.tasks, events: saved.events });
  });

  return app;
}
