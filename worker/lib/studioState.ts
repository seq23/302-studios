// A studio's state as 302's team sets it from my302studio.com/team/studios (worker/routes/team.ts):
// paused (every /api answer except the team's is a calm 423, and no scheduled work runs) and
// leaving (paused, then on the delete date the hourly run deletes every file in 302's storage and every
// row in the studio's database: 302's promise that a client's data is deleted within 30 days of leaving).
// The Worker, its empty database and the settings row recording the deletion stay (retire, never kill).
import { isOwnerInbox } from "../../shared/testIdentity";
import type { Env } from "../env";
import { developerEmail } from "./auth";
import { getSetting, setSetting } from "./db";
import { log } from "./log";
import type { Context, Next } from "hono";

/** The promise is "deleted within 30 days of leaving". The delete time is set two hours short of that: the hourly
 * run reaches it within the hour, with an hour to spare for a run that fails and repeats. */
export const DELETE_AFTER_MS = 30 * 86_400_000 - 2 * 3_600_000;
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
 * is left is logged and retried by the next hourly run.
 */
export async function wipeIfDue(env: Env, now = new Date()): Promise<WipeResult> {
  const s = await studioState(env.DB, now.getTime());
  const out: WipeResult = { wiped: false, files: 0, tables: 0, leftTables: [] };
  // `!(>=)`, not `<`: a delete date that cannot be read compares false both ways and must delete nothing.
  if (!s.deleteAt || s.deletedAt || !(now.getTime() >= Date.parse(s.deleteAt))) return out;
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

/**
 * The rows a newly made studio holds once its migrations have run (tests/unit/team-reset.test.ts proves this
 * list equals a fresh migrated database, so a new seed in a migration fails that test until it is added here).
 */
export const FRESH_SETTINGS: [string, string][] = [
  ["weekly_caps", '{"tiktok":10,"instagram":7,"youtube":5}'],
  ["hard_cap_per_channel", "10"],
  ["runway_threshold_weeks", "2"],
  ["notify_emails", "[]"],
  ["posting_slots_source", '"research"'],
  ["features", '{"voice":true,"deeper_research":true,"weekly_recap":true,"help_ask":true}'],
  ["recycle_cooldown_days", "90"],
  ["helper_email", "null"],
  ["voice_engine_preference", '"premium_when_available"'],
  ["editing", '{"looks_off":[],"captions":true,"end_card":true,"music":false,"editors":{"cut_from_source":"built-in","caption":"built-in","enhance":"built-in"}}'],
  ["marketplaces_joined", "[]"],
  ["tidy", '{"on":true}'],
];
const KEEP_TABLES = new Set(["d1_migrations", "schema_version"]);
/** Only a file whose name starts with this was a 302 test upload; anything else is a client's. A re-upload of the
 * same test file needs a new name (the upload refuses a duplicate), so a numbered TEST2- .. TEST99- counts too. */
export const TEST_FILE_PREFIX = "TEST-";
const TEST_FILE_GLOBS = [`${TEST_FILE_PREFIX}*`, "TEST[0-9]-*", "TEST[0-9][0-9]-*"];

/** The claimed login, else the registry var. Read raw: a claim that cannot be read throws (nothing is reset),
 * it never reads as "nobody owns this". */
async function claimedOwner(env: Env): Promise<string> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'owner_email'").first<{ value: string }>();
  const claimed = row ? (JSON.parse(row.value) as string | null) : null;
  return (claimed || env.OWNER_EMAIL || "").trim().toLowerCase();
}

/** Why this studio cannot go back to an unclaimed slot, or null when it can. Reads only. */
export async function realUse(env: Env): Promise<string | null> {
  if (env.DEMO_MODE === "1") return "This is the sample studio: it has no owner to reset.";
  if (env.FILES_PLACE === "own") return "This studio keeps its files in the client's own storage; 302 cannot empty it.";
  // A studio somebody else owns is theirs, used or not: they may have signed in this morning and uploaded nothing.
  const owner = await claimedOwner(env);
  if (owner && !isOwnerInbox(owner, developerEmail(env))) return "This studio has an owner who is not 302: it is theirs, so it is not reset.";
  const db = env.DB;
  const posted = (await db.prepare("SELECT COUNT(*) AS n FROM posts WHERE status IN ('posted', 'in_buffer')").first<{ n: number }>())?.n ?? 0;
  if (posted) return "This studio has posted (or queued) to a real account: it has been used for real.";
  const linked = (await db.prepare("SELECT COUNT(*) AS n FROM connections WHERE status = 'ok'").first<{ n: number }>())?.n ?? 0;
  if (linked) return "This studio has a connected account: it has been used for real.";
  for (const t of await userTables(db)) {
    const cols = (await db.prepare(`PRAGMA table_info("${t}")`).all<{ name: string }>()).results ?? [];
    if (!cols.some((c) => c.name === "file_name")) continue;
    const other = (await db.prepare(`SELECT COUNT(*) AS n FROM "${t}" WHERE NOT (${TEST_FILE_GLOBS.map(() => "file_name GLOB ?").join(" OR ")})`).bind(...TEST_FILE_GLOBS).first<{ n: number }>())?.n ?? 0;
    if (other) return `This studio holds files that are not 302 test files (names not starting ${TEST_FILE_PREFIX} or TEST2-): it has been used for real.`;
  }
  return null;
}

export interface ResetResult {
  ok: boolean;
  why?: string;
  files: number;
  leftTables: string[];
}

/**
 * Back to a new, unclaimed slot (owner's ask 22 Dec 2026): a client studio used only for 302's own tests loses
 * its owner, sessions, invites, every row and every file in 302's storage, and gets the rows a new studio
 * starts with. Refused for the sample studio, for a
 * studio owned by anyone but 302's developer inbox, and for any studio with real use (realUse). The next owner
 * claims it with a fresh invite (npm run studio:invite <slug>).
 */
export async function resetUnclaimed(env: Env): Promise<ResetResult> {
  const out: ResetResult = { ok: false, files: 0, leftTables: [] };
  const why = await realUse(env);
  if (why) return { ...out, why };
  let cursor: string | undefined;
  do {
    const page = await env.FILES.list({ cursor, limit: 1000 });
    const keys = page.objects.map((o) => o.key);
    if (keys.length) await env.FILES.delete(keys);
    out.files += keys.length;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  let left = (await userTables(env.DB)).filter((t) => !KEEP_TABLES.has(t));
  for (let pass = 0; pass < 4 && left.length; pass++) {
    const still: string[] = [];
    for (const t of left) {
      try {
        await env.DB.prepare(`DELETE FROM "${t}"`).run();
      } catch {
        still.push(t);
      }
    }
    left = still;
  }
  if (left.length) {
    log.warn("team.reset.partial", { left: left.length });
    return { ...out, why: "Some records could not be emptied yet; run the reset again.", leftTables: left };
  }
  await env.DB.batch([
    ...FRESH_SETTINGS.map(([k, v]) => env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").bind(k, v)),
    env.DB.prepare("INSERT INTO voice (id, enabled) VALUES (1, 0)"),
    env.DB.prepare("INSERT INTO media_kit (id) VALUES (1)"),
    env.DB.prepare("INSERT INTO kit_slugs (slug) SELECT public_slug FROM media_kit WHERE id = 1"),
  ]);
  cache = null;
  log.info("team.reset.done", { files: out.files });
  return { ...out, ok: true };
}
