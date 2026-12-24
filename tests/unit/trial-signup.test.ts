// The self-serve 14-day trial (site/src/trial): money, abuse, outage and promise cases. Stripe is a fake that records every
// call and can fail; nothing reaches a network. Key-shaped strings are built, never typed, so no secret scanner trips.
import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { handleTrial, listSignups, referralCounts, runReminders, manageToken } from "../../site/src/trial/app";
import { addSetupFee, checkPromo, sessionParams, signForTest, signupsOpen, trialEndMs, verifySignature, type Deps, type TrialEnv } from "../../site/src/trial/stripe";
import { firstCharge, startPage } from "../../site/src/trial/pages";
import { handleTeam } from "../../site/src/team/app";
import { outbox } from "../../site/src/team/mail";
import { STUDIOS } from "../../site/src/team/studios";
import { sqliteD1 } from "./helpers/sqlite-d1";

const NOW = Date.UTC(2026, 11, 23, 18, 0, 0); // 23 Dec 2026, noon Central: the trial ends 6 Jan
const KEY = ["sk", "test", "FAKEFAKEFAKE0001"].join("_");
const WHSEC = ["whsec", "FAKEFAKEFAKE0002"].join("_");
const SECRET = "team-session-secret-for-tests-0123456789";
const OWNER = "owner-one@example.test";
const MEMBER = "member-one@example.test";
const OPEN: Partial<TrialEnv> = { STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_PRICE_MONTHLY: "price_monthlyTest1", STRIPE_PRICE_SETUP: "price_setupTest1", STRIPE_TESTER_COUPON: "TESTERHALF", TRIAL_SIGNUP_ENABLED: "1", TEAM_SESSION_SECRET: SECRET, FAKE_SERVICES: "1", ...({ PROVISION_DISPATCH_TOKEN: "test-start-key" } as Partial<TrialEnv>) };

