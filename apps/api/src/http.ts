// Small helpers the REST routes share, so every route answers a bad request the same way.
import type { Context } from "hono";
import { z } from "zod";

/** 400 for a request that doesn't fit its schema, with zod's issues when there are any. */
export function invalid(c: Context, error?: z.ZodError) {
  return c.json({ error: "invalid_request" as const, ...(error ? { issues: error.issues } : {}) }, 400);
}

/** The request's JSON body; `fallback` (null) when it has none or it isn't JSON. */
export function jsonBody(c: Context, fallback: unknown = null): Promise<unknown> {
  return c.req.json().catch(() => fallback);
}

/** Card ids in a query, "3,14,15": up to 200, empty for none. */
export const idList = z
  .string()
  .regex(/^(\d+(,\d+){0,199})?$/)
  .transform((s) => (s ? s.split(",").map(Number) : []));
