// The self-serve sign-up: /start (page, waitlist, go to Stripe Checkout), /start/manage (cancel link from the emails),
// /api/stripe/webhook (the signed record of what Stripe did), and the daily reminder run.
// Money rules, each guarded by tests/unit/trial-*.test.ts:
//  - Nothing here can charge on day 1: the Checkout Session has no one-time line (stripe.ts sessionParams) and the
//    setup fee is a pending invoice item added only to a subscription that is still trialing (addSetupFee).
//  - Closed (switch off, key unset, placeholder id) = a waitlist page. Stripe down = the same page. Never a 500.
//  - A webhook without a valid signature records nothing. A replayed event records nothing twice.
//  - The promo code is checked against Stripe on the server, never believed from the browser.
import { hmacHex, timingSafeEqual, underIpLimit } from "../../../shared/emailCode";
import { cleanEmail } from "../team/db";
import { esc, sendTeamMail, type Mail } from "../team/mail";
import { messagePage, startPage, thanksPage, waitlistPage } from "./pages";
import { addSetupFee, checkPromo, createCheckout, dayKey, dayLabel, dollars, MONTHLY_CENTS, portalUrl, pricesMatch, realDeps, signupsOpen, stripeReady, trialEndMs, verifySignature, SETUP_CENTS, TESTER_SETUP_CENTS, type Deps, type TrialEnv } from "./stripe";

const GO_PER_IP = 10;
const WAITLIST_PER_IP = 5;
const MANAGE_PER_IP = 20;
const WEBHOOK_MAX_BYTES = 256 * 1024;
const FORM_MAX_BYTES = 4096;

const HEADERS: Record<string, string> = {
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self' https://checkout.stripe.com; base-uri 'none'; frame-ancestors 'none'",
  "Cache-Control": "no-store",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};
const html = (body: string, status = 200, robots = true) =>
  new Response(body, { status, headers: { ...HEADERS, "Content-Type": "text/html; charset=utf-8", ...(robots ? {} : { "X-Robots-Tag": "noindex, nofollow" }) } });
const see = (to: string) => new Response(null, { status: 303, headers: { ...HEADERS, Location: to } });
const jsonOut = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...HEADERS, "Content-Type": "application/json" } });

const storeErr = (e: unknown) => console.warn("trial.store.failed", (e as { code?: string })?.code ?? "unknown");
/** "ok", "over" (too many tries), or "store" (the limit store failed: refused, but never blamed on the visitor). */
async function tries(db: D1Database, route: string, request: Request, max: number): Promise<"ok" | "over" | "store"> {
  let failed = false;
  const ok = await underIpLimit(db, route, request.headers.get("cf-connecting-ip"), max, undefined, (e) => { failed = true; storeErr(e); });
  return ok ? "ok" : failed ? "store" : "over";
}

/** Sign-up is open only when the switch, the Stripe keys, the ids AND the secret that signs the cancel links are all real. */
export const canOpen = (env: TrialEnv): boolean => !!env.DB && signupsOpen(env) && typeof env.TEAM_SESSION_SECRET === "string" && env.TEAM_SESSION_SECRET.length >= 16;

async function readForm(request: Request): Promise<Record<string, string> | null> {
  if (Number(request.headers.get("content-length") ?? 0) > FORM_MAX_BYTES) return null;
  try {
    const text = await request.text();
    if (text.length > FORM_MAX_BYTES) return null;
    const out: Record<string, string> = {};
    for (const [k, v] of new URLSearchParams(text)) if (!(k in out)) out[k] = v;
    return out;
  } catch {
    return null;
  }
}
const sameOrigin = (request: Request, url: URL) => request.headers.get("origin") === url.origin;
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");

