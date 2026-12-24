// A sign-up whose subscription ended: its studio is paused by the same signed call the team's Pause button makes
// (team/studios.ts act) and 302 is emailed once. Nothing is deleted here. A pause or an email that did not go through
// is tried again: by Stripe (the webhook answers 500) and by the daily run.
import { esc, sendTeamMail } from "../team/mail";
import { getHandover } from "../team/handover";
import { act, audit, findStudio, withHandovers } from "../team/studios";
import { ACTOR, addFlag, mailHost, type StudioEnv } from "./studio";
import { dayLabel, type Deps } from "./stripe";

const TEAM = "info@my302studio.com";
const DOWNLOAD_DAYS = 30;

interface Row {
  id: number;
  business: string;
  email: string;
  status: string;
  setup_state: string;
  studio_slug: string | null;
  paid_at_checkout: number;
  cancelled_at: string | null;
  cancel_pause: "paused" | "none" | "left" | null;
  cancel_note: string | null;
  cancel_alerted_at: string | null;
}
const row = (db: D1Database, id: number) =>
  db.prepare("SELECT id, business, email, status, setup_state, studio_slug, paid_at_checkout, cancelled_at, cancel_pause, cancel_note, cancel_alerted_at FROM trial_signups WHERE id = ?").bind(id).first<Row>();

/** state null = not done yet, try again. retry = worth Stripe sending the event again now, not only the daily run. */
interface Outcome {
  state: Row["cancel_pause"];
  note: string;
  retry?: boolean;
}

async function pauseStudio(env: StudioEnv & { DB: D1Database }, deps: Deps, s: Row): Promise<Outcome> {
  const db = env.DB;
  const slug = s.studio_slug;
  if (!slug) return { state: "none", note: "No studio had been built for them, so there is nothing to pause." };
  const left = (why: string): Outcome => ({ state: "left", note: `Their studio ${slug} is NOT paused: ${why}` });
  const other = await db
    .prepare("SELECT id FROM trial_signups WHERE studio_slug = ? AND id <> ? AND status NOT IN ('canceled', 'incomplete_expired') AND setup_state <> 'not_ours' LIMIT 1")
    .bind(slug, s.id)
    .first<{ id: number }>();
  if (other) return left(`another sign-up that is not cancelled (#${other.id}) uses it. Check both in Stripe.`);
  // Only a studio with a hand-over record can be paused here: the studios in the public registry are never touched.
  const h = await getHandover(db, slug);
  if (!h) return left("it was not made by a sign-up or at /team/new. Check it and pause it by hand if it is theirs.");
  // Anyone can type another owner's email at /start: a studio the team made is paused only for a sign-up that paid.
  const paid = s.paid_at_checkout || (await db.prepare("SELECT 1 AS n FROM trial_invoices WHERE signup_id = ? LIMIT 1").bind(s.id).first());
  if (h.created_by !== ACTOR && !paid) return left("the team made it and this sign-up never paid, so check it is theirs, then press Pause.");
  const studio = findStudio(slug, withHandovers([h]));
  if (!studio) return { state: null, note: `Their studio ${slug} is not online yet: it is paused as soon as it is (checked every day).` };
  const r = await act(env.TEAM_ADMIN_KEY, studio, "pause", deps.fetch);
  await audit(db, ACTOR, "pause", slug, r.ok);
  if (r.ok) return { state: "paused", note: `Their studio ${slug} is paused.` };
  return { state: null, retry: true, note: `Their studio ${slug} is NOT paused yet. ${r.message} We try again; if /team/studios still shows it running tomorrow, press Pause there.` };
}

const FLAG = { paused: "cancelled: studio paused", none: "cancelled: no studio to pause", left: "cancelled but the studio is NOT paused: check it" } as const;