interface Call { method: string; path: string; params: URLSearchParams; idem: string | null }
interface Fake {
  down?: boolean;
  promo?: Record<string, unknown> | null;
  couponPercent?: number;
  subStatus?: string;
  subTrialEnd?: number;
  itemInvoice?: string | null;
  itemAmount?: number;
  failItems?: boolean;
  monthlyAmount?: number;
}
function stripe(f: Fake = {}) {
  const calls: Call[] = [];
  const items = new Map<string, string>();
  const deps: Deps = {
    now: () => NOW,
    fetch: async (url, init) => {
      const u = new URL(url);
      const method = init?.method ?? "GET";
      const params = method === "GET" ? u.searchParams : new URLSearchParams(String(init?.body ?? ""));
      const idem = (init?.headers as Record<string, string>)?.["Idempotency-Key"] ?? null;
      calls.push({ method, path: u.pathname, params, idem });
      const ok = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
      if (f.down) throw new Error("network down");
      // The studio setup job is started on GitHub as soon as someone signs up.
      if (u.hostname === "api.github.com") return new Response(null, { status: 204 });
      const p = u.pathname;
      if (p === "/v1/promotion_codes") return ok({ data: f.promo === null ? [] : [f.promo ?? { code: "NOVA50", active: true, promotion: { coupon: "TESTERHALF" }, metadata: { tester_email: "nova@example.test" } }] });
      if (p.startsWith("/v1/coupons/")) return ok({ id: "TESTERHALF", valid: true, percent_off: f.couponPercent ?? 50 });
      if (p === "/v1/prices/price_monthlyTest1") return ok({ unit_amount: f.monthlyAmount ?? 5000, currency: "usd", recurring: { interval: "month", interval_count: 1 } });
      if (p === "/v1/prices/price_setupTest1") return ok({ unit_amount: 50000, currency: "usd", recurring: null });
      if (p === "/v1/checkout/sessions") return ok({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
      if (p.startsWith("/v1/subscriptions/")) return ok({ id: p.split("/").pop(), status: f.subStatus ?? "trialing", trial_end: f.subTrialEnd ?? Math.floor(NOW / 1000) + 14 * 86400 });
      if (p === "/v1/invoiceitems" && method === "POST") {
        if (f.failItems) return ok({ error: { code: "api_error" } }, 500);
        const id = items.get(idem ?? "") ?? `ii_${items.size + 1}`;
        items.set(idem ?? id, id);
        return ok({ id, invoice: f.itemInvoice ?? null, amount: f.itemAmount ?? 50000 });
      }
      if (p.startsWith("/v1/invoiceitems/") && method === "DELETE") return ok({ id: p.split("/").pop(), deleted: true });
      if (p === "/v1/billing_portal/sessions") return ok({ url: "https://billing.stripe.com/p/session/test_1" });
      return ok({ error: { code: "nope" } }, 404);
    },
  };
  return { deps, calls, count: (m: string, p: string) => calls.filter((c) => c.method === m && c.path.startsWith(p)).length };
}

let site: ReturnType<typeof sqliteD1>;
beforeEach(() => {
  site = sqliteD1("../../../site/migrations");
  outbox.length = 0;
  STUDIOS.splice(0, STUDIOS.length);
});
const env = (over: Partial<TrialEnv> = {}): TrialEnv => ({ DB: site.DB, ...OPEN, ...over });
let ipN = 0;
const post = (p: string, body: Record<string, string>, e: TrialEnv, deps: Deps, ip = `203.0.113.${(ipN++ % 200) + 1}`, origin = "https://my302studio.com") =>
  handleTrial(new Request(`https://my302studio.com${p}`, { method: "POST", headers: { origin, "cf-connecting-ip": ip, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() }), e, deps);
const get = (p: string, e: TrialEnv, deps: Deps) => handleTrial(new Request(`https://my302studio.com${p}`, { headers: { "cf-connecting-ip": "203.0.113.9" } }), e, deps);
const END_KEY = "2027-01-06";
const goBody = (o: Record<string, string> = {}) => ({ business: "Marisol Hair", email: "marisol@example.test", code: "", agree: "yes", ends: END_KEY, ...o });

async function hook(raw: string, e: TrialEnv, deps: Deps, header?: string | null) {
  const sig = header === undefined ? await signForTest(raw, WHSEC, Math.floor(NOW / 1000)) : header;
  return handleTrial(new Request("https://my302studio.com/api/stripe/webhook", { method: "POST", headers: sig ? { "stripe-signature": sig } : {}, body: raw }), e, deps);
}
const checkoutEvent = (id = "evt_1", o: Record<string, unknown> = {}) =>
  JSON.stringify({ id, type: "checkout.session.completed", data: { object: { id: "cs_test_1", mode: "subscription", customer: "cus_1", subscription: "sub_1", customer_email: "marisol@example.test", metadata: { business: "Marisol Hair" }, ...o } } });
const rows = (sql: string) => site.raw.prepare(sql).all() as Record<string, any>[];

describe("no path charges on day 1", () => {
  it("the Checkout Session has the trial, the card, one recurring line and no one-time or setup line", () => {
    const p = sessionParams(env() as TrialEnv, NOW, { business: "Marisol Hair", email: "m@example.test", promo: null, origin: "https://my302studio.com" });
    expect(p["subscription_data[trial_end]"]).toBe(String(Math.floor(trialEndMs(NOW) / 1000)));
    expect(p.payment_method_collection).toBe("always");
    expect(p.mode).toBe("subscription");
    expect(p["line_items[0][price]"]).toBe("price_monthlyTest1");
    expect(Object.keys(p).filter((k) => k.startsWith("line_items[1]"))).toEqual([]);
    expect(Object.values(p)).not.toContain("price_setupTest1");
    expect(p["subscription_data[trial_settings][end_behavior][missing_payment_method]"]).toBe("cancel");
    expect(p["custom_text[submit][message]"]).toContain("$550");
  });
  it("the setup fee is a pending invoice item on a trialing subscription, with an idempotency key, at $500", async () => {
    const s = stripe();
    const r = await addSetupFee(env(), s.deps, { customer: "cus_1", subscription: "sub_1", tester: false });
    expect(r.state).toBe("queued");
    const c = s.calls.find((x) => x.path === "/v1/invoiceitems")!;
    expect(c.params.get("subscription")).toBe("sub_1");
    expect(c.params.get("pricing[price]")).toBe("price_setupTest1");
    expect(c.params.get("discounts[0][coupon]")).toBeNull();
    expect(c.idem).toBe("setup-fee:sub_1");
  });
  it("a tester code puts the 50% coupon on the setup item only", async () => {
    const s = stripe();
    await addSetupFee(env(), s.deps, { customer: "cus_1", subscription: "sub_1", tester: true });
    expect(s.calls.find((x) => x.path === "/v1/invoiceitems")!.params.get("discounts[0][coupon]")).toBe("TESTERHALF");
  });
  it("refuses, and creates nothing, when the subscription is not trialing or the trial is over", async () => {
    for (const f of [{ subStatus: "active" }, { subTrialEnd: Math.floor(NOW / 1000) - 5 }] as Fake[]) {
      const s = stripe(f);
      const r = await addSetupFee(env(), s.deps, { customer: "cus_1", subscription: "sub_1", tester: false });
      expect(r.state).toBe("failed");
      expect(s.count("POST", "/v1/invoiceitems")).toBe(0);
    }
  });
  it("takes the item back out when Stripe attached it to an invoice already, or the amount is not $500", async () => {
    for (const f of [{ itemInvoice: "in_now" }, { itemAmount: 5000 }] as Fake[]) {
      const s = stripe(f);
      const r = await addSetupFee(env(), s.deps, { customer: "cus_1", subscription: "sub_1", tester: false });
      expect(r.state).toBe("failed");
      expect(s.count("DELETE", "/v1/invoiceitems/")).toBe(1);
    }
  });
});

describe("the webhook", () => {
  it("refuses a forged, missing, or stale signature and records nothing", async () => {
    const s = stripe();
    const raw = checkoutEvent();
    for (const h of ["t=1,v1=deadbeef", null, await signForTest(raw, "whsec_wrongwrongwrong1", Math.floor(NOW / 1000)), await signForTest(raw, WHSEC, Math.floor(NOW / 1000) - 3600)]) {
      expect((await hook(raw, env(), s.deps, h)).status).toBe(400);
    }
    expect(rows("SELECT * FROM trial_signups")).toEqual([]);
    expect(rows("SELECT * FROM trial_events")).toEqual([]);
    expect(s.calls).toEqual([]);
  });
  it("a body changed after signing is refused", async () => {
    const s = stripe();
    const raw = checkoutEvent();
    const sig = await signForTest(raw, WHSEC, Math.floor(NOW / 1000));
    expect((await hook(raw.replace("Marisol", "Mallory"), env(), s.deps, sig)).status).toBe(400);
  });
  it("with no signing secret, or a placeholder one, nothing is accepted", async () => {
    const s = stripe();
    expect((await hook(checkoutEvent(), env({ STRIPE_WEBHOOK_SECRET: undefined }), s.deps)).status).toBe(503);
    expect((await hook(checkoutEvent(), env({ STRIPE_WEBHOOK_SECRET: "whsec_PLACEHOLDER_secret" }), s.deps)).status).toBe(503);
    expect(rows("SELECT * FROM trial_signups")).toEqual([]);
  });
  it("a signed checkout records the sign-up as pending hand-over, queues the setup fee and sends the confirmation with a cancel link", async () => {
    const s = stripe();
    expect((await hook(checkoutEvent(), env(), s.deps)).status).toBe(200);
    const r = rows("SELECT * FROM trial_signups");
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ business: "Marisol Hair", email: "marisol@example.test", setup_cents: 50000, setup_state: "queued", status: "trialing", handed_over_at: null, promo_code: null });
    expect(outbox).toHaveLength(1);
    expect(outbox[0].text).toContain("nothing has been charged");
    expect(outbox[0].text).toMatch(/https:\/\/my302studio\.com\/start\/manage\?t=1\./);
    expect(outbox[0].text).toContain("$550");
  });
  it("a replayed event records nothing twice: one sign-up, one setup item, one email", async () => {
    const s = stripe();
    expect((await hook(checkoutEvent(), env(), s.deps)).status).toBe(200);
    const again = await hook(checkoutEvent(), env(), s.deps);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ duplicate: true });
    // A different event id for the same Checkout (Stripe resend with a new id) is also harmless.
    expect((await hook(checkoutEvent("evt_other"), env(), s.deps)).status).toBe(200);
    expect(rows("SELECT * FROM trial_signups")).toHaveLength(1);
    expect(s.count("POST", "/v1/invoiceitems")).toBe(1);
    expect(outbox).toHaveLength(1);
  });
  it("when Stripe fails while queueing the setup fee the webhook answers 500 (Stripe retries) and the retry finishes the job", async () => {
    const bad = stripe({ failItems: true });
    expect((await hook(checkoutEvent(), env(), bad.deps)).status).toBe(500);
    expect(rows("SELECT done FROM trial_events")).toEqual([{ done: 0 }]);
    expect(rows("SELECT setup_state FROM trial_signups")).toEqual([{ setup_state: "pending" }]);
    const good = stripe();
    expect((await hook(checkoutEvent(), env(), good.deps)).status).toBe(200);
    expect(rows("SELECT setup_state, setup_item FROM trial_signups")).toEqual([{ setup_state: "queued", setup_item: "ii_1" }]);
    expect(rows("SELECT * FROM trial_signups")).toHaveLength(1);
  });
  it("a setup fee that cannot be queued safely is recorded as failed, so the team adds it by hand", async () => {
    const s = stripe({ itemInvoice: "in_now" });
    expect((await hook(checkoutEvent(), env(), s.deps)).status).toBe(200);
    expect(rows("SELECT setup_state, setup_item FROM trial_signups")).toEqual([{ setup_state: "failed", setup_item: "attached_to_invoice" }]);
    expect(s.count("DELETE", "/v1/invoiceitems/")).toBe(1);
  });
  it("a tester sign-up stores the promo code, the $250 setup and the tester's email", async () => {
    const s = stripe();
    await hook(checkoutEvent("evt_t", { metadata: { business: "Marisol Hair", tester: "1", promo_code: "nova50", referrer: "Nova@Example.test" } }), env(), s.deps);
    expect(rows("SELECT promo_code, referrer_email, setup_cents FROM trial_signups")).toEqual([{ promo_code: "NOVA50", referrer_email: "nova@example.test", setup_cents: 25000 }]);
    expect(outbox[0].text).toContain("$300");
  });
  it("a checkout this page did not create (no business metadata) is ignored", async () => {
    const s = stripe();
    expect((await hook(checkoutEvent("evt_x", { metadata: {} }), env(), s.deps)).status).toBe(200);
    expect(rows("SELECT * FROM trial_signups")).toEqual([]);
    expect(s.calls).toEqual([]);
  });
  it("paid invoices are counted once each, and a cancelled subscription is marked", async () => {
    const s = stripe();
    await hook(checkoutEvent(), env(), s.deps);
    const inv = (id: string, evt: string, paid = 55000) => JSON.stringify({ id: evt, type: "invoice.paid", data: { object: { id, subscription: "sub_1", amount_paid: paid } } });
    await hook(inv("in_1", "evt_i1"), env(), s.deps);
    await hook(inv("in_1", "evt_i1b"), env(), s.deps); // same invoice, new event id
    await hook(inv("in_0", "evt_i0", 0), env(), s.deps); // a $0 invoice is not a paid month
    expect(rows("SELECT * FROM trial_invoices")).toHaveLength(1);
    expect(rows("SELECT status FROM trial_signups")).toEqual([{ status: "active" }]);
    await hook(JSON.stringify({ id: "evt_d", type: "customer.subscription.deleted", data: { object: { id: "sub_1" } } }), env(), s.deps);
    expect(rows("SELECT status FROM trial_signups")).toEqual([{ status: "canceled" }]);
  });
  it("reads the subscription id from the newer invoice shape too", async () => {
    const s = stripe();
    await hook(checkoutEvent(), env(), s.deps);
    await hook(JSON.stringify({ id: "evt_n", type: "invoice.paid", data: { object: { id: "in_n", amount_paid: 5000, parent: { subscription_details: { subscription: "sub_1" } } } } }), env(), s.deps);
    expect(rows("SELECT * FROM trial_invoices")).toHaveLength(1);
  });
  it("answers 405 to a GET and 413 to a huge body", async () => {
    const s = stripe();
    expect((await get("/api/stripe/webhook", env(), s.deps)).status).toBe(405);
    const big = "x".repeat(300_000);
    expect((await hook(big, env(), s.deps)).status).toBe(413);
  });
  it("verifySignature accepts a second v1 and ignores v0", async () => {
    const raw = "{}";
    const good = (await signForTest(raw, WHSEC, 1000)).split(",")[1];
    expect(await verifySignature(raw, `t=1000,v0=zz,v1=bad,${good}`, WHSEC, 1000)).toBe(true);
    expect(await verifySignature(raw, `t=1000,v0=${good.slice(3)}`, WHSEC, 1000)).toBe(false);
  });
});

