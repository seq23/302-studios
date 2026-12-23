// The studio half of the post-deploy form proofs. The 302 team door (routes/team.ts, signed with
// TEAM_ADMIN_KEY) may ask a TEST studio, and only a TEST studio (shared/testIdentity.ts), for a
// 15-minute owner session. The session id starts "test-", so testSessionGate can fence it to the setup
// and connection forms: no AI writing, no posting, no files.
import type { Context, Next } from "hono";
import { getCookie } from "hono/cookie";
import type { Env, Vars } from "../env";
import { studioSlug } from "../env";
import { signSession } from "../../shared/emailCode";
import { isTestStudio, TEST_TTL_MS } from "../../shared/testIdentity";
import { developerEmail, ensureUser, ownerEmail, SESSION_COOKIE, userFromRequest } from "./auth";
import { studioState } from "./studioState";

export const TEST_SESSION_PREFIX = "test-";

export async function createTestOwnerSession(env: Env, now = Date.now()): Promise<{ ok: true; cookie: string; expiresAt: string } | { ok: false; why: string }> {
  // A TEST studio not yet claimed (no owner address) signs in as the developer, who already logs in with
  // owner rights (lib/auth.ts allowedRole) without ever becoming its owner: settings.owner_email stays empty.
  const owner = await ownerEmail(env);
  const dev = developerEmail(env);
  const email = owner || dev;
  if (studioSlug(env) === "demo" || !dev || !isTestStudio(env.APP_NAME ?? "", email, dev)) return { ok: false, why: "This is not a TEST studio." };
  if ((await studioState(env.DB)).deletedAt) return { ok: false, why: "This studio's data is deleted." };
  const user = await ensureUser(env, email, "owner");
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  const id = TEST_SESSION_PREFIX + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  const expiresAt = new Date(now + TEST_TTL_MS).toISOString();
  await env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at, last_seen_at) VALUES (?, ?, ?, ?)").bind(id, user.id, expiresAt, new Date(now).toISOString()).run();
  return { ok: true, cookie: `${SESSION_COOKIE}=${await signSession(env.SESSION_SECRET, id)}`, expiresAt };
}

/** Deny by default. The paths are the forms PR #20 added, and reading them. */
export function testMay(method: string, path: string): boolean {
  if (method === "GET" || method === "HEAD") return path === "/api/me" || path === "/api/setup" || path === "/api/connections" || !path.startsWith("/api/");
  if (method !== "POST") return false;
  return /^\/api\/setup\/[a-z0-9_-]+\/(test|save|remove)$/.test(path) || /^\/api\/connections\/[a-z0-9_-]+\/key$/.test(path) || path === "/api/auth/logout";
}

export async function testSessionGate(c: Context<{ Bindings: Env; Variables: Vars }>, next: Next) {
  // Read from the cookie before anything verifies it: a forged "test-" value only loses access.
  if (getCookie(c, SESSION_COOKIE)?.startsWith(TEST_SESSION_PREFIX)) {
    if (!testMay(c.req.method, c.req.path)) return c.json({ error: "A TEST session may only use the setup forms." }, 403);
    // A live test session dies the moment DEVELOPER_EMAIL is unset or changed, or the studio stops being TEST.
    const dev = developerEmail(c.env);
    const user = dev ? await userFromRequest(c) : null;
    if (!user || !isTestStudio(c.env.APP_NAME ?? "", user.email, dev)) return c.json({ error: "This TEST session is closed." }, 403);
  }
  await next();
}
