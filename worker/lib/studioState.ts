// A studio's state as 302's team sets it from my302studio.com/team/studios (worker/routes/team.ts):
// paused (every /api answer except the team's is a calm 423, and no scheduled work runs) and
// leaving (paused, then on the delete date the daily run deletes every file in 302's storage and every
// row in the studio's database: 302's promise that a client's data is deleted within 30 days of leaving).
// The Worker, its empty database and the settings row recording the deletion stay (retire, never kill).
import type { Env } from "../env";
import { getSetting, setSetting } from "./db";
import { log } from "./log";
import type { Context, Next } from "hono";

export const DELETE_DAYS = 30;
export const PAUSED_WORDS = "This studio is paused. Contact 302 Studios to turn it back on.";
const KEY = "team_state";

export interface StudioState {
  paused: boolean;
  deleteAt: string | null;
  deletedAt: string | null;
}
const NONE: StudioState = { paused: false, deleteAt: null, deletedAt: null };

let cache: { at: number; db: D1Database; state: StudioState } | null = null;

export async function studioState(db: D1Database, now = Date.now()): Promise<StudioState> {
  if (cache && cache.db === db && now - cache.at < 30_000) return cache.state;
  const s = { ...NONE, ...(await getSetting<Partial<StudioState>>(db, KEY, NONE)) };
  cache = { at: now, db, state: s };
  return s;
}

export async function setStudioState(db: D1Database, patch: Partial<StudioState>): Promise<StudioState> {
  cache = null;
  const next = { ...(await studioState(db)), ...patch };
  await setSetting(db, KEY, next);
  cache = null;
  return next;
}

/** Tables never exported: logins, codes, limits and invite tokens. */
export const NOT_EXPORTED = new Set(["sessions", "login_codes", "auth_limits", "invites", "d1_migrations"]);
/** Columns never exported: anything holding a key, a token, a hash or encrypted text. */
export const SECRET_COLUMN = /(secret|token|_enc$|enc_|hash|password|api_key|cipher)/i;

export async function userTables(db: D1Database): Promise<string[]> {
  const r = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all<{ name: string }>();
  return (r.results ?? []).map((x) => x.name).filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n));
}

export interface WipeResult {
  wiped: boolean;
  files: number;
  tables: number;
  leftTables: string[];
}

/**
 * On or after the delete date: every file in 302's storage for this studio, then every row of every
 * table except d1_migrations and the one settings row that records the deletion. A studio whose files
 * live in the client's OWN storage keeps those (they are the client's account, not 302's). Repeats
 * safely: a table that cannot be emptied yet (a reference) is tried again in the next pass, and what
 * is left is logged and retried by the next daily run.
 */
export async function wipeIfDue(env: Env, now = new Date()): Promise<WipeResult> {
  const s = await studioState(env.DB, now.getTime());
  const out: WipeResult = { wiped: false, files: 0, tables: 0, leftTables: [] };
  if (!s.deleteAt || s.deletedAt || now.getTime() < Date.parse(s.deleteAt)) return out;
  if (env.FILES_PLACE !== "own") {
    let cursor: string | undefined;
    do {
      const page = await env.FILES.list({ cursor, limit: 1000 });
      const keys = page.objects.map((o) => o.key);
      if (keys.length) await env.FILES.delete(keys);
      out.files += keys.length;
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  let left = (await userTables(env.DB)).filter((t) => t !== "d1_migrations");
  for (let pass = 0; pass < 4 && left.length; pass++) {
    const still: string[] = [];
    for (const t of left) {
      try {
        if (t === "settings") await env.DB.prepare("DELETE FROM settings WHERE key != ?").bind(KEY).run();
        else await env.DB.prepare(`DELETE FROM "${t}"`).run();
        out.tables++;
      } catch {
        still.push(t);
      }
    }
    left = still;
  }
  out.leftTables = left;
  if (left.length) {
    log.warn("team.wipe.partial", { left: left.length });
    return out;
  }
  await setStudioState(env.DB, { paused: true, deletedAt: now.toISOString() });
  out.wiped = true;
  log.info("team.wipe.done", { files: out.files, tables: out.tables });
  return out;
}

/** Paused or leaving: every /api and /media answer except the team's own is a calm 423; the page itself still loads. */
export async function pausedGate(c: Context<{ Bindings: Env }>, next: Next): Promise<Response | void> {
  const p = c.req.path;
  if ((p.startsWith("/api/") || p.startsWith("/media/")) && !p.startsWith("/api/team/")) {
    const s = await studioState(c.env.DB).catch(() => null);
    if (s?.paused) return c.json({ error: PAUSED_WORDS, paused: true }, 423);
  }
  await next();
}