describe("closed means a waitlist, and nothing can charge", () => {
  it("the shipped config has the switch at 0, Stripe-shaped ids (from scripts/stripe-setup.mjs) and no secret", () => {
    const w = readFileSync(path.resolve(__dirname, "../../site/wrangler.jsonc"), "utf8");
    expect(w).toMatch(/"TRIAL_SIGNUP_ENABLED":\s*"0"/);
    expect(w).toMatch(/"STRIPE_PRICE_MONTHLY":\s*"price_[A-Za-z0-9]+"/);
    expect(w).toMatch(/"STRIPE_PRICE_SETUP":\s*"price_[A-Za-z0-9]+"/);
    expect(w).toMatch(/"STRIPE_TESTER_COUPON":\s*"302_TESTER_HALF"/);
    expect(w).toMatch(/"STRIPE_PORTAL_CONFIG":\s*"bpc_[A-Za-z0-9]+"/);
    expect(w).toMatch(/"STRIPE_WEBHOOK_ID":\s*"we_[A-Za-z0-9]+"/);
    expect(w).not.toMatch(/(sk|rk|whsec)_(test|live)?_?[A-Za-z0-9]{8,}/);
  });
  it("the shipped placeholders open nothing even with the switch on", () => {
    expect(signupsOpen({ TRIAL_SIGNUP_ENABLED: "1", STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_PRICE_MONTHLY: "price_PLACEHOLDER_monthly", STRIPE_PRICE_SETUP: "price_PLACEHOLDER_setup", STRIPE_TESTER_COUPON: "PLACEHOLDER_tester_coupon" })).toBe(false);
  });
  it.each([
    ["the switch is off", { TRIAL_SIGNUP_ENABLED: "0" }],
    ["the switch is unset", { TRIAL_SIGNUP_ENABLED: undefined }],
    ["the key is unset", { STRIPE_SECRET_KEY: undefined }],
    ["the key is a placeholder", { STRIPE_SECRET_KEY: "sk_test_PLACEHOLDER_key" }],
    ["a price id is a placeholder", { STRIPE_PRICE_SETUP: "price_PLACEHOLDER_setup" }],
    ["the cancel-link secret is unset", { TEAM_SESSION_SECRET: undefined }],
  ] as [string, Partial<TrialEnv>][])("when %s: the page is the waitlist, the form cannot start a checkout, Stripe is never called", async (_n, over) => {
    const s = stripe();
    const page = await (await get("/start", env(over), s.deps)).text();
    expect(page).toContain("Join the waitlist");
    expect(page).not.toContain("/start/go");
    expect(page).toContain("noindex");
    const r = await post("/start/go", goBody(), env(over), s.deps);
    expect(r.status).toBe(200);
    expect(r.headers.get("location")).toBeNull();
    expect(await r.text()).toContain("Join the waitlist");
    expect(s.calls).toEqual([]);
  });
  it("Stripe down at the button: a calm page, never a 500, nothing recorded", async () => {
    const s = stripe({ down: true });
    const r = await post("/start/go", goBody(), env(), s.deps);
    expect(r.status).toBe(503);
    const t = await r.text();
    expect(t).toContain("nothing was charged");
    expect(rows("SELECT * FROM trial_signups")).toEqual([]);
  });
  it("Stripe prices that are not $50 and $500 refuse to open a checkout", async () => {
    const s = stripe({ monthlyAmount: 4900 });
    const r = await post("/start/go", goBody(), env(), s.deps);
    expect(r.headers.get("location")).toBeNull();
    expect(s.count("POST", "/v1/checkout/sessions")).toBe(0);
  });
  it("the waitlist stores an email once, refuses a bad one, a foreign origin, and a flood", async () => {
    const s = stripe();
    expect((await post("/start/waitlist", { email: "Wait@Example.test" }, env({ TRIAL_SIGNUP_ENABLED: "0" }), s.deps, "198.51.100.1")).status).toBe(200);
    await post("/start/waitlist", { email: "wait@example.test" }, env(), s.deps, "198.51.100.1");
    expect(rows("SELECT email FROM waitlist")).toEqual([{ email: "wait@example.test" }]);
    expect((await post("/start/waitlist", { email: "nope" }, env(), s.deps, "198.51.100.2")).status).toBe(400);
    expect((await post("/start/waitlist", { email: "x@example.test" }, env(), s.deps, "198.51.100.3", "https://evil.example")).status).toBe(403);
    let last = 200;
    for (let i = 0; i < 8; i++) last = (await post("/start/waitlist", { email: `f${i}@example.test` }, env(), s.deps, "198.51.100.4")).status;
    expect(last).toBe(429);
  });
  it("a waitlist whose store is down says so, never 'saved'", async () => {
    const broken = { prepare: () => { throw new Error("d1 down"); } } as unknown as D1Database;
    const r = await post("/start/waitlist", { email: "a@example.test" }, env({ DB: broken }), stripe().deps);
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain("You are on the list");
  });
});

