// Sign-up to studio with nobody pressing anything: the studio build, one code per founding tester, checkouts from the
// Stripe Payment Link, and the one-command Stripe setup. Stripe and GitHub are fakes that record every call and can
// refuse; nothing reaches a network. Key-shaped strings are built, never typed, so no secret scanner trips.
import { beforeEach, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleTrial, runReminders } from "../../site/src/trial/app";
import { dayLabel, portalUrl, signForTest, type Deps, type TrialEnv } from "../../site/src/trial/stripe";
import { buildStudio, retryStudios } from "../../site/src/trial/studio";
import { testerCode, testerCodes } from "../../site/src/team/testerCode";
import { handleTeam } from "../../site/src/team/app";
import { handleRegistry } from "../../site/src/team/handover";
import { waitlistPage } from "../../site/src/trial/pages";
import { inviteMail } from "../../site/src/team/inviteMail";
import { outbox, type TeamEnv } from "../../site/src/team/mail";
import { STUDIOS } from "../../site/src/team/studios";
// @ts-expect-error plain .mjs, no types
import { signHeaders } from "../../scripts/lib/private-registry.mjs";
// @ts-expect-error plain .mjs, no types
import { setupStripe, varsFile, EVENTS, HOOK_URL, KEY_SCOPES } from "../../scripts/stripe-setup.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1";

const ROOT = path.resolve(__dirname, "../..");
const NOW = Date.now();
const KEY = ["sk", "test", "FAKEFAKEFAKE0001"].join("_");
const WHSEC = ["whsec", "FAKEFAKEFAKE0002"].join("_");
const ADMIN = "team-admin-key-for-tests-0123456789abcdef";
const SECRET = "team-session-secret-for-tests-0123456789";
const OWNER = "owner-one@example.test";
const OPEN = {
  STRIPE_SECRET_KEY: KEY,
  STRIPE_WEBHOOK_SECRET: WHSEC,
  STRIPE_PRICE_MONTHLY: "price_monthlyTest1",
  STRIPE_PRICE_SETUP: "price_setupTest1",
  STRIPE_TESTER_COUPON: "TESTERHALF",
  TRIAL_SIGNUP_ENABLED: "1",
  TEAM_SESSION_SECRET: SECRET,
  TEAM_ADMIN_KEY: ADMIN,
  TEAM_SEED: OWNER,
  FAKE_SERVICES: "1",
  PROVISION_DISPATCH_TOKEN: "test-start-key",
};

interface Promo { id: string; code: string; active: boolean; metadata: Record<string, string>; promotion: { coupon: string } }
interface World {
  noTrial?: boolean;
  github: number;
  down: boolean;
  promos: Promo[];
  coupon: { percent_off: number; duration: string; duration_in_months?: number };
  monthly: number;
  discounts: unknown[];
  pending: { id: string; amount: number; metadata?: Record<string, string> }[];
  oldApi: boolean;
}

