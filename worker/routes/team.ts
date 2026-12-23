// The 302 team's door into one studio, used only by my302studio.com/team/studios (site/src/team/studios.ts).
// Every request is signed with the shared TEAM_ADMIN_KEY (shared/teamSign.ts); without a key or a good
// signature every path here is a plain 404. Nothing here reads or returns a pasted key, a login or a code.
import { Hono } from "hono";
import type { Env, Vars } from "../env";
import { teamVerify } from "../../shared/teamSign";
import { DELETE_DAYS, NOT_EXPORTED, resetUnclaimed, SECRET_COLUMN, setStudioState, studioState, userTables } from "../lib/studioState";
import { studioSlug } from "../env";
import { createTestOwnerSession } from "../lib/testSession";
import { log } from "../lib/log";

export const team = new Hono<{ Bindings: Env; Variables: Vars }>();

const EXPORT_ROWS = 100_000;

team.use("*", async (c, next) => {
  const u = new URL(c.req.url);
  const ok = await teamVerify(c.env.TEAM_ADMIN_KEY, c.req.method, u.pathname + u.search, c.req.header("x-team-exp") ?? null, c.req.header("x-team-sig") ?? null);
  if (!ok) return c.json({ error: "Not found." }, 404);
  await next();
});

async function count(db: D1Database, sql: string): Promise<number | null> {
  try {
    return (await db.prepare(sql).first<{ n: number }>())?.n ?? 0;
  } catch {
    return null;
  }
}

/** Usage for the studio list: counts, files in 302's storage, last owner login, and its state. */
team.get("/usage", async (c) => {
  const db = c.env.DB;
  let bytes: number | null = 0;
  let files: number | null = 0;
  let more = false;
  try {
    let cursor: string | undefined;
    let pages = 0;
    do {
      const p = await c.env.FILES.list({ cursor, limit: 1000 });
      for (const o of p.objects) bytes! += o.size;
      files! += p.objects.length;
      cursor = p.truncated ? p.cursor : undefined;
    } while (cursor && ++pages < 20);
    more = Boolean(cursor);
  } catch {
    bytes = null;
    files = null;
  }
  return c.json({
    studio: studioSlug(c.env),
    state: await studioState(db),
    dumps: await count(db, "SELECT COUNT(*) AS n FROM dumps"),
    clips: await count(db, "SELECT COUNT(*) AS n FROM clips"),
    posts: await count(db, "SELECT COUNT(*) AS n FROM posts"),
    files,
    bytes,
    filesMore: more,
    lastLogin: (await db.prepare("SELECT MAX(last_login_at) AS at FROM users WHERE role != 'helper'").first<{ at: string | null }>().catch(() => null))?.at ?? null,
  });
});

team.post("/pause", async (c) => {
  const on = c.req.query("on") === "1";
  const s = await studioState(c.env.DB);
  if (!on && s.deleteAt) return c.json({ error: "This studio is set to be deleted. Cancel the delete first." }, 409);
  log.info("team.pause", { on });
  return c.json({ ok: true, state: await setStudioState(c.env.DB, { paused: on }) });
});

/** Leave: paused now, every file and row deleted on the date (the daily run, lib/studioState.ts wipeIfDue). */
team.post("/delete", async (c) => {
  const cancel = c.req.query("cancel") === "1";
  const s = await studioState(c.env.DB);
  if (s.deletedAt) return c.json({ error: "This studio's data is already deleted." }, 409);
  if (cancel) {
    log.info("team.delete.cancel", {});
    return c.json({ ok: true, state: await setStudioState(c.env.DB, { deleteAt: null }) });
  }
  if (s.deleteAt) return c.json({ ok: true, state: s });
  const at = new Date(Date.now() + DELETE_DAYS * 86_400_000).toISOString();
  log.info("team.delete.set", {});
  return c.json({ ok: true, state: await setStudioState(c.env.DB, { paused: true, deleteAt: at }) });
});

/** A 15-minute owner session for a form proof: TEST studios only, and only its setup forms (lib/testSession.ts). */
team.post("/test-session", async (c) => {
  const r = await createTestOwnerSession(c.env);
  if (!r.ok) return c.json({ error: r.why }, 409);
  log.info("team.test_session", {});
  return c.json({ ok: true, cookie: r.cookie, expiresAt: r.expiresAt });
});

/** Back to an unclaimed slot: only a client studio used for 302's own tests (lib/studioState.ts resetUnclaimed). */
team.post("/reset", async (c) => {
  const r = await resetUnclaimed(c.env);
  if (!r.ok) return c.json({ error: r.why ?? "That did not work." }, 409);
  log.info("team.reset", { files: r.files });
  return c.json({ ok: true, files: r.files });
});

/** Everything the studio holds, as JSON: every table's rows (no logins, codes or keys) and the list of files. */
team.get("/export", async (c) => {
  const db = c.env.DB;
  const tables: Record<string, unknown[]> = {};
  for (const t of await userTables(db)) {
    if (NOT_EXPORTED.has(t)) continue;
    const rows = (await db.prepare(`SELECT * FROM "${t}" LIMIT ${EXPORT_ROWS}`).all<Record<string, unknown>>()).results ?? [];
    tables[t] = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !SECRET_COLUMN.test(k))));
  }
  const files: { key: string; size: number }[] = [];
  let cursor: string | undefined;
  do {
    const p = await c.env.FILES.list({ cursor, limit: 1000 });
    for (const o of p.objects) files.push({ key: o.key, size: o.size });
    cursor = p.truncated ? p.cursor : undefined;
  } while (cursor);
  log.info("team.export", { tables: Object.keys(tables).length, files: files.length });
  return c.json({ studio: studioSlug(c.env), exportedAt: new Date().toISOString(), tables, files });
});

/** One file, for the export's download links. */
team.get("/file", async (c) => {
  const key = c.req.query("key") ?? "";
  if (!key || key.length > 512 || key.includes("..")) return c.json({ error: "Not found." }, 404);
  const obj = await c.env.FILES.get(key);
  if (!obj) return c.json({ error: "Not found." }, 404);
  return new Response(obj.body, { headers: { "Content-Type": obj.httpMetadata?.contentType ?? "application/octet-stream", "Content-Length": String(obj.size) } });
});