/** Send the one "they cancelled" email. A send that fails gives the claim back. */
async function tellTeam(env: StudioEnv & { DB: D1Database }, deps: Deps, s: Row, at: number, state: Row["cancel_pause"], note: string): Promise<boolean> {
  const db = env.DB;
  const claim = await db.prepare("UPDATE trial_signups SET cancel_alerted_at = ? WHERE id = ? AND cancel_alerted_at IS NULL").bind(new Date(deps.now()).toISOString(), s.id).run();
  if (!claim.meta?.changes) return true;
  const until = dayLabel(at + DOWNLOAD_DAYS * 86_400_000);
  // Only a studio that is, or is about to be, paused gets the download and delete steps.
  const steps =
    state === "paused" || state === null
      ? [
          `A paused studio cannot download its own files. Open https://my302studio.com/team/studios, press "Download data" on it and send them the files before ${until}.`,
          `Nothing is deleted by itself. "Delete" on that page deletes 30 days after you press it, so press it today to keep to the 30 days.`,
        ]
      : [];
  const text = `(A) NOT LIVE UNTIL YOU REPLY\nNothing.\n\n(B) YOUR TO-DO\n${s.business} (${s.email}) cancelled on ${dayLabel(at)}. Their 30-day download window has started and ends on ${until}.\n\n- ${[note, ...steps].join("\n- ")}`;
  const r = await sendTeamMail(env, mailHost(env), { to: TEAM, subject: `ACTION REQUIRED: ${s.business} cancelled`, text, html: `<p>${esc(text).replace(/\n/g, "<br>")}</p>`, replyTo: TEAM });
  if (!r.ok) await db.prepare("UPDATE trial_signups SET cancel_alerted_at = NULL WHERE id = ?").bind(s.id).run();
  return r.ok;
}

async function close(env: StudioEnv, deps: Deps, id: number): Promise<{ done: boolean; retry: boolean }> {
  const db = env.DB!;
  const s = await row(db, id);
  // 'not_ours' = a Payment Link checkout for some other plan: no 302 studio hangs on it.
  if (!s || s.status !== "canceled" || s.setup_state === "not_ours") return { done: true, retry: false };
  if (!s.cancelled_at) await db.prepare("UPDATE trial_signups SET cancelled_at = ? WHERE id = ? AND cancelled_at IS NULL").bind(new Date(deps.now()).toISOString(), id).run();
  const at = s.cancelled_at ? Date.parse(s.cancelled_at) : deps.now();
  let state = s.cancel_pause;
  let note = s.cancel_note ?? "";
  let retry = false;
  // Done once: a studio the team resumes later is never paused again by a replayed event or the daily run.
  if (!state) {
    const o = await pauseStudio({ ...env, DB: db }, deps, s);
    ({ state, note } = o);
    retry = !!o.retry;
    await db.prepare("UPDATE trial_signups SET cancel_pause = ?, cancel_note = ? WHERE id = ?").bind(state, note, id).run();
    if (state) await addFlag(db, id, FLAG[state]);
  }
  const told = s.cancel_alerted_at ? true : await tellTeam({ ...env, DB: db }, deps, s, at, state, note);
  return { done: !!state && told, retry: retry || !told };
}

/** From the webhook: throws when trying again soon could help, so Stripe sends the event again. */
export async function closeCancelled(env: StudioEnv, deps: Deps, id: number): Promise<void> {
  if ((await close(env, deps, id)).retry) throw Object.assign(new Error("cancel_unfinished"), { code: "cancel_unfinished" });
}

/** Daily: every cancelled sign-up whose studio is not dealt with yet, or whose email did not go. */
export async function retryCancelled(env: StudioEnv, deps: Deps): Promise<{ tried: number; failed: number }> {
  const db = env.DB;
  if (!db) return { tried: 0, failed: 0 };
  const { results } = await db
    .prepare("SELECT id FROM trial_signups WHERE status = 'canceled' AND setup_state <> 'not_ours' AND cancelled_at IS NOT NULL AND (cancel_pause IS NULL OR cancel_alerted_at IS NULL) ORDER BY id LIMIT 100")
    .all<{ id: number }>();
  let tried = 0;
  let failed = 0;
  for (const { id } of results ?? []) {
    tried++;
    try {
      if (!(await close(env, deps, id)).done) failed++;
    } catch (e) {
      // One sign-up's trouble never stops the others.
      failed++;
      console.warn("trial.cancel.failed", id, (e as { code?: string })?.code ?? "unknown");
    }
  }
  return { tried, failed };
}
