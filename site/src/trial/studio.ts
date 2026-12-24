// Every recorded sign-up gets its studio with no one pressing anything: the same hand-over row and setup job that
// /team/new makes. A repeated event never makes a second studio; a setup that cannot start is retried by the daily
// cron, and the team is emailed once per sign-up that needs a person.
import { esc, sendTeamMail } from "../team/mail";
import { checkForm, createHandover, markRetry, STALE_MINUTES, startSetup, STOPS, type HandoverEnv } from "../team/handover";
import type { Deps, TrialEnv } from "./stripe";

export type StudioEnv = TrialEnv & HandoverEnv;
export const ACTOR = "self-serve sign-up";
const TEAM = "info@my302studio.com";
/** Local fakes (FAKE_SERVICES=1, never set in production) send through the in-memory outbox; everything else is real mail. */
export const mailHost = (env: TrialEnv) => (env.FAKE_SERVICES === "1" ? "localhost" : "my302studio.com");

interface Row {
  id: number;
  business: string;
  email: string;
  status: string;
  setup_state: string;
  handed_over_at: string | null;
  studio_slug: string | null;
  studio_note: string | null;
  flag: string | null;
}
const row = (db: D1Database, id: number) =>
  db.prepare("SELECT id, business, email, status, setup_state, handed_over_at, studio_slug, studio_note, flag FROM trial_signups WHERE id = ?").bind(id).first<Row>();

const note = (db: D1Database, id: number, why: string | null) => db.prepare("UPDATE trial_signups SET studio_note = ? WHERE id = ?").bind(why, id).run();
export const addFlag = (db: D1Database, id: number, why: string) =>
  db.prepare("UPDATE trial_signups SET flag = CASE WHEN flag IS NULL OR flag = '' THEN ?1 WHEN instr(flag, ?1) > 0 THEN flag ELSE flag || '; ' || ?1 END WHERE id = ?2").bind(why, id).run();

