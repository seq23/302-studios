// Stripe, behind one small file: config (off unless every key and id is real), the API caller (a fetch seam, so tests
// and the fake never reach a network), the Checkout Session the sign-up page creates, the webhook signature check,
// and the setup-fee invoice item.
//
// Docs read 22 Dec 2026 (current): docs.stripe.com/billing/subscriptions/trials, /payments/checkout/free-trials,
// /api/checkout/sessions/create, /api/invoiceitems/create, /api/promotion_codes/list,
// /api/customer_portal/sessions/create, /webhooks#verify-events.
//
// WHY THE SETUP FEE IS NOT IN THE CHECKOUT: Checkout's `line_items` doc says "Line items with one-time Prices will be on
// the initial invoice only", and a trial's initial invoice is made when the trial STARTS, so a one-time setup price there
// would be billed on day 1. Checkout has no `add_invoice_items`. So the fee is a pending invoice item created from the
// signed webhook with `subscription` set: the invoice-item doc says that for subscription invoices it "will be added
// to the next upcoming scheduled invoice", which is the first invoice after the trial.
import type { TeamEnv } from "../team/mail";

export const TRIAL_DAYS = 14;
export const MONTHLY_CENTS = 5000;
export const SETUP_CENTS = 50000;
export const TESTER_SETUP_CENTS = 25000;
export const WEBHOOK_TOLERANCE_S = 300;
export const TZ = "America/Chicago";

export interface TrialEnv extends TeamEnv {
  /** Worker secrets. Unset = the whole sign-up is off. */
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** Plain vars: Stripe ids, never secrets. `price_PLACEHOLDER_...` until Will's account exists. */
  STRIPE_PRICE_MONTHLY?: string;
  STRIPE_PRICE_SETUP?: string;
  STRIPE_TESTER_COUPON?: string;
  /** The customer portal settings scripts/stripe-setup.mjs made. Unset = the account's own default settings. */
  STRIPE_PORTAL_CONFIG?: string;
  /** "1" opens sign-up. Anything else (default "0") shows the waitlist and can charge nobody. */
  TRIAL_SIGNUP_ENABLED?: string;
}

export interface Deps {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  now: () => number;
}
export const realDeps: Deps = { fetch: (i, init) => fetch(i, init), now: () => Date.now() };

const real = (v: string | undefined, prefix: RegExp): v is string => typeof v === "string" && prefix.test(v) && !/PLACEHOLDER/i.test(v);

/** Can the server talk to Stripe and read its webhooks at all? (Existing customers still need the webhook while sign-up is closed.) */
export const stripeReady = (env: TrialEnv): boolean =>
  real(env.STRIPE_SECRET_KEY, /^(sk|rk)_(test|live)_\w{8,}$/) && real(env.STRIPE_WEBHOOK_SECRET, /^whsec_\w{8,}$/);

/** Can we create a tester's promotion code? Needs the key and the tester coupon, not the open switch. */
export const codesReady = (env: TrialEnv): boolean => real(env.STRIPE_SECRET_KEY, /^(sk|rk)_(test|live)_\w{8,}$/) && real(env.STRIPE_TESTER_COUPON, /^[\w-]{3,}$/);

/** New sign-ups are open only with the switch on AND every key and id real. Anything else = waitlist, nothing can charge. */
export const signupsOpen = (env: TrialEnv): boolean =>
  env.TRIAL_SIGNUP_ENABLED === "1" &&
  stripeReady(env) &&
  real(env.STRIPE_PRICE_MONTHLY, /^price_\w+$/) &&
  real(env.STRIPE_PRICE_SETUP, /^price_\w+$/) &&
  real(env.STRIPE_TESTER_COUPON, /^[\w-]{3,}$/);

/**
 * The TEST walk of a closed sign-up (trial/app.ts, team/testHarness.ts): everything real sign-up needs except the
 * switch, and only with a test-mode Stripe key, so a live key can never open anything this way.
 */
export const testSignupsOpen = (env: TrialEnv): boolean =>
  /^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY ?? "") && (env.TEAM_SESSION_SECRET?.length ?? 0) >= 16 && signupsOpen({ ...env, TRIAL_SIGNUP_ENABLED: "1" });

export class StripeError extends Error {
  constructor(
    public status: number,
    public code = "",
  ) {
    super(`stripe ${status} ${code}`.trim());
  }
}