function fake(over: Partial<World> = {}) {
  const w: World = { github: 204, down: false, promos: [], coupon: { percent_off: 50, duration: "once" }, monthly: 5000, discounts: [], pending: [], oldApi: false, ...over };
  const calls: { method: string; path: string; params: URLSearchParams }[] = [];
  const items = new Map<string, string>();
  const trialEnd = Math.floor(NOW / 1000) + 14 * 86_400;
  const deps: Deps = {
    now: () => NOW,
    fetch: async (url, init) => {
      const u = new URL(url);
      const method = init?.method ?? "GET";
      const params = method === "GET" ? u.searchParams : new URLSearchParams(u.hostname === "api.github.com" ? "" : String(init?.body ?? ""));
      const p = u.pathname;
      calls.push({ method, path: u.hostname === "api.github.com" ? "github" : p, params });
      const ok = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
      if (u.hostname === "api.github.com") return new Response(null, { status: w.github });
      if (w.down) throw new Error("network down");
      if (p === "/v1/promotion_codes" && method === "GET") return ok({ data: w.promos.filter((x) => x.code === params.get("code")) });
      if (p === "/v1/promotion_codes" && method === "POST") {
        if (w.oldApi && params.has("promotion[coupon]")) return ok({ error: { code: "parameter_unknown" } }, 400);
        const made: Promo = { id: `promo_${w.promos.length + 1}`, code: params.get("code")!, active: true, metadata: { tester_email: params.get("metadata[tester_email]")!, slug: params.get("metadata[slug]")! }, promotion: { coupon: params.get("promotion[coupon]") ?? params.get("coupon")! } };
        w.promos.push(made);
        return ok(made);
      }
      if (p.startsWith("/v1/promotion_codes/")) return ok(w.promos.find((x) => x.id === p.split("/").pop()) ?? { error: { code: "resource_missing" } });
      if (p.startsWith("/v1/coupons/")) return ok({ id: p.split("/").pop(), valid: true, ...w.coupon });
      if (p.startsWith("/v1/subscriptions/")) {
        return ok({ id: p.split("/").pop(), status: w.noTrial ? "active" : "trialing", trial_end: w.noTrial ? null : trialEnd, items: { data: [{ quantity: 1, price: { unit_amount: w.monthly, currency: "usd", recurring: { interval: "month", interval_count: 1 } } }] }, discounts: w.discounts, latest_invoice: { discounts: [] } });
      }
      if (p === "/v1/invoiceitems" && method === "GET") return ok({ data: w.pending });
      if (p === "/v1/invoiceitems" && method === "POST") {
        const idem = (init?.headers as Record<string, string>)["Idempotency-Key"];
        const id = items.get(idem) ?? `ii_${items.size + 1}`;
        items.set(idem, id);
        return ok({ id, invoice: null, amount: Number(params.get("amount") ?? 50000) });
      }
      if (p === "/v1/billing_portal/sessions") return ok({ url: "https://billing.stripe.com/p/session/test_1" });
      return ok({ error: { code: "nope" } }, 404);
    },
  };
  const made = (method: string, p: string) => calls.filter((c) => c.method === method && c.path === p);
  return { w, deps, calls, made, dispatches: () => calls.filter((c) => c.path === "github").length };
}

let site: ReturnType<typeof sqliteD1>;
beforeEach(() => {
  site = sqliteD1("../../../site/migrations");
  outbox.length = 0;
  STUDIOS.splice(0, STUDIOS.length);
});
const env = (over: Record<string, string> = {}) => ({ DB: site.DB, ...OPEN, ...over }) as unknown as TrialEnv & TeamEnv;
const rows = (sql: string) => site.raw.prepare(sql).all() as Record<string, any>[];
const signups = () => rows("SELECT * FROM trial_signups ORDER BY id");
const studios = () => rows("SELECT * FROM team_handovers ORDER BY slug");
const alerts = () => outbox.filter((m) => m.subject.startsWith("ACTION REQUIRED"));

async function hook(object: Record<string, unknown>, e: TrialEnv, deps: Deps, id = "evt_1") {
  const raw = JSON.stringify({ id, type: "checkout.session.completed", data: { object } });
  const sig = await signForTest(raw, WHSEC, Math.floor(NOW / 1000));
  return handleTrial(new Request("https://my302studio.com/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": sig }, body: raw }), e, deps);
}
const fromStart = (o: Record<string, unknown> = {}) => ({ id: "cs_1", mode: "subscription", customer: "cus_1", subscription: "sub_1", customer_email: "marisol@example.test", metadata: { business: "Marisol Hair" }, ...o });
const fromLink = (o: Record<string, unknown> = {}) => ({ id: "cs_link_1", mode: "subscription", payment_link: "plink_1", customer: "cus_2", subscription: "sub_2", customer_details: { email: "dana@example.test" }, custom_fields: [{ key: "businessname", type: "text", label: { custom: "Business name" }, text: { value: "Dana Nails" } }], amount_total: 0, discounts: [], ...o });

/** A founding tester's studio, as the team hands it over. */
function tester(name = "Nova", slug = "studio9", email = "nova@example.test") {
  site.raw.prepare("INSERT INTO team_handovers (slug, name, name_key, owner_email, request_id, tester_free_until, status, step, created_by) VALUES (?, ?, ?, ?, ?, '2027-01-31', 'live', 'ready', 'x')").run(slug, name, slug, email, `req-${slug}-000000000000`);
}

/** The setup job's two signed calls: the studio is live, then send its invite. */
async function goLive(slug: string, deps: Deps) {
  const send = async (p: string, body: unknown) => {
    const text = JSON.stringify(body);
    const h = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const pq = `${p}?h=${h}`;
    const mailer = { send: async (m: any) => void outbox.push(m) };
    return handleRegistry(new Request(`https://my302studio.com${pq}`, { method: "POST", headers: { ...signHeaders(ADMIN, "POST", pq, Date.now()), "content-type": "application/json" }, body: text }), { ...env(), EMAIL: mailer } as never, deps.fetch as never);
  };
  expect((await send(`/api/team/registry/${slug}/status`, { state: "live", d1_id: "11111111-2222-3333-4444-555555555555" })).status).toBe(200);
  expect((await send(`/api/team/registry/${slug}/invite`, { link: `https://${slug}.my302studio.com/#invite=${"a".repeat(32)}` })).status).toBe(200);
}

