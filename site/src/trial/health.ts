// The checkout health check (GET /api/checkout/health, bearer TEAM_ADMIN_KEY). After each deploy it proves that a live
// Checkout can open with the real price ids and that Stripe takes the tester coupon: it creates the Session the /start
// button creates, expires it at once, and does the same with the coupon attached. Nobody is charged, no customer or
// subscription is made (in subscription mode Stripe makes those only when a person completes the page), and the
// Session's address is never returned. It never reads or changes TRIAL_SIGNUP_ENABLED: /start stays as it was.
//
// Docs read 23 Dec 2026: docs.stripe.com/api/checkout/sessions/create and /expire, /api/prices/object,
// /api/coupons/object.
//
// THE TRIAL: the site promises TRIAL_DAYS free, so each opened Session must ask for nothing today (`amount_total` 0).
// That is all an open Session says about a trial: Stripe's Checkout Session has no trial_end or trial length (API spec
// 2026-09-30), so the LENGTH is not read back here. It is the trial_end sessionParams sends, pinned by the unit tests.
import { timingSafeEqual } from "../../../shared/emailCode";
import { pricesMatch, realDeps, sessionParams, signupsOpen, stripeCall, StripeError, type Deps, type TrialEnv } from "./stripe";

export const HEALTH_PATH = "/api/checkout/health";

export interface Health {
  ok: boolean;
  livemode: boolean;
  /** Every key and id that open sign-up needs is real (the open switch itself is not read). */
  configured: boolean;
  prices: { amountsMatch: boolean; monthlyActive: boolean; setupActive: boolean };
  coupon: { valid: boolean };
  promoCodesReadable: boolean;
  sessions: { opened: number; expired: number };
  /** Opened Sessions that ask for nothing today: Stripe took a free trial (its length is not on a Session). */
  trialSessions: number;
  /** Short codes only (Stripe's status and error code), never a message, key or address. */
  problems: string[];
}

const why = (e: unknown): string => (e instanceof StripeError ? e.message : "error");

/** True only when Stripe itself says the Session is expired. */
async function expire(env: TrialEnv, deps: Deps, id: string): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    try {
      if ((await stripeCall(env, deps, "POST", `/v1/checkout/sessions/${id}/expire`)).status === "expired") return true;
    } catch {
      /* try again, then ask */
    }
  }
  try {
    // The answer to an expire can be lost after Stripe did it.
    return (await stripeCall(env, deps, "GET", `/v1/checkout/sessions/${id}`)).status === "expired";
  } catch {
    return false;
  }
}

async function openThenExpire(env: TrialEnv, deps: Deps, params: Record<string, string>): Promise<{ opened: boolean; expired: boolean; live: boolean; trial: boolean; problem: string }> {
  const idem = `checkout-health-${crypto.randomUUID()}`;
  let made: Record<string, any> | null = null;
  let problem = "";
  // A lost answer is asked again with the same key: Stripe returns the same Session, so it can still be expired.
  for (let i = 0; i < 2 && !made; i++) {
    try {
      made = await stripeCall(env, deps, "POST", "/v1/checkout/sessions", params, idem);
    } catch (e) {
      problem = why(e);
      if (!(e instanceof StripeError && e.status === 0)) break;
    }
  }
  const id = typeof made?.id === "string" && /^cs_\w+$/.test(made.id) ? made.id : "";
  if (!made || !id) return { opened: false, expired: false, live: false, trial: false, problem: problem || "no_session_id" };
  const usable = typeof made.url === "string" && made.url.startsWith("https://checkout.stripe.com/");
  const expired = await expire(env, deps, id);
  // The id opens nothing by itself; it is what finds the Session in the dashboard. It expires by itself in 31 minutes.
  if (!expired) console.warn("checkout.health.unexpired", id);
  // Only a real 0 counts: a missing total is not proof of a trial.
  return { opened: true, expired, live: made.livemode === true, trial: made.amount_total === 0, problem: !usable ? "no_checkout_url" : expired ? "" : "not_expired" };
}

