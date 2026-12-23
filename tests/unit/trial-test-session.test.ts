// The TEST walk of a closed sign-up (team/testHarness.ts, trial/app.ts): only a harness session, only a test-mode
// Stripe key, only a TEST name and address. Everyone else keeps the waitlist. Stripe is a fake; key-shaped strings are built.
import { beforeEach, describe, expect, it } from "vitest";
import { handleTrial } from "../../site/src/trial/app";
import type { Deps, TrialEnv } from "../../site/src/trial/stripe";
import { handleTeam } from "../../site/src/team/app";
import { cookieName } from "../../site/src/team/cookie";
import { createSession } from "../../site/src/team/db";
import { outbox } from "../../site/src/team/mail";
import { signSession } from "../../shared/emailCode";
import { teamSign } from "../../shared/teamSign";
import { testAddress } from "../../shared/testIdentity";
import { startLink } from "../../scripts/start-test-link.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1";

const NOW = Date.UTC(2026, 11, 23, 18, 0, 0);
const END_KEY = "2027-01-06";
const fakeKey = (kind: string, mode: string) => [kind, mode, "FAKEFAKEFAKE0001"].join("_");
const SECRET = "team-session-secret-for-tests-0123456789";
const HARNESS = "test-harness-key-for-tests-0123456789abcdef";
const HER = "dev@example.test";
const TEST_EMAIL = "dev+test-302@example.test";
const OWNER = "owner-one@example.test";
const BASE = "https://my302studio.com";

let site: ReturnType<typeof sqliteD1>;
let stripeCalls: string[] = [];
let ipN = 0;