describe("auto studio", () => {
  it("a sign-up gets its studio and setup job with nobody pressing anything, and a repeat of the event makes no second one", async () => {
    const s = fake();
    expect((await hook(fromStart(), env(), s.deps)).status).toBe(200);
    expect(studios()).toHaveLength(1);
    expect(studios()[0]).toMatchObject({ name: "Marisol Hair", owner_email: "marisol@example.test", created_by: "self-serve sign-up", tester_free_until: null });
    expect(signups()[0]).toMatchObject({ studio_slug: studios()[0].slug, setup_state: "queued", studio_note: null, handed_over_at: null });
    expect(s.dispatches()).toBe(1);
    // The same checkout under a new event id gets past the duplicate check and runs the whole handler again.
    expect((await hook(fromStart(), env(), s.deps, "evt_2")).status).toBe(200);
    expect(studios()).toHaveLength(1);
    expect(s.dispatches()).toBe(1);
    expect(s.made("POST", "/v1/invoiceitems")).toHaveLength(1);
    expect(outbox.filter((m) => m.to === "marisol@example.test")).toHaveLength(1);
    expect(alerts()).toEqual([]);
  });
  it("two copies of one event at the same moment start one setup job", async () => {
    const s = fake();
    await Promise.all([hook(fromStart(), env(), s.deps), hook(fromStart(), env(), s.deps, "evt_2")]);
    expect(studios()).toHaveLength(1);
    expect(s.dispatches()).toBe(1);
  });
  it("a setup job that cannot start is noted, emailed to the team once, and retried until it starts", async () => {
    const s = fake({ github: 500 });
    expect((await hook(fromStart(), env(), s.deps)).status).toBe(200);
    expect(studios()[0].status).toBe("failed");
    expect(signups()[0].studio_note).toMatch(/^studio not started/);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({ to: "info@my302studio.com" });
    expect(await retryStudios(env(), s.deps)).toEqual({ tried: 1, failed: 0 });
    expect(await retryStudios(env(), s.deps)).toEqual({ tried: 1, failed: 0 });
    expect(alerts()).toHaveLength(1);
    s.w.github = 204;
    const before = s.dispatches();
    await retryStudios(env(), s.deps);
    expect(s.dispatches()).toBe(before + 1);
    expect(studios()[0].status).toBe("creating");
    expect(signups()[0].studio_note).toBeNull();
    // Running and fresh: left alone.
    expect(await retryStudios(env(), s.deps)).toEqual({ tried: 0, failed: 0 });
    expect(s.dispatches()).toBe(before + 1);
  });
  it("an alert that does not send is tried again", async () => {
    const s = fake({ github: 500 });
    await hook(fromStart(), env({ FAKE_SERVICES: "0" }), s.deps);
    expect(signups()[0].alerted_at).toBeNull();
    await retryStudios(env(), s.deps);
    expect(alerts()).toHaveLength(1);
    expect(signups()[0].alerted_at).not.toBeNull();
  });
  it("is marked handed over by itself when its invite goes", async () => {
    const s = fake();
    await hook(fromStart(), env(), s.deps);
    await goLive(studios()[0].slug, s.deps);
    expect(signups()[0].handed_over_at).not.toBeNull();
    // And the daily run catches one that was missed.
    site.raw.exec("UPDATE trial_signups SET handed_over_at = NULL");
    await retryStudios(env(), s.deps);
    expect(signups()[0].handed_over_at).not.toBeNull();
  });
  it("never makes a second studio for an email that already has one", async () => {
    const s = fake();
    await hook(fromStart(), env(), s.deps);
    await hook(fromStart({ id: "cs_9", customer: "cus_9", subscription: "sub_9", metadata: { business: "Marisol Two" } }), env(), s.deps, "evt_9");
    expect(studios()).toHaveLength(1);
    expect(signups()[1].studio_slug).toBe(studios()[0].slug);
    expect(signups()[1].flag).toContain("no second studio made");
  });
  it("builds nothing for a canceled sign-up", async () => {
    const s = fake();
    site.raw.prepare("INSERT INTO trial_signups (created_at, business, email, checkout_session, customer, subscription, setup_cents, source, setup_state, status) VALUES ('2026-12-22T00:00:00Z', 'Gone', 'gone@example.test', 'cs_x', 'cus_x', 'sub_x', 50000, 'start', 'queued', 'canceled')").run();
    await buildStudio(env(), s.deps, signups()[0].id);
    expect(studios()).toEqual([]);
    expect(s.calls).toEqual([]);
  });
});