describe("the sign-up button", () => {
  it("sends the person to Stripe Checkout with the trial and no setup line, after server-side checks", async () => {
    const s = stripe();
    const r = await post("/start/go", goBody(), env(), s.deps);
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
    const c = s.calls.find((x) => x.path === "/v1/checkout/sessions")!;
    expect(c.params.get("subscription_data[trial_end]")).toBe(String(Math.floor(trialEndMs(NOW) / 1000)));
    expect([...c.params.values()]).not.toContain("price_setupTest1");
    expect(c.params.get("customer_email")).toBe("marisol@example.test");
  });
  it("an unticked agreement, a missing name or a bad email sends nobody to Stripe", async () => {
    for (const o of [{ agree: "" }, { business: "  " }, { email: "nope" }] as Record<string, string>[]) {
      const s = stripe();
      const r = await post("/start/go", goBody(o), env(), s.deps);
      expect(r.status).toBe(400);
      expect(s.calls).toEqual([]);
    }
  });
  it("if the page is from another day, it shows the new date and does not go to Stripe", async () => {
    const s = stripe();
    const r = await post("/start/go", goBody({ ends: "2027-01-05" }), env(), s.deps);
    expect(r.status).toBe(400);
    expect(await r.text()).toContain("The date has moved on");
    expect(s.count("POST", "/v1/checkout/sessions")).toBe(0);
  });
  it("a tester code is checked at Stripe: a real one is accepted, a wrong coupon, an expired, a used-up, a half-off-only-30% and an unknown one are not", async () => {
    const okS = stripe();
    expect((await post("/start/go", goBody({ code: "nova50" }), env(), okS.deps)).status).toBe(303);
    const sess = okS.calls.find((x) => x.path === "/v1/checkout/sessions")!;
    expect(sess.params.get("metadata[promo_code]")).toBe("NOVA50");
    expect(sess.params.get("metadata[referrer]")).toBe("nova@example.test");
    expect(sess.params.get("custom_text[submit][message]")).toContain("$300");
    const bads: Fake[] = [
      { promo: { code: "NOVA50", active: true, promotion: { coupon: "SOMEOTHER" } } },
      { promo: { code: "NOVA50", active: true, promotion: { coupon: "TESTERHALF" }, expires_at: Math.floor(NOW / 1000) - 1 } },
      { promo: { code: "NOVA50", active: true, promotion: { coupon: "TESTERHALF" }, max_redemptions: 5, times_redeemed: 5 } },
      { promo: null },
      { couponPercent: 30 },
    ];
    for (const f of bads) {
      const s = stripe(f);
      const r = await post("/start/go", goBody({ code: "NOVA50" }), env(), s.deps);
      expect(r.status).toBe(400);
      expect(await r.text()).toContain("not valid");
      expect(s.count("POST", "/v1/checkout/sessions")).toBe(0);
    }
  });
  it("a client that forges tester fields gets no tester price: only a code Stripe confirms counts", async () => {
    const s = stripe();
    await post("/start/go", goBody({ tester: "1", promo_code: "FREE", setup: "0", referrer: "me@example.test" }), env(), s.deps);
    const sess = s.calls.find((x) => x.path === "/v1/checkout/sessions")!;
    expect(sess.params.get("metadata[tester]")).toBeNull();
    expect(sess.params.get("custom_text[submit][message]")).toContain("$550");
  });
  it("the old-API promotion code shape (coupon on the code) is honoured too", async () => {
    const r = await checkPromo(env(), stripe({ promo: { code: "NOVA50", active: true, coupon: { id: "TESTERHALF" } } }).deps, "NOVA50");
    expect(r.ok).toBe(true);
  });
  it("a code with odd characters never reaches Stripe", async () => {
    const s = stripe();
    expect((await checkPromo(env(), s.deps, "a b&c=d")).ok).toBe(false);
    expect(s.calls).toEqual([]);
  });
  it("the 11th try from one connection in 15 minutes is refused before Stripe is touched", async () => {
    const s = stripe();
    let r!: Response;
    for (let i = 0; i < 11; i++) r = await post("/start/go", goBody({ agree: "" }), env(), s.deps, "192.0.2.77");
    expect(r.status).toBe(429);
  });
  it("a foreign origin is refused", async () => {
    const s = stripe();
    expect((await post("/start/go", goBody(), env(), s.deps, undefined, "https://evil.example")).status).toBe(403);
    expect(s.calls).toEqual([]);
  });
});