export async function checkoutHealth(env: TrialEnv, deps: Deps, origin: string): Promise<Health> {
  const h: Health = {
    ok: false,
    livemode: false,
    // The same test /start makes, asked as if the switch were on.
    configured: signupsOpen({ ...env, TRIAL_SIGNUP_ENABLED: "1" }),
    prices: { amountsMatch: false, monthlyActive: false, setupActive: false },
    coupon: { valid: false },
    promoCodesReadable: false,
    sessions: { opened: 0, expired: 0 },
    trialSessions: 0,
    problems: [],
  };
  if (!h.configured) {
    h.problems.push("not_configured");
    return h;
  }
  const live: boolean[] = [];
  const read = async (what: string, path: string, params: Record<string, string> = {}) => {
    try {
      return await stripeCall(env, deps, "GET", path, params);
    } catch (e) {
      h.problems.push(`${what}: ${why(e)}`);
      return null;
    }
  };

  h.prices.amountsMatch = await pricesMatch(env, deps);
  if (!h.prices.amountsMatch) h.problems.push("price_amounts");
  for (const [name, id] of [["monthlyActive", env.STRIPE_PRICE_MONTHLY], ["setupActive", env.STRIPE_PRICE_SETUP]] as const) {
    const price = await read(name, `/v1/prices/${id}`);
    h.prices[name] = price?.active === true;
    if (price) live.push(price.livemode === true);
    if (price && price.active !== true) h.problems.push(`${name}: inactive`);
  }

  const coupon = await read("coupon", `/v1/coupons/${env.STRIPE_TESTER_COUPON}`);
  h.coupon.valid = coupon?.valid === true && coupon.percent_off === 50;
  if (coupon) live.push(coupon.livemode === true);
  if (coupon && !h.coupon.valid) h.problems.push("coupon: not_valid_half_off");

  // /start looks a tester's code up in this list: a key that may not read it turns every tester away.
  const codes = await read("promo_codes", "/v1/promotion_codes", { limit: "1" });
  h.promoCodesReadable = Array.isArray(codes?.data);

  const who = { business: "TEST checkout health (deploy)", email: "checkout-health@example.com", origin };
  const now = deps.now();
  const tester = sessionParams(env, now, { ...who, promo: { code: "HEALTHCHECK" } });
  // /start takes the tester's half off the setup fee later (addSetupFee). Attaching it here makes Stripe check it.
  tester["discounts[0][coupon]"] = env.STRIPE_TESTER_COUPON!;
  for (const [name, params] of [["session", sessionParams(env, now, { ...who, promo: null })], ["tester_session", tester]] as const) {
    const s = await openThenExpire(env, deps, params);
    if (s.opened) h.sessions.opened++;
    if (s.opened) live.push(s.live);
    if (s.expired) h.sessions.expired++;
    if (s.problem) h.problems.push(`${name}: ${s.problem}`);
    if (s.trial) h.trialSessions++;
    else if (s.opened) h.problems.push(`${name}: trial_not_applied`);
  }

  h.livemode = live.length > 0 && live.every(Boolean);
  if (!h.livemode) h.problems.push("not_livemode");
  h.ok = h.problems.length === 0 && h.coupon.valid && h.promoCodesReadable && h.sessions.opened === 2 && h.sessions.expired === 2;
  return h;
}

export async function handleCheckoutHealth(request: Request, env: TrialEnv, deps: Deps = realDeps): Promise<Response> {
  const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  // Refused before any Stripe call: no key on this site, or not that key.
  const key = env.TEAM_ADMIN_KEY ?? "";
  if (key.length < 32 || !timingSafeEqual(request.headers.get("authorization") ?? "", `Bearer ${key}`)) return json({ ok: false, error: "unauthorized" }, 401);
  if (request.method !== "GET") return json({ ok: false, error: "method" }, 405);
  const h = await checkoutHealth(env, deps, new URL(request.url).origin);
  if (!h.ok) console.warn("checkout.health.failed", h.problems.join(", "));
  return json(h, h.ok ? 200 : 503);
}