describe("one code per founding tester", () => {
  it("makes NOVA50 once, on the tester coupon, with the tester's email on it", async () => {
    tester();
    const s = fake();
    expect(await testerCode(env(), s.deps, "studio9")).toEqual({ ok: true, code: "NOVA50" });
    expect(await testerCode(env(), s.deps, "studio9")).toEqual({ ok: true, code: "NOVA50" });
    expect(s.made("POST", "/v1/promotion_codes")).toHaveLength(1);
    expect(s.w.promos[0]).toMatchObject({ code: "NOVA50", metadata: { tester_email: "nova@example.test", slug: "studio9" }, promotion: { coupon: "TESTERHALF" } });
    expect(studios()[0]).toMatchObject({ tester_code: "NOVA50", tester_promo_id: "promo_1" });
  });
  it("takes back the code it made when the answer was lost, and never takes somebody else's", async () => {
    tester();
    const lost: Promo = { id: "promo_lost", code: "NOVA50", active: true, metadata: { tester_email: "nova@example.test", slug: "studio9" }, promotion: { coupon: "TESTERHALF" } };
    const s = fake({ promos: [lost] });
    expect(await testerCode(env(), s.deps, "studio9")).toEqual({ ok: true, code: "NOVA50" });
    expect(s.made("POST", "/v1/promotion_codes")).toHaveLength(0);
    tester("Nova!", "studio8", "other@example.test");
    expect(await testerCode(env(), s.deps, "studio8")).toEqual({ ok: true, code: "NOVA502" });
  });
  it("never hands a tester a code somebody else made in Stripe", async () => {
    tester();
    const byHand: Promo = { id: "promo_hand", code: "NOVA50", active: true, metadata: {}, promotion: { coupon: "SOMETHINGELSE" } };
    const s = fake({ promos: [byHand] });
    expect(await testerCode(env(), s.deps, "studio9")).toEqual({ ok: true, code: "NOVA502" });
    expect(s.made("POST", "/v1/promotion_codes")).toHaveLength(1);
  });
  it("works on an account with the older API version", async () => {
    tester();
    const s = fake({ oldApi: true });
    expect(await testerCode(env(), s.deps, "studio9")).toEqual({ ok: true, code: "NOVA50" });
    expect(s.w.promos[0].promotion.coupon).toBe("TESTERHALF");
  });
  it("makes nothing before Stripe is connected, for a non-tester, or while Stripe is down; the daily run makes it later", async () => {
    tester();
    const s = fake({ down: true });
    expect(await testerCode(env({ STRIPE_SECRET_KEY: "" }), s.deps, "studio9")).toEqual({ ok: false, why: "not_connected" });
    expect(s.calls).toEqual([]);
    expect(await testerCode(env(), s.deps, "studio1")).toEqual({ ok: false, why: "not_a_tester" });
    expect(await testerCodes(env(), s.deps)).toEqual({ made: 0, failed: 1 });
    expect(studios()[0].tester_code).toBeNull();
    s.w.down = false;
    expect(await testerCodes(env(), s.deps)).toEqual({ made: 1, failed: 0 });
    expect(studios()[0].tester_code).toBe("NOVA50");
  });
  it("the invite email carries the code, and says when sign-up is not open yet", async () => {
    const link = "https://studio9.my302studio.com/#invite=" + "a".repeat(32);
    const open = inviteMail("n@example.test", "Nova", link, { code: "NOVA50", open: true });
    for (const part of [open.text, open.html!]) {
      expect(part).toContain("NOVA50");
      expect(part).toContain("14 days free and half off setup");
      expect(part).not.toContain("not open yet");
    }
    expect(inviteMail("n@example.test", "Nova", link, { code: "NOVA50", open: false }).text).toContain("Sign-up there is not open yet.");
    expect(inviteMail("n@example.test", "Nova", link).text).not.toContain("half off setup");
    tester();
    site.raw.exec("UPDATE team_handovers SET status = 'creating', step = 'queued'");
    const s = fake();
    await goLive("studio9", s.deps);
    expect(outbox.at(-1)!.text).toContain("NOVA50");
  });
  it("the Studios page shows each tester's code and count, or says when the code will be made", async () => {
    tester();
    const s = fake();
    const call = (method: string, p: string, e: TeamEnv, o: { form?: Record<string, string>; cookie?: string } = {}) => {
      const headers: Record<string, string> = { origin: "https://localhost", "cf-connecting-ip": "203.0.113.5" };
      if (o.cookie) headers.cookie = o.cookie;
      if (o.form) headers["content-type"] = "application/x-www-form-urlencoded";
      return handleTeam(new Request(`https://localhost${p}`, { method, headers, body: o.form ? new URLSearchParams(o.form).toString() : undefined }), e, { plan: "", costs: "" } as never, s.deps.fetch as never);
    };
    await call("POST", "/team/request", env(), { form: { email: OWNER } });
    const otp = /\b(\d{6})\b/.exec(outbox.at(-1)!.text)![1];
    const cookie = (await call("POST", "/team/verify", env(), { form: { email: OWNER, code: otp } })).headers.get("set-cookie")!.split(";")[0];
    const off = await (await call("GET", "/team/studios", env({ STRIPE_SECRET_KEY: "" }), { cookie })).text();
    expect(off).toContain("Their code is made when Stripe is connected.");
    expect(off).not.toContain("/team/testers/code");
    expect(await (await call("GET", "/team/studios", env(), { cookie })).text()).toContain('action="/team/testers/code"');
    expect(s.made("POST", "/v1/promotion_codes")).toHaveLength(0);
    // Signed out: nothing is made.
    await call("POST", "/team/testers/code", env(), { form: { slug: "studio9" } });
    expect(s.made("POST", "/v1/promotion_codes")).toHaveLength(0);
    const r = await call("POST", "/team/testers/code", env(), { form: { slug: "studio9" }, cookie });
    expect(r.headers.get("location")).toBe("/team/studios?m=code_made");
    const page = await (await call("GET", "/team/studios", env(), { cookie })).text();
    expect(page).toContain("NOVA50");
    expect(page).toContain("0 of 10");
  });
});