/** One Stripe API call (form-encoded). Errors carry only the status and Stripe's error code, never the body or the key. */
export async function stripeCall<T = Record<string, any>>(env: TrialEnv, deps: Deps, method: "GET" | "POST" | "DELETE", path: string, params: Record<string, string> = {}, idem?: string): Promise<T> {
  if (!env.STRIPE_SECRET_KEY) throw new StripeError(0, "no_key");
  const qs = new URLSearchParams(params).toString();
  const headers: Record<string, string> = { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` };
  if (idem) headers["Idempotency-Key"] = idem;
  const init: RequestInit = { method, headers, signal: AbortSignal.timeout(8000) };
  let url = `https://api.stripe.com${path}`;
  if (method === "GET") {
    if (qs) url += `?${qs}`;
  } else {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = qs;
  }
  let r: Response;
  try {
    r = await deps.fetch(url, init);
  } catch {
    throw new StripeError(0, "network");
  }
  let body: any = null;
  try {
    body = await r.json();
  } catch {
    /* not json */
  }
  if (!r.ok || !body || typeof body !== "object") throw new StripeError(r.status, String(body?.error?.code ?? body?.error?.type ?? "bad_response"));
  return body as T;
}

// ---------- dates ----------
const fmt = (ms: number, locale: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: TZ, ...o }).format(new Date(ms));
/** "6 Jan", the day the card is first charged, in Central time. */
export const dayLabel = (ms: number) => fmt(ms, "en-GB", { day: "numeric", month: "short" });
/** "2027-01-06", for comparing two dates. */
export const dayKey = (ms: number) => fmt(ms, "en-CA", { year: "numeric", month: "2-digit", day: "2-digit" });
const HOUR = 3_600_000;
/**
 * When the trial ends: the instant Stripe is sent, and the day every page and email names.
 * Stripe's Checkout page counts the whole days left when it is opened, so exactly 14 x 24 hours read "13 days free":
 * one hour of slack outlasts the Checkout Session (31 minutes). Stripe takes the first payment about an hour after
 * trial_end (its subscription webhooks guide), so an end late in the evening moves past midnight: the charge then
 * lands on the day we name, never the day after.
 */
export function trialEndMs(nowMs: number): number {
  const end = nowMs + TRIAL_DAYS * 24 * HOUR + HOUR;
  return Number(fmt(end, "en-US", { hour: "2-digit", hourCycle: "h23" })) >= 22 ? end + 2 * HOUR : end;
}

export const dollars = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

/** The disclosure, word for word what the page and Checkout's pay button show. */
export function chargeLine(nowMs: number, tester: boolean): string {
  const end = dayLabel(trialEndMs(nowMs));
  const setup = tester ? TESTER_SETUP_CENTS : SETUP_CENTS;
  return `Free until ${end}. On ${end} we charge ${dollars(setup + MONTHLY_CENTS)} (${dollars(setup)} one-time setup + ${dollars(MONTHLY_CENTS)} first month), then ${dollars(MONTHLY_CENTS)} every month until you cancel. Cancel online any time before ${end} and you pay nothing.`;
}

// ---------- promo code ----------
export const CODE_RE = /^[A-Za-z0-9_-]{3,40}$/;
export type PromoResult = { ok: true; code: string; referrer: string | null } | { ok: false; reason: "invalid" | "unknown" };

/** Asks STRIPE whether the code is a live tester code. The client's word is never used. `unknown` = Stripe could not be asked. */
export async function checkPromo(env: TrialEnv, deps: Deps, raw: string): Promise<PromoResult> {
  const code = raw.trim();
  if (!CODE_RE.test(code)) return { ok: false, reason: "invalid" };
  try {
    const list = await stripeCall<{ data?: any[] }>(env, deps, "GET", "/v1/promotion_codes", { code, active: "true", limit: "1" });
    const p = list.data?.[0];
    if (!p || p.active !== true || String(p.code ?? "").toLowerCase() !== code.toLowerCase()) return { ok: false, reason: "invalid" };
    const nowS = Math.floor(deps.now() / 1000);
    if (typeof p.expires_at === "number" && p.expires_at <= nowS) return { ok: false, reason: "invalid" };
    if (typeof p.max_redemptions === "number" && (p.times_redeemed ?? 0) >= p.max_redemptions) return { ok: false, reason: "invalid" };
    const c = p.promotion?.coupon ?? p.coupon;
    const couponId = typeof c === "string" ? c : c?.id;
    // Only the one tester coupon (50% off the setup fee) is honoured. Any other Stripe code would be a different deal.
    if (!couponId || couponId !== env.STRIPE_TESTER_COUPON) return { ok: false, reason: "invalid" };
    // The page promises 50% off the setup fee: the coupon must really be that.
    const coupon = await stripeCall(env, deps, "GET", `/v1/coupons/${couponId}`);
    if (coupon.valid === false || coupon.percent_off !== 50) return { ok: false, reason: "invalid" };
    const ref = typeof p.metadata?.tester_email === "string" ? p.metadata.tester_email.trim().toLowerCase() : "";
    return { ok: true, code: String(p.code).toUpperCase(), referrer: ref || null };
  } catch {
    return { ok: false, reason: "unknown" };
  }
}