describe("the page says what is true", () => {
  it("the open page prints the date Stripe will use, the $550 first charge, the $300 tester charge, how to cancel, and the unticked box", () => {
    const html = startPage({ now: NOW });
    expect(html).toContain("Free until 6 Jan. On 6 Jan we charge $550 ($500 one-time setup + $50 first month), then $50 every month until you cancel.");
    expect(html).toContain("$300");
    expect(html).toContain("Cancel online any time before 6 Jan and you pay nothing");
    expect(html).toContain("Free for 14 days. Then $50 a month. Cancel in two taps.");
    expect(html).toContain("Start my free 14 days");
    expect(html).toContain("Nothing is charged today");
    expect(html).toMatch(/<input id="a" type="checkout"|<input id="a" type="checkbox" name="agree" value="yes" required>/);
    expect(html).not.toMatch(/checked/);
    expect(firstCharge(false)).toBe(55000);
    expect(firstCharge(true)).toBe(30000);
  });
  it("the date on the page is the date sent to Stripe", async () => {
    const s = stripe();
    const html = startPage({ now: NOW });
    expect(html).toContain(`name="ends" value="${END_KEY}"`);
    await post("/start/go", goBody({ ends: END_KEY }), env(), s.deps);
    const end = Number(s.calls.find((x) => x.path === "/v1/checkout/sessions")!.params.get("subscription_data[trial_end]")) * 1000;
    expect(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date(end))).toBe(END_KEY);
  });
  it("escapes what a visitor typed back into the page", () => {
    const html = startPage({ now: NOW, business: '"><script>x</script>', code: '"><img src=x>' });
    expect(html).not.toContain("<script>x");
    expect(html).not.toContain("<img src=x>");
    expect(html).toContain("&lt;img src=x&gt;");
  });
  it("the open page can only post to our own server (Checkout is reached by redirect)", async () => {
    const r = await get("/start", env(), stripe().deps);
    expect(r.headers.get("content-security-policy")).toContain("form-action 'self' https://checkout.stripe.com");
    expect(await r.text()).toContain('action="/start/go"');
  });
});

