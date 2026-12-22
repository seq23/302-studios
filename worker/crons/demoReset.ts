// The sample studio's hourly reset (worker/lib/demo.ts): visitors may click (approve, schedule, drag), so once an
// hour every seeded row goes back to the state the seed recorded (settings.demo_baseline, written by
// the demo seed script), a post a visitor planned is removed, and any session, login code or stored
// connection is cleared. A missing or unreadable baseline changes nothing and says so in the health row (never a silent pass).
import type { Env } from "../env";
import { getSetting, setHealth } from "../lib/db";
import { log, safeError } from "../lib/log";

export const YEAR_ID = /^yr_/;

export interface DemoBaseline {
  /** [id, status] */
  clips: [string, string][];
  /** [id, status, scheduled_at] */
  posts: [string, string, string | null][];
  /** [id, stage] */
  deals: [string, string][];
}

const CHUNK = 40;

export async function demoReset(env: Env): Promise<{ ok: boolean; restored: number }> {
  try {
    const base = await getSetting<DemoBaseline | null>(env.DB, "demo_baseline", null);
    if (!base || !Array.isArray(base.clips) || !Array.isArray(base.posts) || !Array.isArray(base.deals)) {
      await setHealth(env.DB, "demo-reset", "red", "No seeded state to restore. Run npm run demo:reset.");
      return { ok: false, restored: 0 };
    }
    const stmts = [
      ...base.clips.map(([id, status]) => env.DB.prepare("UPDATE clips SET status = ? WHERE id = ? AND status != ?").bind(status, id, status)),
      ...base.posts.map(([id, status, at]) => env.DB.prepare("UPDATE posts SET status = ?, scheduled_at = ? WHERE id = ? AND (status != ? OR scheduled_at IS NOT ?)").bind(status, at, id, status, at)),
      ...base.deals.map(([id, stage]) => env.DB.prepare("UPDATE deals SET stage = ? WHERE id = ? AND stage != ?").bind(stage, id, stage)),
      env.DB.prepare("DELETE FROM posts WHERE id NOT LIKE 'yr\\_%' ESCAPE '\\'"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM login_codes"),
      env.DB.prepare("DELETE FROM connections WHERE json_extract(meta, '$.seed') IS NOT 'year'"),
    ];
    for (let i = 0; i < stmts.length; i += CHUNK) await env.DB.batch(stmts.slice(i, i + CHUNK));
    await setHealth(env.DB, "demo-reset", "green", `Restored ${base.clips.length + base.posts.length + base.deals.length} rows.`);
    return { ok: true, restored: base.clips.length + base.posts.length + base.deals.length };
  } catch (e) {
    log.error("demo.reset.failed", { message: safeError(e) });
    return { ok: false, restored: 0 };
  }
}