describe("a checkout on the Payment Link", () => {
  const fee = (s: ReturnType<typeof fake>) => s.made("POST", "/v1/invoiceitems")[0]?.params;
  const shared = (): Promo => ({ id: "promo_shared", code: "STUDIO50", active: true, metadata: {}, promotion: { coupon: "HALFSETUP" } });

  it("is a sign-up: a row, the $500 fee and a studio; the event again changes nothing", async () => {
    const s = fake();
    expect((await hook(fromLink(), env(), s.deps)).status).toBe(200);
    await hook(fromLink(), env(), s.deps, "evt_2");
    expect(signups()).toHaveLength(1);
    expect(signups()[0]).toMatchObject({ business: "Dana Nails", email: "dana@example.test", source: "payment_link", setup_cents: 50000, setup_state: "queued", promo_code: null });
    expect(s.made("POST", "/v1/invoiceitems")).toHaveLength(1);
    expect(fee(s)!.get("pricing[price]")).toBe("price_setupTest1");
    expect(studios()).toHaveLength(1);
    expect(s.dispatches()).toBe(1);
    expect(outbox.find((m) => m.to === "dana@example.test")!.text).toContain("$550");
  });
  it("with STUDIO50 gets the $250 fee and is flagged, because that code discounts the monthly price too", async () => {
    const s = fake({ promos: [shared()], discounts: [{ promotion_code: "promo_shared" }] });
    await hook(fromLink(), env(), s.deps);
    expect(signups()[0]).toMatchObject({ promo_code: "STUDIO50", setup_cents: 25000, setup_state: "queued", plan_discount: 1 });
    expect(fee(s)!.get("amount")).toBe("25000");
    expect(fee(s)!.get("discountable")).toBe("false");
    expect(fee(s)!.has("discounts[0][coupon]")).toBe(false);
    expect(signups()[0].flag).toContain("discounts the monthly price too");
    expect(outbox.find((m) => m.to === "dana@example.test")!.text).not.toContain("$300");
  });
  it("with a tester's own code counts for that tester", async () => {
    tester();
    const s = fake();
    await testerCode(env(), s.deps, "studio9");
    s.w.discounts = [{ promotion_code: "promo_1" }];
    await hook(fromLink(), env(), s.deps);
    expect(signups()[0]).toMatchObject({ promo_code: "NOVA50", referrer_email: "nova@example.test", setup_cents: 25000 });
  });
  it.each([
    ["a coupon nobody set up", { coupon: { percent_off: 20, duration: "forever" }, discounts: [{ promotion_code: "promo_shared" }] }, {}],
    ["two discounts", { discounts: [{ promotion_code: "promo_shared" }, { coupon: "OTHER" }] }, {}],
    ["money already taken at checkout", {}, { amount_total: 55000 }],
  ])("with %s queues no fee, flags it and emails the team", async (_n, world, session) => {
    const s = fake({ promos: [shared()], ...(world as Partial<World>) });
    await hook(fromLink(session), env(), s.deps);
    expect(signups()[0]).toMatchObject({ setup_state: "manual", setup_cents: 0 });
    expect(s.made("POST", "/v1/invoiceitems")).toHaveLength(0);
    expect(signups()[0].flag).toBeTruthy();
    expect(alerts()).toHaveLength(1);
    expect(studios()).toHaveLength(1);
  });
  const toDana = () => outbox.filter((m) => m.to === "dana@example.test");
  const day = (n: number) => dayLabel(NOW + n * 86_400_000);
  const later = (deps: Deps, days: number): Deps => ({ ...deps, now: () => NOW + days * 86_400_000 });

  it("money is never called free: a checkout that took money says so in the welcome and both reminders", async () => {
    const s = fake();
    await hook(fromLink({ amount_total: 55000 }), env(), s.deps);
    await runReminders(env(), later(s.deps, 7.5));
    await runReminders(env(), later(s.deps, 12.5));
    const mails = toDana();
    expect(mails).toHaveLength(3);
    for (const m of mails) {
      const said = `${m.subject}\n${m.text}`;
      expect(said).not.toMatch(/nothing has been charged|free|you pay nothing/i);
      expect(said).toContain("Your card was charged at checkout");
      expect(said).toContain(day(14));
    }
  });
  it("saves the subscription's own trial end and says that date, with nothing charged", async () => {
    const s = fake();
    await hook(fromLink(), env(), s.deps);
    expect(signups()[0].trial_end).toBeTruthy();
    expect(toDana()[0].text).toContain("nothing has been charged");
    expect(toDana()[0].text).toContain(`before ${day(14)}`);
  });
  it("with no trial on the subscription says no date, no free days, and sends no countdown", async () => {
    const s = fake({ noTrial: true });
    await hook(fromLink(), env(), s.deps);
    site.raw.prepare("UPDATE trial_signups SET status = 'trialing'").run();
    await runReminders(env(), later(s.deps, 7.5));
    expect(toDana()).toHaveLength(1);
    expect(`${toDana()[0].subject}\n${toDana()[0].text}`).not.toMatch(/14 days|nothing has been charged|\d (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/);
  });
  it("an email that already had a studio gets the team asked to check for a double charge, fee queued or not", async () => {
    tester("Dana Braids", "studio9", "dana@example.test");
    const s = fake();
    await hook(fromLink(), env(), s.deps);
    expect(signups()[0]).toMatchObject({ setup_state: "queued" });
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].text).toContain("charged twice");
  });
  it("for some other price is recorded and flagged: no fee, no studio", async () => {
    const s = fake({ monthly: 9900 });
    await hook(fromLink(), env(), s.deps);
    expect(signups()[0]).toMatchObject({ setup_state: "not_ours" });
    expect(s.made("POST", "/v1/invoiceitems")).toHaveLength(0);
    expect(studios()).toEqual([]);
    expect(alerts()).toHaveLength(1);
  });
  it("never adds a fee on top of one a person already added", async () => {
    const s = fake({ pending: [{ id: "ii_hand", amount: 50000 }] });
    await hook(fromLink(), env(), s.deps);
    expect(s.made("POST", "/v1/invoiceitems")).toHaveLength(0);
    expect(signups()[0]).toMatchObject({ setup_state: "manual" });
    expect(signups()[0].flag).toContain("already waiting");
  });
  it("adopts our own fee left by an attempt that broke part-way", async () => {
    const s = fake({ pending: [{ id: "ii_ours", amount: 50000, metadata: { kind: "setup_fee" } }] });
    await hook(fromLink(), env(), s.deps);
    expect(s.made("POST", "/v1/invoiceitems")).toHaveLength(0);
    expect(signups()[0]).toMatchObject({ setup_state: "queued", setup_item: "ii_ours" });
  });
  it("while Stripe cannot be read records nothing and asks Stripe to send it again", async () => {
    const s = fake({ down: true });
    expect((await hook(fromLink(), env(), s.deps)).status).toBe(500);
    expect(signups()).toEqual([]);
    expect(studios()).toEqual([]);
    s.w.down = false;
    expect((await hook(fromLink(), env(), s.deps)).status).toBe(200);
    expect(signups()).toHaveLength(1);
  });
  it("is the only unmarked checkout taken: no link and no business is ignored", async () => {
    const s = fake();
    await hook(fromLink({ payment_link: null }), env(), s.deps);
    await hook(fromLink({ mode: "payment" }), env(), s.deps, "evt_2");
    expect(signups()).toEqual([]);
    expect(s.calls).toEqual([]);
  });
});

