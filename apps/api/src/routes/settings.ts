import { Hono } from "hono";
import type { AuthVariables } from "../auth/sessions.js";
import type { Db } from "../db/client.js";
import { getSettings, settingsSchema, updateSettings } from "../settings.js";
import { invalid, jsonBody } from "../http.js";

export function settingsRoutes(db: Db) {
  const app = new Hono<{ Variables: AuthVariables }>();

  app.get("/", (c) => c.json(getSettings(db, c.get("user").id)));

  app.patch("/", async (c) => {
    const patch = settingsSchema.partial().safeParse(await jsonBody(c));
    if (!patch.success) return invalid(c, patch.error);
    return c.json(updateSettings(db, c.get("user").id, patch.data));
  });

  return app;
}
