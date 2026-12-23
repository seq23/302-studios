// A checkout made on the existing Stripe Payment Link (not on our /start page) is a sign-up too. It carries no
// business metadata, so what it is, what it costs and who referred it are read back from Stripe, never guessed:
// anything that does not clearly match is recorded, flagged for a person and charged nothing extra.
import { cleanEmail } from "../team/db";
import { MONTHLY_CENTS, SETUP_CENTS, TESTER_SETUP_CENTS, stripeCall, type Deps, type TrialEnv } from "./stripe";

/** The one shared code already printed on the Payment Link. */
export const SHARED_CODE = "STUDIO50";

export interface LinkSignup {
  business: string;
  email: string;
  promo: string | null;
  referrer: string | null;
  setupCents: number;
  /** pending = queue the setup fee; manual = queue nothing, a person decides; not_ours = not the 302 plan. */
  setupState: "pending" | "manual" | "not_ours";
  planDiscount: boolean;
  status: string;
  /** The subscription's own trial end; null = it has none, so no date is ever shown. */
  trialEnd: string | null;
  /** Stripe took money at checkout: nothing we send may call it free or uncharged. */
  paid: boolean;
  flags: string[];
}

const idOf = (v: unknown): string => (typeof v === "string" ? v : typeof (v as { id?: unknown })?.id === "string" ? (v as { id: string }).id : "");
const text = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** The business name: a field the link asks for, else Stripe's business name, else the front of the email. */
function businessOf(s: Record<string, any>, email: string): { business: string; fromEmail: boolean } {
  const fields: any[] = Array.isArray(s.custom_fields) ? s.custom_fields.filter((f) => f?.type === "text" && text(f.text?.value, 80)) : [];
  const named = fields.find((f) => /business|company|studio|brand/i.test(`${f.key ?? ""} ${f.label?.custom ?? ""}`)) ?? (fields.length === 1 ? fields[0] : null);
  const given = text(named?.text?.value, 80) || text(s.collected_information?.business_name, 80) || text(s.customer_details?.business_name, 80);
  if (given) return { business: given, fromEmail: false };
  const front = email.split("@")[0]!.split("+")[0]!.replace(/[._-]+/g, " ").trim();
  return { business: front.replace(/(^| )(\p{L})/gu, (_m, a, b) => a + b.toUpperCase()).slice(0, 80) || email, fromEmail: true };
}

/** Every discount on this checkout, from the three places Stripe can show one. */
function discountsOf(...lists: unknown[]): { promo: string; coupon: string }[] {
  const out: { promo: string; coupon: string }[] = [];
  for (const list of lists) {
    for (const d of Array.isArray(list) ? (list as any[]) : []) {
      if (!d || typeof d !== "object") continue;
      const one = { promo: idOf(d.promotion_code), coupon: idOf(d.coupon) || idOf(d.source?.coupon) };
      if ((one.promo || one.coupon) && !out.some((x) => (one.promo && x.promo === one.promo) || (one.coupon && x.coupon === one.coupon))) out.push(one);
    }
    // The first list that shows anything is enough: they describe the same discount.
    if (out.length) return out;
  }
  return out;
}

/** Reads the subscription, its discount and the code behind it. Throws when Stripe cannot be asked (the webhook retries). */
export async function readLinkSignup(env: TrialEnv, deps: Deps, s: Record<string, any>): Promise<LinkSignup> {
  const email = cleanEmail(s.customer_details?.email ?? s.customer_email);
  if (!email) throw new Error("no_email");
  const name = businessOf(s, email);
  const flags: string[] = name.fromEmail ? ["business name taken from the email: check it with Edit brand"] : [];
  const sub = await stripeCall(env, deps, "GET", `/v1/subscriptions/${s.subscription}`, { "expand[0]": "discounts", "expand[1]": "latest_invoice.discounts" });
  const status = String(sub.status ?? "");
  const trialEnd = typeof sub.trial_end === "number" ? new Date(sub.trial_end * 1000).toISOString() : null;
  const paid = typeof s.amount_total === "number" && s.amount_total > 0;
  const base = { business: name.business, email, status, trialEnd, paid, flags };
  const items: any[] = sub.items?.data ?? [];
  const price = items[0]?.price;
  if (items.length !== 1 || price?.unit_amount !== MONTHLY_CENTS || price?.currency !== "usd" || price?.recurring?.interval !== "month" || (price.recurring.interval_count ?? 1) !== 1 || (items[0]?.quantity ?? 1) !== 1) {
    flags.push("this Payment Link checkout is not the $50 a month plan: no studio, no setup fee, no reminders");
    return { ...base, promo: null, referrer: null, setupCents: 0, setupState: "not_ours", planDiscount: false };
  }
  const found = discountsOf(s.discounts, sub.discounts, sub.latest_invoice?.discounts);
  let promo: string | null = null;
  let referrer: string | null = null;
  let couponId = "";
  let half = false;
  const d = found[0];
  if (d) {
    let code: any = null;
    if (d.promo) code = await stripeCall(env, deps, "GET", `/v1/promotion_codes/${d.promo}`);
    couponId = d.coupon || idOf(code?.promotion?.coupon ?? code?.coupon);
    promo = text(code?.code, 40).toUpperCase() || null;
    referrer = cleanEmail(code?.metadata?.tester_email);
    const coupon = couponId ? await stripeCall(env, deps, "GET", `/v1/coupons/${couponId}`) : null;
    half = found.length === 1 && coupon?.percent_off === 50 && (promo === SHARED_CODE || couponId === env.STRIPE_TESTER_COUPON);
    const how = coupon?.duration === "forever" ? "every month" : coupon?.duration === "repeating" ? `for ${coupon.duration_in_months} months` : "once";
    flags.push(`Stripe discounts the monthly price too (${promo ?? couponId}, ${how}): check the coupon on the Payment Link`);
  }
  const planDiscount = found.length > 0;
  // Something paid at checkout means the link charges more than the trial plan (a setup fee, say): never add a second one.
  if (paid) {
    flags.push("money was taken at checkout: no setup fee added, check what the Payment Link charges");
    return { ...base, promo, referrer, setupCents: 0, setupState: "manual", planDiscount };
  }
  if (planDiscount && !half) {
    flags.push("a discount we do not recognise: no setup fee added, add the right one by hand before day 15");
    return { ...base, promo, referrer, setupCents: 0, setupState: "manual", planDiscount };
  }
  return { ...base, promo: half ? promo : null, referrer: half ? referrer : null, setupCents: half ? TESTER_SETUP_CENTS : SETUP_CENTS, setupState: "pending", planDiscount };
}