it("the customer portal uses the settings the setup script made, once they are real", async () => {
  const s = fake();
  await portalUrl(env({ STRIPE_PORTAL_CONFIG: "bpc_123" }), s.deps, "cus_1", "https://my302studio.com/start");
  await portalUrl(env({ STRIPE_PORTAL_CONFIG: "PLACEHOLDER_portal_config" }), s.deps, "cus_1", "https://my302studio.com/start");
  expect(s.made("POST", "/v1/billing_portal/sessions").map((c) => c.params.get("configuration"))).toEqual(["bpc_123", null]);
});

it("the waitlist page states the whole price: the setup fee, the tester price and the month", () => {
  const page = waitlistPage();
  expect(page).toContain("14 days free with a card on file");
  expect(page).toContain("one-time $500 setup fee ($250 with a tester code), charged with your first month, and $50 a month");
});

// ---------- the setup script ----------
function account(o: { refuse?: string; secretFails?: boolean } = {}) {
  const data: Record<string, any[]> = { prices: [], coupons: [], webhook_endpoints: [], "billing_portal/configurations": [] };
  const secrets = new Map<string, string>();
  const written = new Map<string, string>();
  const logs: string[] = [];
  const posts: string[] = [];
  let n = 0;
  const fetcher = async (url: string, init: { method?: string; body?: URLSearchParams | string }) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    const p = u.pathname.replace("/v1/", "");
    const body = new URLSearchParams(String(init.body ?? ""));
    const answer = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
    if (o.refuse && p.startsWith(o.refuse)) return answer({ error: { message: `The provided key ${KEY} does not have the required permissions` } }, 403);
    if (method !== "GET") posts.push(`${method} ${p}`);
    const coll = Object.keys(data).find((k) => p === k || p.startsWith(`${k}/`));
    if (!coll) return answer({ data: [] });
    const id = p.slice(coll.length + 1);
    if (method === "DELETE") {
      data[coll] = data[coll].filter((x) => x.id !== id);
      return answer({ id, deleted: true });
    }
    if (method === "GET") {
      if (id) return data[coll].find((x) => x.id === id) ? answer(data[coll].find((x) => x.id === id)) : answer({ error: { code: "resource_missing" } }, 404);
      const look = u.searchParams.get("lookup_keys[0]");
      return answer({ data: data[coll].filter((x) => !look || x.lookup_key === look) });
    }
    if (id) return answer(data[coll].find((x) => x.id === id));
    const meta = body.get("metadata[app]") ? { app: body.get("metadata[app]") } : {};
    n++;
    const made =
      coll === "prices"
        ? { id: `price_${n}`, lookup_key: body.get("lookup_key"), unit_amount: Number(body.get("unit_amount")), currency: body.get("currency"), recurring: body.get("recurring[interval]") ? { interval: body.get("recurring[interval]"), interval_count: 1 } : null }
        : coll === "coupons"
          ? { id: body.get("id"), percent_off: Number(body.get("percent_off")), duration: body.get("duration"), valid: true }
          : coll === "webhook_endpoints"
            ? { id: `we_${n}`, url: body.get("url"), metadata: meta, secret: `${WHSEC}${n}`, events: [...body].filter(([k]) => k.startsWith("enabled_events")).map(([, v]) => v) }
            : { id: `bpc_${n}`, metadata: meta, cancel: body.get("features[subscription_cancel][mode]") };
    data[coll].push(made);
    return answer(made);
  };
  const worker = {
    secretNames: async () => [...secrets.keys()],
    putSecret: async (name: string, value: string) => {
      if (o.secretFails) throw new Error("wrangler secret put failed");
      secrets.set(name, value);
    },
  };
  const vars = { read: (name: string) => written.get(name) ?? "", write: (name: string, value: string) => void written.set(name, value) };
  const run = (key = KEY) => setupStripe({ key, fetcher, worker, vars, log: (m: string) => logs.push(m) });
  return { data, secrets, written, logs, posts, run };
}