// ---------- prices ----------
/** The page promises $50 a month and $500 setup. Refuse to open a checkout whose Stripe prices are not those. */
export async function pricesMatch(env: TrialEnv, deps: Deps): Promise<boolean> {
  try {
    const [m, s] = await Promise.all([stripeCall(env, deps, "GET", `/v1/prices/${env.STRIPE_PRICE_MONTHLY}`), stripeCall(env, deps, "GET", `/v1/prices/${env.STRIPE_PRICE_SETUP}`)]);
    return m.unit_amount === MONTHLY_CENTS && m.currency === "usd" && m.recurring?.interval === "month" && m.recurring?.interval_count === 1 && s.unit_amount === SETUP_CENTS && s.currency === "usd" && !s.recurring;
  } catch {
    return false;
  }
}

// ---------- the Checkout Session ----------
export interface SessionIn {
  business: string;
  email: string;
  promo: { code: string; referrer?: string | null } | null;
  origin: string;
}
/** The exact form fields sent to Stripe. Pure, so a test can read them. NO one-time line item, ever. */
export function sessionParams(env: TrialEnv, nowMs: number, s: SessionIn): Record<string, string> {
  const tester = !!s.promo;
  const p: Record<string, string> = {
    mode: "subscription",
    "line_items[0][price]": env.STRIPE_PRICE_MONTHLY ?? "",
    "line_items[0][quantity]": "1",
    // The trial ends on the exact day we print. Card required: `payment_method_collection` is "always" (never if_required).
    "subscription_data[trial_end]": String(Math.floor(trialEndMs(nowMs) / 1000)),
    "subscription_data[trial_settings][end_behavior][missing_payment_method]": "cancel",
    payment_method_collection: "always",
    customer_email: s.email,
    "metadata[business]": s.business,
    "subscription_data[metadata][business]": s.business,
    // The day-1 sign promise and the date shown on Stripe's own pay button.
    "custom_text[submit][message]": chargeLine(nowMs, tester),
    success_url: `${s.origin}/start/thanks`,
    cancel_url: `${s.origin}/start`,
    // A short-lived session, so the printed date cannot drift more than 30 minutes.
    expires_at: String(Math.floor(nowMs / 1000) + 30 * 60 + 60),
  };
  if (s.promo) {
    p["metadata[promo_code]"] = s.promo.code;
    p["metadata[tester]"] = "1";
    if (s.promo.referrer) p["metadata[referrer]"] = s.promo.referrer;
    p["subscription_data[metadata][promo_code]"] = s.promo.code;
  }
  return p;
}

export async function createCheckout(env: TrialEnv, deps: Deps, s: SessionIn): Promise<string> {
  const r = await stripeCall<{ url?: string }>(env, deps, "POST", "/v1/checkout/sessions", sessionParams(env, deps.now(), s));
  if (typeof r.url !== "string" || !r.url.startsWith("https://checkout.stripe.com/")) throw new StripeError(502, "no_url");
  return r.url;
}

export async function portalUrl(env: TrialEnv, deps: Deps, customer: string, returnUrl: string): Promise<string> {
  // Settings made by the API are never the account's default, so they are named here.
  const configuration = real(env.STRIPE_PORTAL_CONFIG, /^bpc_\w+$/) ? env.STRIPE_PORTAL_CONFIG : "";
  const r = await stripeCall<{ url?: string }>(env, deps, "POST", "/v1/billing_portal/sessions", { customer, return_url: returnUrl, ...(configuration ? { configuration } : {}) });
  if (typeof r.url !== "string" || !r.url.startsWith("https://billing.stripe.com/")) throw new StripeError(502, "no_url");
  return r.url;
}