describe("the cancel link", () => {
  it("a valid link opens Stripe's portal for that customer; a tampered or unknown one does not", async () => {
    const s = stripe();
    await hook(checkoutEvent(), env(), s.deps);
    const tok = (await manageToken(env(), 1))!;
    const r = await get(`/start/manage?t=${encodeURIComponent(tok)}`, env(), s.deps);
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("https://billing.stripe.com/p/session/test_1");
    expect(s.calls.find((c) => c.path === "/v1/billing_portal/sessions")!.params.get("customer")).toBe("cus_1");
    for (const bad of [tok.replace(/.$/, "0"), "1.abc", `2.${tok.split(".")[1]}`, "x", ""]) {
      const b = await get(`/start/manage?t=${bad}`, env(), s.deps);
      expect(b.status).toBe(400);
    }
  });
  it("if Stripe is down the person is told to write to us, not shown a 500", async () => {
    const s = stripe();
    await hook(checkoutEvent(), env(), s.deps);
    const tok = (await manageToken(env(), 1))!;
    const r = await get(`/start/manage?t=${encodeURIComponent(tok)}`, env(), stripe({ down: true }).deps);
    expect(r.status).toBe(503);
    expect(await r.text()).toContain("info@my302studio.com");
  });
});

describe("referrals and reminders", () => {
  const add = (id: number, o: { email: string; ref?: string | null; status?: string; paid?: number; code?: string | null }) => {
    site.raw.prepare("INSERT INTO trial_signups (id, created_at, business, email, promo_code, referrer_email, checkout_session, customer, subscription, status, setup_cents) VALUES (?, '2026-12-01T00:00:00Z', 'B', ?, ?, ?, ?, 'c', ?, ?, 25000)").run(id, o.email, o.code === undefined ? "NOVA50" : o.code, o.ref === undefined ? "nova@example.test" : o.ref, `cs_${id}`, `sub_${id}`, o.status ?? "active");
    for (let i = 0; i < (o.paid ?? 0); i++) site.raw.prepare("INSERT INTO trial_invoices (invoice_id, signup_id, paid_at) VALUES (?, ?, 'x')").run(`in_${id}_${i}`, id);
  };
  it("counts a sign-up for its code only after 2 paid months and while active, never the tester's own email", async () => {
    add(1, { email: "a@example.test", paid: 2 }); // counts
    add(2, { email: "b@example.test", paid: 1 }); // one month: no
    add(3, { email: "c@example.test", paid: 3, status: "canceled" }); // cancelled: no
    add(4, { email: "NOVA@example.test", paid: 5 }); // the tester herself: no
    add(5, { email: "d@example.test", paid: 2, code: "OTHER", ref: null }); // another code
    const r = await referralCounts(site.DB);
    expect(r.find((x) => x.code === "NOVA50")).toMatchObject({ signups: 4, qualified: 1, referrer: "nova@example.test" });
    expect(r.find((x) => x.code === "OTHER")).toMatchObject({ signups: 1, qualified: 1 });
  });
  const trialing = (id: number, daysAgo: number, trialEndIn = 14 - daysAgo) => {
    const created = new Date(NOW - daysAgo * 86_400_000).toISOString();
    site.raw.prepare("INSERT INTO trial_signups (id, created_at, business, email, checkout_session, customer, subscription, status, trial_end, setup_cents) VALUES (?, ?, 'Salon', ?, ?, 'c', ?, 'trialing', ?, 50000)").run(id, created, `t${id}@example.test`, `cs_${id}`, `sub_${id}`, new Date(NOW + trialEndIn * 86_400_000).toISOString());
  };
  it("sends day 7 and day 12 once each, with the right date and a cancel link; not before, not after the trial", async () => {
    trialing(1, 6);
    trialing(2, 7);
    trialing(3, 12);
    trialing(4, 14, 0); // trial over today
    const d = stripe().deps;
    expect(await runReminders(env(), d)).toEqual({ sent: 2, failed: 0 });
    expect(await runReminders(env(), d)).toEqual({ sent: 0, failed: 0 }); // same day again
    const to = outbox.map((m) => m.to).sort();
    expect(to).toEqual(["t2@example.test", "t3@example.test"]);
    const d7 = outbox.find((m) => m.to === "t2@example.test")!;
    expect(d7.subject).toContain("7 days left");
    expect(d7.text).toMatch(/start\/manage\?t=2\./);
    expect(d7.text).toContain("$550");
    expect(outbox.find((m) => m.to === "t3@example.test")!.subject).toContain("ends in 2 days");
  });
  it("a day-7 reminder that was missed is skipped once it is day 12: one email, the day-12 one", async () => {
    trialing(1, 12);
    await runReminders(env(), stripe().deps);
    expect(outbox).toHaveLength(1);
    expect(outbox[0].subject).toContain("2 days");
  });
  it("cancelled or paying sign-ups get no reminder", async () => {
    trialing(1, 7);
    site.raw.exec("UPDATE trial_signups SET status = 'canceled'");
    await runReminders(env(), stripe().deps);
    expect(outbox).toEqual([]);
  });
  it("a send that fails gives the claim back so the next daily run retries it", async () => {
    trialing(1, 7);
    const e = env({ FAKE_SERVICES: "0", EMAIL: { send: async () => { throw new Error("down"); } } });
    expect(await runReminders(e, stripe().deps)).toEqual({ sent: 0, failed: 1 });
    expect(rows("SELECT * FROM trial_reminders")).toEqual([]);
    expect(await runReminders(env(), stripe().deps)).toEqual({ sent: 1, failed: 0 });
  });
});