// ---------- the cancel link ----------
export async function manageToken(env: TrialEnv, signupId: number): Promise<string | null> {
  if (!env.TEAM_SESSION_SECRET) return null;
  return `${signupId}.${await hmacHex(env.TEAM_SESSION_SECRET, `manage:${signupId}`)}`;
}
async function manageId(env: TrialEnv, token: string): Promise<number | null> {
  const [id, mac] = token.split(".");
  if (!env.TEAM_SESSION_SECRET || !/^\d{1,12}$/.test(id ?? "") || !mac) return null;
  return timingSafeEqual(mac, await hmacHex(env.TEAM_SESSION_SECRET, `manage:${id}`)) ? Number(id) : null;
}

// ---------- the routes ----------
export async function handleTrial(request: Request, env: TrialEnv, deps: Deps = realDeps): Promise<Response> {
  const url = new URL(request.url);
  const p = url.pathname.replace(/\/+$/, "") || "/";
  const post = request.method === "POST";
  if (p === "/api/stripe/webhook") return post ? webhook(request, env, deps) : new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  if (p === "/start" && request.method === "GET") return startGet(url, env, deps);
  if (p === "/start/thanks" && request.method === "GET") return html(thanksPage(), 200, false);
  if (p === "/start/manage" && request.method === "GET") return manage(request, url, env, deps);
  if (p === "/start/go" && post) return go(request, url, env, deps);
  if (p === "/start/waitlist" && post) return joinWaitlist(request, url, env);
  return html(messagePage("Not found", "That page does not exist."), 404, false);
}

function startGet(url: URL, env: TrialEnv, deps: Deps): Response {
  if (!canOpen(env)) return html(waitlistPage(), 200, false);
  return html(startPage({ now: deps.now(), code: clean(url.searchParams.get("code"), 40) }));
}

async function joinWaitlist(request: Request, url: URL, env: TrialEnv): Promise<Response> {
  if (!sameOrigin(request, url)) return html(messagePage("That did not work", "Reload the page and try again."), 403, false);
  if (!env.DB) return html(waitlistPage({ error: "We could not save that just now. Please try again in a few minutes." }), 503, false);
  const t = await tries(env.DB, "start-waitlist", request, WAITLIST_PER_IP);
  if (t === "store") return html(waitlistPage({ error: "We could not save that just now. Please try again in a few minutes." }), 503, false);
  if (t === "over") return html(waitlistPage({ error: "Too many tries from this connection. Please wait a few minutes." }), 429, false);
  const form = await readForm(request);
  const email = cleanEmail(form?.email);
  if (!email) return html(waitlistPage({ error: "That email does not look right. Please check it." }), 400, false);
  try {
    await env.DB.prepare("INSERT OR IGNORE INTO waitlist (email, created_at) VALUES (?, ?)").bind(email, new Date().toISOString()).run();
  } catch (e) {
    storeErr(e);
    return html(waitlistPage({ error: "We could not save that just now. Please try again in a few minutes." }), 503, false);
  }
  return html(waitlistPage({ done: true }), 200, false);
}

const DOWN = "We could not reach our payment provider just now, and nothing was charged. Please try again in a few minutes, or write to info@my302studio.com.";