// ---------- the setup fee ----------
export type SetupResult = { state: "queued"; item: string } | { state: "failed"; why: string };

/**
 * Add the one-time setup fee as a PENDING invoice item on the subscription, so it lands on the first invoice after the
 * trial and never on day 1. Refuses (and says why) unless the subscription is still trialing, the item is not attached to
 * any invoice yet, and Stripe's price is the amount the page promised. Throws on a Stripe outage so the webhook is retried.
 */
export async function addSetupFee(env: TrialEnv, deps: Deps, o: { customer: string; subscription: string; tester: boolean; exactCents?: number }): Promise<SetupResult & { status: string; trialEnd: number | null }> {
  const sub = await stripeCall(env, deps, "GET", `/v1/subscriptions/${o.subscription}`);
  const nowS = Math.floor(deps.now() / 1000);
  const trialEnd = typeof sub.trial_end === "number" ? sub.trial_end : null;
  const status = String(sub.status ?? "");
  const base = { status, trialEnd };
  if (status !== "trialing" || !trialEnd || trialEnd <= nowS) return { ...base, state: "failed", why: "not_trialing" };
  // A sign-up whose subscription already carries a discount gets the setup fee as an exact, non-discountable
  // amount, so that discount can never touch it and it is never discounted twice.
  const price: Record<string, string> = o.exactCents ? { amount: String(o.exactCents), currency: "usd", discountable: "false" } : { "pricing[price]": env.STRIPE_PRICE_SETUP ?? "" };
  const params: Record<string, string> = {
    customer: o.customer,
    subscription: o.subscription,
    ...price,
    description: "One-time setup fee: we build your studio under your business name and set it up with you",
    "metadata[kind]": "setup_fee",
  };
  if (o.tester && !o.exactCents) params["discounts[0][coupon]"] = env.STRIPE_TESTER_COUPON ?? "";
  const item = await stripeCall(env, deps, "POST", "/v1/invoiceitems", params, `setup-fee:${o.subscription}`);
  const undo = async (why: string): Promise<SetupResult & { status: string; trialEnd: number | null }> => {
    await stripeCall(env, deps, "DELETE", `/v1/invoiceitems/${item.id}`).catch(() => null);
    return { ...base, state: "failed", why };
  };
  // Attached to an invoice already = it would bill now. Take it back out.
  if (item.invoice) return undo("attached_to_invoice");
  if (item.amount !== (o.exactCents ?? SETUP_CENTS)) return undo("price_mismatch");
  return { ...base, state: "queued", item: String(item.id) };
}

/**
 * What is already waiting on this customer's next invoice: our own setup fee (a retried event), or something a
 * person added by hand. Either way nothing more is added.
 */
export async function pendingItems(env: TrialEnv, deps: Deps, customer: string, subscription: string): Promise<{ ours: string | null; other: boolean }> {
  const list = await stripeCall<{ data?: any[] }>(env, deps, "GET", "/v1/invoiceitems", { customer, pending: "true", limit: "20" });
  const items = list.data ?? [];
  const mine = items.find((i) => i?.metadata?.kind === "setup_fee" && (!i.subscription || i.subscription === subscription));
  return { ours: mine ? String(mine.id) : null, other: !mine && items.some((i) => Number(i?.amount) > 0) };
}

// ---------- the webhook signature ----------
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
/** Stripe-Signature: `t=…,v1=…` over `${t}.${rawBody}` with HMAC-SHA256. Any matching v1; only v1 and t are read; 5 minute tolerance. */
export async function verifySignature(rawBody: string, header: string | null, secret: string | undefined, nowS: number, tolerance = WEBHOOK_TOLERANCE_S): Promise<boolean> {
  if (!secret || !header) return false;
  let t = "";
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t") t = v;
    else if (k === "v1") sigs.push(v);
  }
  const ts = Number(t);
  if (!/^\d+$/.test(t) || !sigs.length || Math.abs(nowS - ts) > tolerance) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${rawBody}`)));
  return sigs.some((s) => sameString(s, expected));
}

/** For tests and the setup doc: sign a body the way Stripe does. */
export async function signForTest(rawBody: string, secret: string, tS: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `t=${tS},v1=${hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${tS}.${rawBody}`)))}`;
}