/** The business name as a studio name: characters a studio name cannot hold are dropped, never the whole sign-up. */
const studioName = (business: string) =>
  business.normalize("NFC").replace(/[^\p{L}\p{N} .,&'’\-!()+/]/gu, " ").replace(/^[^\p{L}\p{N}]+/u, "").replace(/\s+/g, " ").trim().slice(0, 76);

const ALREADY_HAD = "this email already had";

/** The studio row for this sign-up: found (same sign-up, or the same owner email) or made. Null = a person must. */
async function linkStudio(db: D1Database, s: Row): Promise<string | null> {
  const requestId = `signup-${String(s.id).padStart(12, "0")}`;
  const same = await db.prepare("SELECT slug FROM team_handovers WHERE request_id = ?").bind(requestId).first<{ slug: string }>();
  if (same) return same.slug;
  const owned = await db.prepare("SELECT slug FROM team_handovers WHERE lower(owner_email) = lower(?) ORDER BY created_at LIMIT 1").bind(s.email).first<{ slug: string }>();
  if (owned) {
    await addFlag(db, s.id, `${ALREADY_HAD} ${owned.slug}: no second studio made; check they were not charged twice`);
    return owned.slug;
  }
  const base = studioName(s.business);
  for (let n = 1; n <= 9; n++) {
    const checked = checkForm({ name: n === 1 ? base : `${base} ${n}`, email: s.email, requestId, logo: null });
    if (!checked.ok) return note(db, s.id, `studio not started: ${checked.message}`).then(() => null);
    const made = await createHandover(db, checked, ACTOR);
    if (made.ok) {
      if (checked.name !== s.business) await addFlag(db, s.id, `studio named "${checked.name}": check it with Edit brand`);
      return made.slug;
    }
    if (made.code !== "name_taken") return note(db, s.id, `studio not started: ${made.message}`).then(() => null);
  }
  await note(db, s.id, "studio not started: the business name is already taken. Make it at /team/new.");
  return null;
}

/** Start the setup job once per studio; a refused start is noted and given back, so the daily run tries again. */
async function start(env: StudioEnv & { DB: D1Database }, deps: Deps, id: number, slug: string): Promise<void> {
  const d = await startSetup(env, slug, deps.fetch as typeof fetch);
  // Marked as started here too, so a retried job is not started again by the next event or run.
  if (d.ok) return void (await env.DB.prepare("UPDATE trial_signups SET studio_started_at = ?, studio_note = NULL WHERE id = ?").bind(new Date(deps.now()).toISOString(), id).run());
  await env.DB.prepare("UPDATE trial_signups SET studio_started_at = NULL, studio_note = ? WHERE id = ?").bind(`studio not started: ${STOPS[d.stop] ?? d.stop}`, id).run();
}

const handedOver = (db: D1Database, id: number, deps: Deps) =>
  db.prepare("UPDATE trial_signups SET handed_over_at = ? WHERE id = ? AND handed_over_at IS NULL").bind(new Date(deps.now()).toISOString(), id).run();

/** Build the studio for one sign-up. Safe to run any number of times. */
export async function buildStudio(env: StudioEnv, deps: Deps, id: number): Promise<void> {
  const db = env.DB!;
  const s = await row(db, id);
  if (!s || s.setup_state === "not_ours" || (s.status !== "trialing" && s.status !== "active")) return;
  const slug = s.studio_slug ?? (await linkStudio(db, s));
  if (!slug) return;
  if (!s.studio_slug) await db.prepare("UPDATE trial_signups SET studio_slug = ? WHERE id = ?").bind(slug, id).run();
  const h = await db.prepare("SELECT status, step, request_id FROM team_handovers WHERE slug = ?").bind(slug).first<{ status: string; step: string; request_id: string }>();
  if (!h) return;
  if (h.status === "invited") return void (await handedOver(db, id, deps));
  if (h.status !== "creating" || h.step !== "queued") return;
  // Claim before starting, so two copies of one event never start the job twice.
  const claim = await db.prepare("UPDATE trial_signups SET studio_started_at = ? WHERE id = ? AND studio_started_at IS NULL").bind(new Date(deps.now()).toISOString(), id).run();
  if (claim.meta?.changes) await start({ ...env, DB: db }, deps, id, slug);
}

/** Why this sign-up needs a person, in words; empty = it does not. */
async function needs(db: D1Database, id: number): Promise<{ business: string; email: string; why: string[] } | null> {
  const s = await row(db, id);
  if (!s) return null;
  const why: string[] = [];
  if (s.studio_note) why.push(s.studio_note);
  if (s.setup_state === "failed" && s.status !== "canceled") why.push("the setup fee was NOT queued: add it by hand in Stripe before day 15");
  if (s.setup_state === "manual" || s.setup_state === "not_ours") why.push(s.flag ?? "no setup fee was added");
  // A second sign-up for the same email: the fee queued fine, and a person still has to check the double charge.
  else if (s.flag?.includes(ALREADY_HAD)) why.push(s.flag);
  return { business: s.business, email: s.email, why };
}

/** One email per sign-up that needs a person. A send that fails is given back and tried again tomorrow. */
export async function alertTeam(env: TrialEnv, deps: Deps, id: number): Promise<void> {
  const db = env.DB!;
  const n = await needs(db, id);
  if (!n?.why.length) return;
  const claim = await db.prepare("UPDATE trial_signups SET alerted_at = ? WHERE id = ? AND alerted_at IS NULL").bind(new Date(deps.now()).toISOString(), id).run();
  if (!claim.meta?.changes) return;
  const text = `(A) NOT LIVE UNTIL YOU REPLY\nNothing.\n\n(B) YOUR TO-DO\n${n.business} (${n.email}) signed up and needs a person:\n- ${n.why.join("\n- ")}\n\nOpen https://my302studio.com/team/studios#signups\n\nA studio that did not start is tried again every day.`;
  const r = await sendTeamMail(env, mailHost(env), { to: TEAM, subject: `ACTION REQUIRED: a sign-up needs you (${n.business})`, text, html: `<p>${esc(text).replace(/\n/g, "<br>")}</p>`, replyTo: TEAM });
  if (!r.ok) await db.prepare("UPDATE trial_signups SET alerted_at = NULL WHERE id = ?").bind(id).run();
}

/**
 * Daily: start every studio that is not started, failed, stalled or whose invite did not go, and mark the ones whose
 * invite went as handed over. A sign-up a person already marked handed over is left alone.
 */
export async function retryStudios(env: StudioEnv, deps: Deps): Promise<{ tried: number; failed: number }> {
  const db = env.DB;
  if (!db) return { tried: 0, failed: 0 };
  const { results } = await db.prepare("SELECT id FROM trial_signups WHERE handed_over_at IS NULL AND status IN ('trialing', 'active') AND setup_state <> 'not_ours' ORDER BY id LIMIT 100").all<{ id: number }>();
  const stale = deps.now() - STALE_MINUTES * 60_000;
  let tried = 0;
  let failed = 0;
  for (const { id } of results ?? []) {
    try {
      await buildStudio(env, deps, id);
      const h = await db.prepare("SELECT h.slug, h.status, h.stop, h.updated_at FROM trial_signups s JOIN team_handovers h ON h.slug = s.studio_slug WHERE s.id = ?").bind(id).first<{ slug: string; status: string; stop: string | null; updated_at: string }>();
      if (h) {
        const old = Date.parse(h.updated_at) < stale;
        const again = h.status === "failed" || (h.status === "live" && (h.stop === "INVITE_NOT_SENT" || old)) || (h.status === "creating" && old);
        if (again && (await markRetry(db, h.slug, deps.now()))) {
          tried++;
          await start({ ...env, DB: db }, deps, id, h.slug);
        }
      }
      await alertTeam(env, deps, id);
    } catch (e) {
      // One sign-up's trouble never stops the others.
      failed++;
      console.warn("trial.studio.failed", id, (e as { code?: string })?.code ?? "unknown");
    }
  }
  return { tried, failed };
}