async function go(request: Request, url: URL, env: TrialEnv, deps: Deps): Promise<Response> {
  if (!sameOrigin(request, url)) return html(messagePage("That did not work", "Reload the page and try again."), 403, false);
  if (!canOpen(env)) return html(waitlistPage(), 200, false);
  const t = await tries(env.DB!, "start-go", request, GO_PER_IP);
  if (t === "store") return html(waitlistPage({ error: "We could not start your sign-up just now, and nothing was charged. Please try again in a few minutes." }), 503, false);
  if (t === "over") return html(messagePage("Too many tries", "Too many tries from this connection. Please wait a few minutes and try again."), 429, false);
  const form = await readForm(request);
  const now = deps.now();
  const business = clean(form?.business, 80);
  const email = cleanEmail(form?.email);
  const code = clean(form?.code, 40);
  const again = (error: string, status = 400) => html(startPage({ now, business, email: email ?? clean(form?.email, 200), code, error }), status, false);
  if (!form) return again("That did not send. Please try again.");
  if (!business) return again("Please add your business name.");
  if (!email) return again("That email does not look right. Please check it.");
  if (form.agree !== "yes") return again("Please tick the box to agree to the Terms and confirm you are 18 or older.");
  // The date the person read must be the date we charge. If the page is older than the day, show the new date first.
  if (form.ends !== dayKey(trialEndMs(now))) return again(`The date has moved on. Please read the new date below and press the button again.`);
  const promo = code ? await checkPromo(env, deps, code) : null;
  if (promo && !promo.ok) {
    return promo.reason === "invalid" ? again("That code is not valid. Check it, or clear the box to sign up without one.") : html(waitlistPage({ error: DOWN }), 503, false);
  }
  try {
    if (!(await pricesMatch(env, deps))) throw new Error("price_mismatch");
    const to = await createCheckout(env, deps, { business, email, promo: promo ? { code: promo.code, referrer: promo.referrer } : null, origin: url.origin });
    return see(to);
  } catch (e) {
    console.warn("trial.checkout.failed", (e as { code?: string; message?: string })?.code ?? (e as Error)?.message ?? "unknown");
    return html(waitlistPage({ error: DOWN }), 503, false);
  }
}

async function manage(request: Request, url: URL, env: TrialEnv, deps: Deps): Promise<Response> {
  const bad = () => html(messagePage("That link does not work", "The link is incomplete or old. Write to info@my302studio.com and we will cancel or change your plan for you."), 400, false);
  if (!env.DB || !stripeReady(env)) return html(messagePage("Please write to us", "Cancelling online is not available just now. Write to info@my302studio.com and we will cancel it for you the same day, and nothing will be charged."), 503, false);
  const t = await tries(env.DB, "start-manage", request, MANAGE_PER_IP);
  if (t === "store") return html(messagePage("Please write to us", "Cancelling online is not available just now. Write to info@my302studio.com and we will cancel it for you the same day, and nothing will be charged."), 503, false);
  if (t === "over") return html(messagePage("Too many tries", "Please wait a few minutes and try again."), 429, false);
  const id = await manageId(env, url.searchParams.get("t") ?? "");
  if (id == null) return bad();
  try {
    const row = await env.DB.prepare("SELECT customer FROM trial_signups WHERE id = ?").bind(id).first<{ customer: string | null }>();
    if (!row?.customer) return bad();
    return see(await portalUrl(env, deps, row.customer, `${url.origin}/`));
  } catch (e) {
    storeErr(e);
    return html(messagePage("Please write to us", "Cancelling online is not working just now. Write to info@my302studio.com and we will cancel it for you the same day, and nothing will be charged."), 503, false);
  }
}

// ---------- the webhook ----------
interface StripeEvent {
  id?: string;
  type?: string;
  data?: { object?: Record<string, any> };
}

async function webhook(request: Request, env: TrialEnv, deps: Deps): Promise<Response> {
  // Without both the key and the signing secret nothing can be verified, so nothing is recorded.
  if (!env.DB || !stripeReady(env)) return jsonOut({ error: "off" }, 503);
  if (Number(request.headers.get("content-length") ?? 0) > WEBHOOK_MAX_BYTES) return jsonOut({ error: "too_big" }, 413);
  const raw = await request.text();
  if (raw.length > WEBHOOK_MAX_BYTES) return jsonOut({ error: "too_big" }, 413);
  if (!(await verifySignature(raw, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET, Math.floor(deps.now() / 1000)))) return jsonOut({ error: "bad_signature" }, 400);
  let ev: StripeEvent;
  try {
    ev = JSON.parse(raw);
  } catch {
    return jsonOut({ error: "bad_json" }, 400);
  }
  if (typeof ev.id !== "string" || typeof ev.type !== "string" || !ev.data?.object) return jsonOut({ error: "bad_event" }, 400);
  const db = env.DB;
  try {
    await db.prepare("INSERT OR IGNORE INTO trial_events (id, type, received_at, done) VALUES (?, ?, ?, 0)").bind(ev.id, ev.type, new Date(deps.now()).toISOString()).run();
    const seen = await db.prepare("SELECT done FROM trial_events WHERE id = ?").bind(ev.id).first<{ done: number }>();
    if (seen?.done === 1) return jsonOut({ ok: true, duplicate: true });
    await handleEvent(env, deps, ev.type, ev.data.object);
    await db.prepare("UPDATE trial_events SET done = 1 WHERE id = ?").bind(ev.id).run();
  } catch (e) {
    // 5xx: Stripe retries, and every handler below is safe to run twice.
    console.warn("trial.webhook.failed", ev.type, (e as { code?: string })?.code ?? "unknown");
    return jsonOut({ error: "retry" }, 500);
  }
  return jsonOut({ ok: true });
}