const deps: Deps = {
  now: () => NOW,
  fetch: async (url) => {
    const p = new URL(url).pathname;
    stripeCalls.push(p);
    const ok = (b: unknown) => new Response(JSON.stringify(b));
    if (p === "/v1/prices/price_monthlyTest1") return ok({ unit_amount: 5000, currency: "usd", recurring: { interval: "month", interval_count: 1 } });
    if (p === "/v1/prices/price_setupTest1") return ok({ unit_amount: 50000, currency: "usd", recurring: null });
    if (p === "/v1/coupons/TESTERHALF") return ok({ id: "TESTERHALF", valid: true, percent_off: 50 });
    if (p === "/v1/checkout/sessions") return ok({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    return new Response("{}", { status: 404 });
  },
};

// The switch is OFF in every test here: that is the whole point.
const env = (over: Partial<TrialEnv> = {}): TrialEnv => ({
  DB: site.DB,
  STRIPE_SECRET_KEY: fakeKey("sk", "test"),
  STRIPE_WEBHOOK_SECRET: ["whsec", "FAKEFAKEFAKE0002"].join("_"),
  STRIPE_PRICE_MONTHLY: "price_monthlyTest1",
  STRIPE_PRICE_SETUP: "price_setupTest1",
  STRIPE_TESTER_COUPON: "TESTERHALF",
  TRIAL_SIGNUP_ENABLED: "0",
  TEAM_SEED: OWNER,
  TEAM_SESSION_SECRET: SECRET,
  TEST_HARNESS_KEY: HARNESS,
  DEVELOPER_EMAIL: HER,
  FAKE_SERVICES: "1",
  ...over,
});

beforeEach(() => {
  site = sqliteD1("../../../site/migrations");
  stripeCalls = [];
  outbox.length = 0;
});

const team = (request: Request, e = env()) => handleTeam(request, e, { plan: "# Plan", costs: "# Costs" });
const signed = async (path: string, e = env(), key = HARNESS) => team(new Request(`${BASE}${path}`, { method: "POST", headers: await teamSign(key, "POST", path) }), e);
const link = async () => ((await (await signed("/team/test/start-link")).json()) as { link: string }).link;
const cookieFrom = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0]!;
const testCookie = async () => cookieFrom(await team(new Request(await link())));
const get = (cookie = "", e = env()) => handleTrial(new Request(`${BASE}/start`, { headers: cookie ? { cookie } : {} }), e, deps);
const goBody = (o: Record<string, string> = {}) => ({ business: "TEST Salon Walk", email: TEST_EMAIL, code: "", agree: "yes", ends: END_KEY, ...o });
const post = (cookie: string, body: Record<string, string> | string = goBody(), e = env()) =>
  handleTrial(
    new Request(`${BASE}/start/go`, {
      method: "POST",
      headers: { origin: BASE, "cf-connecting-ip": `203.0.113.${(ipN++ % 200) + 1}`, "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}) },
      body: typeof body === "string" ? body : new URLSearchParams(body).toString(),
    }),
    e,
    deps,
  );
const page = async (r: Response) => {
  const text = await r.text();
  return text.includes('action="/start/go"') ? "sign-up" : text.includes('action="/start/waitlist"') ? "waitlist" : "other";
};
const checkouts = () => stripeCalls.filter((p) => p === "/v1/checkout/sessions").length;

describe("the public still sees the waitlist", () => {
  it("no session: waitlist on the page and on the checkout post, and Stripe is never called", async () => {
    expect(await page(await get())).toBe("waitlist");
    expect(await page(await post(""))).toBe("waitlist");
    expect(stripeCalls).toEqual([]);
  });
  it("a real team member's own session is not a TEST session", async () => {
    await team(new Request(`${BASE}/team`)); // seeds the team with its one owner
    const real = `${cookieName(false)}=${await signSession(SECRET, await createSession(site.DB, OWNER, HER))}`;
    expect(await page(await get(real))).toBe("waitlist");
    expect(await page(await post(real))).toBe("waitlist");
    expect(checkouts()).toBe(0);
  });
  it("a TEST session stops counting when the harness key or the developer inbox is taken away", async () => {
    const c = await testCookie();
    expect(await page(await get(c, env({ TEST_HARNESS_KEY: undefined })))).toBe("waitlist");
    expect(await page(await get(c, env({ DEVELOPER_EMAIL: undefined })))).toBe("waitlist");
    expect(await page(await get(c, env({ TEAM_SESSION_SECRET: "another-session-secret-0123456789abcdef" })))).toBe("waitlist");
  });
});

describe("a TEST session walks the closed sign-up, test mode only", () => {
  it("test key: the open page (kept out of search), then on to Stripe Checkout", async () => {
    const c = await testCookie();
    const open = await get(c);
    expect(open.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(await page(open)).toBe("sign-up");
    const r = await post(c);
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
    expect(checkouts()).toBe(1);
  });
  it("a restricted test key counts too", async () => {
    const c = await testCookie();
    expect(await page(await get(c, env({ STRIPE_SECRET_KEY: fakeKey("rk", "test") })))).toBe("sign-up");
  });
  it.each([fakeKey("sk", "live"), fakeKey("rk", "live"), ["sk", "live", "x_test_"].join("_"), "", undefined])("key %s: waitlist, and Stripe is never called", async (STRIPE_SECRET_KEY) => {
    const c = await testCookie();
    const e = env({ STRIPE_SECRET_KEY });
    expect(await page(await get(c, e))).toBe("waitlist");
    expect(await page(await post(c, goBody(), e))).toBe("waitlist");
    expect(stripeCalls).toEqual([]);
  });
  it.each([
    ["a business name without TEST", goBody({ business: "Marisol Hair" })],
    ["TEST in the middle of the name", goBody({ business: "Marisol TEST Hair" })],
    ["someone else's address", goBody({ email: "marisol@example.test" })],
    ["the plain developer inbox", goBody({ email: HER })],
    ["a lookalike domain", goBody({ email: "dev+test-302@example.test.evil.test" })],
    ["a real name sent first, a TEST one after", `business=Marisol+Hair&${new URLSearchParams(goBody()).toString()}`],
    ["a form too big to read", goBody({ code: "x".repeat(5000) })],
  ])("refused with no checkout: %s", async (_why, body) => {
    const r = await post(await testCookie(), body);
    expect(r.status).toBe(403);
    expect(checkouts()).toBe(0);
  });
});

describe("the one-time link", () => {
  it("needs the harness signature to be made", async () => {
    expect((await team(new Request(`${BASE}/team/test/start-link`, { method: "POST" }))).status).toBe(404);
    expect((await signed("/team/test/start-link", env(), "a-wrong-harness-key-0123456789abcdef")).status).toBe(404);
  });
  it("says it opens nothing when the site's key is live", async () => {
    const r = await signed("/team/test/start-link", env({ STRIPE_SECRET_KEY: fakeKey("sk", "live") }));
    expect(((await r.json()) as { opens: boolean }).opens).toBe(false);
  });
  it("works once: sets the cookie for the TEST member and lands on /start", async () => {
    const url = await link();
    const first = await team(new Request(url));
    expect(first.status).toBe(303);
    expect(first.headers.get("location")).toBe("/start");
    expect(first.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Strict; Secure$/);
    const again = await team(new Request(url));
    expect(again.status).toBe(404);
    expect(again.headers.get("set-cookie")).toBeNull();
  });
  it("refuses a made-up or expired link", async () => {
    expect((await team(new Request(`${BASE}/team/test/enter?t=${"a".repeat(64)}`))).status).toBe(404);
    expect((await team(new Request(`${BASE}/team/test/enter`))).status).toBe(404);
    const url = await link();
    site.raw.prepare("UPDATE team_test_sessions SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    expect((await team(new Request(url))).status).toBe(404);
  });
  it("the link's token is not itself a signed-in session", async () => {
    const token = new URL(await link()).searchParams.get("t")!;
    expect(await page(await get(`${cookieName(false)}=${await signSession(SECRET, token)}`))).toBe("waitlist");
  });
});

describe("the command that prints the link", () => {
  const fetch = (e: TrialEnv) => async (url: string, init: RequestInit) => team(new Request(url, init), e);
  it("prints a working link and the address to type, never a key", async () => {
    const r = await startLink({ key: HARNESS, fetch: fetch(env()) as typeof globalThis.fetch });
    expect(r.code).toBe(0);
    expect(r.lines.join("\n")).toContain(testAddress(HER, "member").replace("+test-member@", "+test-302@"));
    expect(r.lines.join("\n")).not.toContain(HARNESS);
    expect((await team(new Request(r.lines[0]!))).status).toBe(303);
  });
  it("fails, and prints no link, with no key, a refused key, or a site that would show the waitlist", async () => {
    expect((await startLink({ key: undefined })).code).toBe(2);
    expect((await startLink({ key: "a-wrong-harness-key-0123456789abcdef", fetch: fetch(env()) as typeof globalThis.fetch })).code).toBe(2);
    const live = await startLink({ key: HARNESS, fetch: fetch(env({ STRIPE_SECRET_KEY: fakeKey("sk", "live") })) as typeof globalThis.fetch });
    expect(live.code).toBe(1);
    expect(live.lines.join("\n")).not.toContain("/team/test/enter");
  });
});
