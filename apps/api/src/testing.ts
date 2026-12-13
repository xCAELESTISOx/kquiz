// Test helpers: an app over an in-memory database, a fake authenticator and a cookie jar.
import type { WebAuthn } from "./auth/routes.js";
import type { Scorer } from "./scorer.js";
import { createServer } from "./server.js";
import { loadConfig } from "./config.js";
import { openDb } from "./db/client.js";
import { createCards } from "./cardStore.js";
import { introduceEarly } from "./newCards.js";
import { cards } from "./db/schema.js";
import { eq } from "drizzle-orm";

export const ORIGIN = "https://kquiz.test";
export const SETUP_CODE = "setup-code-0123456789";

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A browser response that signed `challenge` with credential `id`. */
export const signed = (challenge: string, id = "cred-1") => ({
  id,
  rawId: id,
  type: "public-key",
  response: { clientDataJSON: b64({ challenge, type: "webauthn.get", origin: ORIGIN }) },
});

/** Stands in for @simplewebauthn/server: anything signed by a credential not named "bad" verifies. */
export function fakeWebAuthn(): WebAuthn {
  let n = 0;
  return {
    generateRegistrationOptions: (async () => ({ challenge: `reg-${++n}` })) as unknown as WebAuthn["generateRegistrationOptions"],
    generateAuthenticationOptions: (async () => ({ challenge: `login-${++n}` })) as unknown as WebAuthn["generateAuthenticationOptions"],
    verifyRegistrationResponse: (async ({ response }: { response: { id: string } }) =>
      response.id === "bad"
        ? { verified: false }
        : {
            verified: true,
            registrationInfo: {
              credential: { id: response.id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ["internal"] },
              credentialDeviceType: "multiDevice",
              credentialBackedUp: true,
            },
          }) as unknown as WebAuthn["verifyRegistrationResponse"],
    verifyAuthenticationResponse: (async ({ response, credential }: { response: { id: string }; credential: { counter: number } }) => ({
      verified: response.id !== "bad",
      authenticationInfo: { newCounter: credential.counter + 1 },
    })) as unknown as WebAuthn["verifyAuthenticationResponse"],
  };
}

/**
 * `learnNewWords: false` keeps cards added through the app waiting to be learned, as in production.
 * By default the tests that don't care about new words get them straight into reviews, as if pulled
 * in by hand right after adding (newCards.ts).
 */
export function testApp(env: Record<string, string> = {}, deps: { scorer?: Scorer; learnNewWords?: boolean } = {}) {
  const config = loadConfig({ ORIGIN, NODE_ENV: "test", ...env });
  const db = openDb(":memory:");
  const clock = { now: new Date("2026-10-19T10:00:00Z") };
  const app = createServer({ db, config, setupCode: SETUP_CODE, webauthn: fakeWebAuthn(), scorer: deps.scorer, now: () => clock.now });

  /** A browser of its own: its own cookie and CSRF token, for a second person on the same server. */
  function browser() {
    let cookie = "";
    let csrfToken = "";
    /** Paths are under /api unless they start with "//", which marks a path from the site root. */
    /** A `Uint8Array` body is sent as is (audio/wav); anything else as JSON. */
    async function request(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
      const raw = init.body instanceof Uint8Array;
      const headers: Record<string, string> = { origin: ORIGIN, ...init.headers };
      if (cookie) headers.cookie = cookie;
      if (csrfToken) headers["x-csrf-token"] ??= csrfToken;
      if (init.body !== undefined) headers["content-type"] ??= raw ? "audio/wav" : "application/json";
      const res = await app.request(path.startsWith("//") ? path.slice(1) : `/api${path}`, {
        method: init.method ?? (init.body === undefined ? "GET" : "POST"),
        headers,
        body: init.body === undefined ? undefined : raw ? (init.body as Uint8Array) : JSON.stringify(init.body),
      });
      const set = res.headers.get("set-cookie");
      if (set) cookie = set.split(";")[0]!;
      const text = await res.text();
      let json: Record<string, any> | null = null;
      try {
        json = JSON.parse(text);
      } catch {}
      if (typeof json?.csrfToken === "string") csrfToken = json.csrfToken;
      if (deps.learnNewWords !== false && res.status < 300 && (init.method ?? "POST") === "POST" && (path === "/cards" || path === "/cards/bulk")) {
        const added: { id: number; queued: boolean }[] = json?.card ? [json.card] : (json?.created ?? []);
        // Into reviews at once, due now, as if pulled in by hand (cards.userId is the card's own).
        for (const card of added) {
          const owner = db.select({ userId: cards.userId }).from(cards).where(eq(cards.id, card.id)).get();
          if (owner) introduceEarly(db, owner.userId, card.id, clock.now);
          card.queued = false;
        }
      }
      return { status: res.status, headers: res.headers, json: json ?? {}, text };
    }

    /** Binds the first passkey with the setup code, which also signs in. */
    async function signIn() {
      const options = await request("/auth/register/options", { body: { setupCode: SETUP_CODE } });
      const res = await request("/auth/register/verify", { body: { setupCode: SETUP_CODE, response: signed(options.json.challenge) } });
      if (res.status !== 200) throw new Error(`sign in failed: ${JSON.stringify(res.json)}`);
    }

    const jar = {
      clear: () => {
        cookie = "";
        csrfToken = "";
      },
      get csrf() {
        return csrfToken;
      },
      get cookie() {
        return cookie;
      },
    };

    return { request, signIn, jar };
  }

  const { request, signIn, jar } = browser();
  return { app, db, config, clock, request, signIn, jar, browser };
}

/** Adds cards and takes them straight into reviews, for tests about reviewing rather than new words. */
export function createReviewing(...args: Parameters<typeof createCards>): ReturnType<typeof createCards> {
  const result = createCards(...args);
  const [db, userId, , , now = new Date()] = args;
  for (const card of result.created) introduceEarly(db, userId, card.id, now);
  return { ...result, created: result.created.map((card) => ({ ...card, queued: false })) };
}