const subOfInvoice = (inv: Record<string, any>): string | null => {
  const s = inv.subscription ?? inv.parent?.subscription_details?.subscription;
  return typeof s === "string" ? s : typeof s?.id === "string" ? s.id : null;
};

async function handleEvent(env: TrialEnv, deps: Deps, type: string, obj: Record<string, any>): Promise<void> {
  const db = env.DB!;
  if (type === "checkout.session.completed") return onCheckout(env, deps, obj);
  if (type === "customer.subscription.updated" || type === "customer.subscription.deleted") {
    if (typeof obj.id !== "string") return;
    const status = type.endsWith("deleted") ? "canceled" : String(obj.status ?? "");
    if (!status) return;
    const end = typeof obj.trial_end === "number" ? new Date(obj.trial_end * 1000).toISOString() : null;
    await db.prepare("UPDATE trial_signups SET status = ?, trial_end = COALESCE(?, trial_end) WHERE subscription = ?").bind(status, end, obj.id).run();
    return;
  }
  if (type === "invoice.paid") {
    const sub = subOfInvoice(obj);
    if (!sub || typeof obj.id !== "string" || !(Number(obj.amount_paid) > 0)) return;
    const row = await db.prepare("SELECT id FROM trial_signups WHERE subscription = ?").bind(sub).first<{ id: number }>();
    if (!row) return;
    await db.prepare("INSERT OR IGNORE INTO trial_invoices (invoice_id, signup_id, paid_at) VALUES (?, ?, ?)").bind(obj.id, row.id, new Date(deps.now()).toISOString()).run();
    await db.prepare("UPDATE trial_signups SET status = 'active' WHERE id = ? AND status IN ('trialing', 'incomplete', 'past_due')").bind(row.id).run();
  }
}

