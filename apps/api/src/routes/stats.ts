import { Hono } from "hono";
import type { AuthVariables } from "../auth/sessions.js";
import type { Db } from "../db/client.js";
import { statsOverview } from "../statsStore.js";

/**
 * GET /api/stats: the statistics screen. Days start at midnight in the owner's TIME_ZONE, as on
 * Today and in the connector; a `tz` sent by an older client is ignored.
 */
export function statsRoutes(db: Db, now: () => Date, timeZone = "UTC") {
  const app = new Hono<{ Variables: AuthVariables }>();

  app.get("/", (c) => {
    const at = now();
    return c.json(statsOverview(db, c.get("user").id, at, timeZone));
  });

  return app;
}