describe("the team page", () => {
  const docs = { plan: "", costs: "" };
  const call = (method: string, p: string, body: Record<string, string> | null, cookie = "") => {
    const headers: Record<string, string> = { origin: "https://localhost", "cf-connecting-ip": "203.0.113.5" };
    if (cookie) headers.cookie = cookie;
    const init: RequestInit = body ? { method, headers: { ...headers, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() } : { method, headers };
    return handleTeam(new Request(`https://localhost${p}`, init), { DB: site.DB, TEAM_SEED: `${OWNER}`, TEAM_SESSION_SECRET: SECRET, FAKE_SERVICES: "1" }, docs, async () => { throw new Error("down"); });
  };
  const login = async (email: string) => {
    await call("POST", "/team/request", { email });
    const code = /\b(\d{6})\b/.exec(outbox.at(-1)!.text)![1];
    const r = await call("POST", "/team/verify", { email, code });
    return (r.headers.get("set-cookie") ?? "").split(";")[0];
  };
  it("an owner sees the pending sign-up with its code and setup state, and can mark it handed over; a member cannot", async () => {
    const s = stripe();
    await hook(checkoutEvent("evt_t", { metadata: { business: "Marisol Hair", tester: "1", promo_code: "NOVA50", referrer: "nova@example.test" } }), env(), s.deps);
    outbox.length = 0;
    const o = await login(OWNER);
    const html = await (await call("GET", "/team/studios", null, o)).text();
    expect(html).toContain("Sign-ups (pending hand-over)");
    expect(html).toContain("Marisol Hair");
    expect(html).toContain("code NOVA50");
    expect(html).toContain("setup fee queued for day 15");
    expect(html).toContain("0 of 10");
    // A member (not an owner) is refused and nothing changes.
    site.raw.exec(`INSERT INTO team_members (email, role, added_at, added_by) VALUES ('${MEMBER}', 'member', 'x', 'y')`);
    const m = await login(MEMBER);
    await call("POST", "/team/signups/done", { id: "1" }, m);
    expect(rows("SELECT handed_over_at FROM trial_signups")).toEqual([{ handed_over_at: null }]);
    await call("POST", "/team/signups/done", { id: "1" }, o);
    expect(rows("SELECT handed_over_at FROM trial_signups")[0].handed_over_at).not.toBeNull();
    expect(await listSignups(site.DB)).toHaveLength(1);
    expect(await (await call("GET", "/team/studios", null, o)).text()).toContain("Handed over");
  });
  it("without a session the sign-up list is never served", async () => {
    await hook(checkoutEvent(), env(), stripe().deps);
    const r = await call("GET", "/team/studios", null);
    expect(await r.text()).not.toContain("Marisol Hair");
  });
});