describe("the Stripe setup script", () => {
  const counts = (a: ReturnType<typeof account>) => Object.fromEntries(Object.entries(a.data).map(([k, v]) => [k, v.length]));

  it("makes each thing once, puts both secrets on the Worker, and a second run makes nothing new", async () => {
    const a = account();
    await a.run();
    const first = { counts: counts(a), written: [...a.written], hook: a.secrets.get("STRIPE_WEBHOOK_SECRET") };
    expect(first.counts).toEqual({ prices: 2, coupons: 1, webhook_endpoints: 1, "billing_portal/configurations": 1 });
    expect(a.data.prices.map((p) => [p.unit_amount, p.recurring?.interval ?? null])).toEqual([[5000, "month"], [50000, null]]);
    expect(a.data.coupons[0]).toMatchObject({ percent_off: 50, duration: "once" });
    expect(a.data.webhook_endpoints[0]).toMatchObject({ url: HOOK_URL, events: EVENTS });
    expect(a.data["billing_portal/configurations"][0].cancel).toBe("immediately");
    expect(a.secrets.get("STRIPE_SECRET_KEY")).toBe(KEY);
    expect(first.hook).toContain(WHSEC);
    expect([...a.written.keys()].sort()).toEqual(["STRIPE_PORTAL_CONFIG", "STRIPE_PRICE_MONTHLY", "STRIPE_PRICE_SETUP", "STRIPE_TESTER_COUPON", "STRIPE_WEBHOOK_ID"]);
    await a.run();
    expect({ counts: counts(a), written: [...a.written], hook: a.secrets.get("STRIPE_WEBHOOK_SECRET") }).toEqual(first);
    // Neither the key nor the signing secret is printed or written into the config file.
    const shown = JSON.stringify([a.logs, [...a.written]]);
    expect(shown).not.toContain(KEY);
    expect(shown).not.toContain(WHSEC);
  });
  it("remakes the webhook when the Worker has lost its secret, and removes the old one", async () => {
    const a = account();
    await a.run();
    const old = a.data.webhook_endpoints[0].id;
    a.secrets.delete("STRIPE_WEBHOOK_SECRET");
    await a.run();
    expect(a.data.webhook_endpoints).toHaveLength(1);
    expect(a.data.webhook_endpoints[0].id).not.toBe(old);
    expect(a.secrets.has("STRIPE_WEBHOOK_SECRET")).toBe(true);
  });
  it("leaves no webhook behind whose secret never reached the Worker", async () => {
    const a = account({ secretFails: true });
    await expect(a.run()).rejects.toThrow("wrangler");
    expect(a.data.webhook_endpoints).toEqual([]);
  });
  it("a key missing a permission changes nothing and is never printed", async () => {
    const a = account({ refuse: "billing_portal" });
    const e = await a.run().catch((x: Error) => x);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).not.toContain(KEY);
    expect(a.posts).toEqual([]);
    expect(a.secrets.size).toBe(0);
  });
  it("refuses something that is not a secret key, and says live when it is live", async () => {
    const a = account();
    await expect(a.run(["pk", "live", "FAKEFAKEFAKE0001"].join("_"))).rejects.toThrow("not a Stripe secret");
    expect(a.posts).toEqual([]);
    expect(await a.run(["rk", "live", "FAKEFAKEFAKE0003"].join("_"))).toEqual({ mode: "live" });
    expect(a.logs[0]).toContain("LIVE");
  });
  it("writes into the real config file, which has a line for every id it makes", async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "vars-")), "wrangler.jsonc");
    copyFileSync(path.join(ROOT, "site/wrangler.jsonc"), file);
    const vars = varsFile(file);
    const a = account();
    await a.run();
    for (const [name, value] of a.written) vars.write(name, value);
    for (const [name, value] of a.written) expect(vars.read(name)).toBe(value);
    expect(readFileSync(file, "utf8")).toContain('"TRIAL_SIGNUP_ENABLED": "1"');
    expect(() => vars.write("STRIPE_PRICE_MONTHLY", 'x", "TRIAL_SIGNUP_ENABLED": "1')).toThrow();
  });
  it("the doc lists every permission the key needs", () => {
    const doc = readFileSync(path.join(ROOT, "docs/302/STRIPE-SETUP.md"), "utf8");
    for (const [resource] of KEY_SCOPES as string[][]) expect(doc).toContain(resource);
  });
});