async function onCheckout(env: TrialEnv, deps: Deps, s: Record<string, any>): Promise<void> {
  const db = env.DB!;
  const business = clean(s.metadata?.business, 80);
  // Only sessions this page created (they carry our business metadata); anything else in the account is not ours.
  if (s.mode !== "subscription" || !business || typeof s.id !== "string" || typeof s.customer !== "string" || typeof s.subscription !== "string") return;
  const email = cleanEmail(s.customer_details?.email ?? s.customer_email);
  if (!email) throw new Error("no_email");
  const tester = s.metadata?.tester === "1" && !!clean(s.metadata?.promo_code, 40);
  const promo = tester ? clean(s.metadata.promo_code, 40).toUpperCase() : null;
  const referrer = tester ? cleanEmail(s.metadata?.referrer) : null;
  const setupCents = tester ? TESTER_SETUP_CENTS : SETUP_CENTS;
  await db
    .prepare("INSERT OR IGNORE INTO trial_signups (created_at, business, email, promo_code, referrer_email, checkout_session, customer, subscription, setup_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(new Date(deps.now()).toISOString(), business, email, promo, referrer, s.id, s.customer, s.subscription, setupCents)
    .run();
  const row = await db.prepare("SELECT id, setup_state FROM trial_signups WHERE checkout_session = ?").bind(s.id).first<{ id: number; setup_state: string }>();
  if (!row) throw new Error("not_recorded");
  if (row.setup_state === "pending") {
    // A Stripe outage here throws, the webhook answers 500 and Stripe retries; the idempotency key stops a second item.
    const r = await addSetupFee(env, deps, { customer: s.customer, subscription: s.subscription, tester });
    await db
      .prepare("UPDATE trial_signups SET setup_state = ?, setup_item = ?, status = ?, trial_end = COALESCE(?, trial_end) WHERE id = ?")
      .bind(r.state, r.state === "queued" ? r.item : r.why, r.status || "trialing", r.trialEnd ? new Date(r.trialEnd * 1000).toISOString() : null, row.id)
      .run();
  }
  await sendConfirmation(env, deps, row.id);
}

// ---------- emails ----------
const MAILHOST = "my302studio.com";
/** Local fakes (FAKE_SERVICES=1, never set in production) send through the in-memory outbox; everything else is real mail. */
const mailHost = (env: TrialEnv) => (env.FAKE_SERVICES === "1" ? "localhost" : MAILHOST);
const REPLY = "info@my302studio.com";

interface Signup {
  id: number;
  created_at: string;
  business: string;
  email: string;
  promo_code: string | null;
  status: string;
  trial_end: string | null;
  setup_cents: number;
}

function endLabel(s: Signup): string {
  return dayLabel(s.trial_end ? Date.parse(s.trial_end) : Date.parse(s.created_at) + 14 * 86_400_000);
}

export async function trialMail(env: TrialEnv, s: Signup, kind: "welcome" | "d7" | "d12"): Promise<Mail> {
  const end = endLabel(s);
  const tok = await manageToken(env, s.id);
  const cancel = tok ? `https://${MAILHOST}/start/manage?t=${encodeURIComponent(tok)}` : "";
  const total = dollars(s.setup_cents + MONTHLY_CENTS);
  const money = `On ${end} we charge ${total} (${dollars(s.setup_cents)} one-time setup + ${dollars(MONTHLY_CENTS)} first month), then ${dollars(MONTHLY_CENTS)} every month until you cancel.`;
  const cancelLine = cancel ? `Cancel online any time before ${end} and you pay nothing: ${cancel}` : `To cancel before ${end} and pay nothing, reply to this email.`;
  const opening = {
    welcome: `Your free 14 days have started, and nothing has been charged. Your card is saved with Stripe.`,
    d7: `Your free trial has 7 days left. Nothing has been charged so far.`,
    d12: `Your free trial ends in 2 days, on ${end}. Nothing has been charged so far.`,
  }[kind];
  const subject = { welcome: "You are in: your free 14 days have started", d7: `7 days left of your free trial (ends ${end})`, d12: `Your free trial ends in 2 days (${end})` }[kind];
  const text = `Hi ${s.business},\n\n${opening}\n\n${money}\n\n${cancelLine}\n\nCancelling pauses your studio. You have 30 days to download your files, then everything in it is deleted. You get a receipt by email when we charge.\n\nQuestions? Reply to this email.\n\n302 Studios`;
  const body = esc(text).replace(/(https:\/\/[^\s<]+)/, '<a href="$1">$1</a>').replace(/\n\n/g, "</p><p>").replace(/\n/g, "<br>");
  return { to: s.email, subject, text, html: `<p>${body}</p>`, replyTo: REPLY };
}

async function sendConfirmation(env: TrialEnv, deps: Deps, id: number): Promise<void> {
  const db = env.DB!;
  const s = await db.prepare("SELECT id, created_at, business, email, promo_code, status, trial_end, setup_cents FROM trial_signups WHERE id = ?").bind(id).first<Signup>();
  if (!s) return;
  // Claim first, so a replayed event never sends it twice; give the claim back if the send fails.
  const claim = await db.prepare("INSERT OR IGNORE INTO trial_reminders (signup_id, kind, sent_at) VALUES (?, 'welcome', ?)").bind(id, new Date(deps.now()).toISOString()).run();
  if (!claim.meta?.changes) return;
  const r = await sendTeamMail(env, mailHost(env), await trialMail(env, s, "welcome"));
  if (!r.ok) {
    await db.prepare("DELETE FROM trial_reminders WHERE signup_id = ? AND kind = 'welcome'").bind(id).run();
    throw new Error("confirmation_not_sent");
  }
}

/**
 * Daily: the day-7 and day-12 reminders, only to trialing sign-ups whose trial has not ended. A reminder that is
 * missed is not sent late: day 7 is skipped once it is day 12 or later, day 12 once the trial is over.
 */
export async function runReminders(env: TrialEnv, deps: Deps = realDeps): Promise<{ sent: number; failed: number }> {
  const db = env.DB;
  if (!db) return { sent: 0, failed: 0 };
  const now = deps.now();
  const { results } = await db.prepare("SELECT id, created_at, business, email, promo_code, status, trial_end, setup_cents FROM trial_signups WHERE status = 'trialing'").all<Signup>();
  let sent = 0;
  let failed = 0;
  for (const s of results ?? []) {
    const end = s.trial_end ? Date.parse(s.trial_end) : Date.parse(s.created_at) + 14 * 86_400_000;
    if (!(end > now)) continue;
    const days = Math.floor((now - Date.parse(s.created_at)) / 86_400_000);
    const kind = days >= 12 ? "d12" : days >= 7 ? "d7" : null;
    if (!kind) continue;
    const claim = await db.prepare("INSERT OR IGNORE INTO trial_reminders (signup_id, kind, sent_at) VALUES (?, ?, ?)").bind(s.id, kind, new Date(now).toISOString()).run();
    if (!claim.meta?.changes) continue;
    const r = await sendTeamMail(env, mailHost(env), await trialMail(env, s, kind));
    if (r.ok) sent++;
    else {
      failed++;
      await db.prepare("DELETE FROM trial_reminders WHERE signup_id = ? AND kind = ?").bind(s.id, kind).run();
    }
  }
  return { sent, failed };
}

// ---------- the team page ----------
export interface SignupRow extends Signup {
  setup_state: string;
  handed_over_at: string | null;
  paid_months: number;
}
export interface ReferralRow {
  code: string;
  referrer: string | null;
  signups: number;
  qualified: number;
}

export async function listSignups(db: D1Database): Promise<SignupRow[]> {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.created_at, s.business, s.email, s.promo_code, s.status, s.trial_end, s.setup_cents, s.setup_state, s.handed_over_at,
        (SELECT COUNT(*) FROM trial_invoices i WHERE i.signup_id = s.id) AS paid_months
       FROM trial_signups s ORDER BY s.handed_over_at IS NOT NULL, s.id DESC LIMIT 200`,
    )
    .all<SignupRow>();
  return results ?? [];
}

/** A sign-up counts for its tester's code once it has paid 2 months and is still active; never the tester's own email. */
export async function referralCounts(db: D1Database): Promise<ReferralRow[]> {
  const { results } = await db
    .prepare(
      `SELECT s.promo_code AS code, MAX(s.referrer_email) AS referrer, COUNT(*) AS signups,
        SUM(CASE WHEN s.status = 'active'
              AND (SELECT COUNT(*) FROM trial_invoices i WHERE i.signup_id = s.id) >= 2
              AND lower(s.email) <> lower(COALESCE(s.referrer_email, '')) THEN 1 ELSE 0 END) AS qualified
       FROM trial_signups s WHERE s.promo_code IS NOT NULL GROUP BY s.promo_code ORDER BY s.promo_code`,
    )
    .all<ReferralRow>();
  return results ?? [];
}

export async function markHandedOver(db: D1Database, id: number, nowIso: string): Promise<boolean> {
  const r = await db.prepare("UPDATE trial_signups SET handed_over_at = ? WHERE id = ? AND handed_over_at IS NULL").bind(nowIso, id).run();
  return !!r.meta?.changes;
}
