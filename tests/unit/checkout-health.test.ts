// GET /api/checkout/health: the post-deploy proof that a live Checkout can open (site/src/trial/health.ts).
// Every call goes through the site Worker's own default export, so the route itself is what is tested.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import siteWorker from "../../site/src/index";
import { HEALTH_PATH } from "../../site/src/trial/health";
import { sessionParams, type TrialEnv } from "../../site/src/trial/stripe";

vi.mock("../../docs/302/PLAN.md", () => ({ default: "" }));
vi.mock("../../docs/302/COSTS-AND-SIGNUPS.md", () => ({ default: "" }));

const NOW = Date.UTC(2026, 11, 23, 18, 0, 0);
const KEY = ["rk", "live", "FAKEFAKEFAKE0001"].join("_");
const ADMIN = "FAKE-team-admin-key-0123456789abcdef";
const ENV = {
  TEAM_ADMIN_KEY: ADMIN,
  STRIPE_SECRET_KEY: KEY,
  STRIPE_WEBHOOK_SECRET: ["whsec", "FAKEFAKEFAKE0002"].join("_"),
  STRIPE_PRICE_MONTHLY: "price_monthlyTest1",
  STRIPE_PRICE_SETUP: "price_setupTest1",
  STRIPE_TESTER_COUPON: "302_TESTER_HALF",
  TRIAL_SIGNUP_ENABLED: "0",
  ASSETS: { fetch: async () => new Response("asset", { status: 404 }) },
} as unknown as TrialEnv;
const env = (over: Partial<TrialEnv> = {}) => ({ ...ENV, ...over }) as TrialEnv;

interface Call {
  method: string;
  path: string;
  params: URLSearchParams;
  idem: string | null;
}
type Reply = Response | undefined;
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const missing = () => reply({ error: { code: "resource_missing", message: "No such thing" } }, 404);

/** A Stripe with the two real prices and the coupon. `over` answers a call first (or throws, for a lost connection). */
function stripe(over: (c: Call) => Reply = () => undefined, live = true) {
  const calls: Call[] = [];
  const open = new Map<string, string>(); // session id -> status
  const byIdem = new Map<string, string>();
  const prices: Record<string, object> = {
    price_monthlyTest1: { unit_amount: 5000, currency: "usd", recurring: { interval: "month", interval_count: 1 }, active: true, livemode: live },
    price_setupTest1: { unit_amount: 50000, currency: "usd", recurring: null, active: true, livemode: live },
  };
  const fake = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const c: Call = { method, path: url.pathname, params: method === "GET" ? url.searchParams : new URLSearchParams(String(init?.body ?? "")), idem: headers["Idempotency-Key"] ?? null };
    calls.push(c);
    const first = over(c);
    if (first) return first;
    const [, , resource, a, b, verb] = c.path.split("/");
    if (resource === "prices") return prices[a] ? reply(prices[a]) : missing();
    if (resource === "coupons") return a === "302_TESTER_HALF" ? reply({ id: a, valid: true, percent_off: 50, livemode: live }) : missing();
    if (resource === "promotion_codes") return reply({ data: [] });
    if (resource === "checkout" && a === "sessions") {
      if (b && verb === "expire") {
        open.set(b, "expired");
        return reply({ id: b, status: "expired" });
      }
      if (b) return open.has(b) ? reply({ id: b, status: open.get(b) }) : missing();
      if (!prices[c.params.get("line_items[0][price]") ?? ""]) return missing();
      const coupon = c.params.get("discounts[0][coupon]");
      if (coupon && coupon !== "302_TESTER_HALF") return missing();
      const id = (c.idem && byIdem.get(c.idem)) || `cs_live_${open.size + 1}`;
      if (c.idem) byIdem.set(c.idem, id);
      if (!open.has(id)) open.set(id, "open");
      // A subscription Session asks for the month today unless a trial is on it.
      const amount_total = c.params.get("subscription_data[trial_end]") ? 0 : 5000;
      return reply({ id, url: `https://checkout.stripe.com/c/pay/${id}#secret`, livemode: live, status: "open", amount_total });
    }
    return missing();
  };
  vi.stubGlobal("fetch", fake);
  const posts = (re: RegExp) => calls.filter((c) => c.method === "POST" && re.test(c.path));
  return { calls, open, creates: () => posts(/^\/v1\/checkout\/sessions$/), expires: () => posts(/\/expire$/) };
}

const call = async (e: TrialEnv = env(), auth: string | null = `Bearer ${ADMIN}`, method = "GET") => {
  const r = await siteWorker.fetch(new Request(`https://my302studio.com${HEALTH_PATH}`, { method, headers: auth === null ? {} : { authorization: auth } }), e as never);
  const text = await r.text();
  return { status: r.status, text, cache: r.headers.get("cache-control"), body: JSON.parse(text) };
};

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("who may ask", () => {
  it("no bearer, a wrong one, or no key on the site is 401 and Stripe is never called", async () => {
    const s = stripe();
    for (const [e, auth] of [
      [env(), null],
      [env(), "Bearer wrong"],
      [env(), ADMIN],
      [env({ TEAM_ADMIN_KEY: undefined }), "Bearer undefined"],
      [env({ TEAM_ADMIN_KEY: "" }), "Bearer "],
      [env({ TEAM_ADMIN_KEY: "short" }), "Bearer short"],
    ] as const) {
      const r = await call(e, auth);
      expect(r.status).toBe(401);
      expect(r.body.ok).toBe(false);
    }
    expect(s.calls).toEqual([]);
  });
  it("only GET", async () => {
    const s = stripe();
    expect((await call(env(), `Bearer ${ADMIN}`, "POST")).status).toBe(405);
    expect(s.calls).toEqual([]);
  });
});

describe("a good setup", () => {
  it("says ok with sign-up still closed, opening and expiring both sessions, and returns no address or key", async () => {
    const s = stripe();
    const r = await call();
    expect(r.body).toEqual({
      ok: true,
      livemode: true,
      configured: true,
      prices: { amountsMatch: true, monthlyActive: true, setupActive: true },
      coupon: { valid: true },
      promoCodesReadable: true,
      sessions: { opened: 2, expired: 2 },
      trialSessions: 2,
      problems: [],
    });
    expect(r.status).toBe(200);
    expect(r.cache).toBe("no-store");
    expect([...s.open.values()]).toEqual(["expired", "expired"]);
    for (const secret of ["checkout.stripe.com", "http", "cs_live", KEY, ADMIN]) expect(r.text).not.toContain(secret);
    // Nothing that makes or charges anything: the only writes are sessions and their expiry.
    for (const c of s.calls.filter((x) => x.method !== "GET")) expect(c.path).toMatch(/^\/v1\/checkout\/sessions(\/cs_live_\d\/expire)?$/);
  });
  it("sends what the Start free trial button sends, and the tester's session also carries the coupon", async () => {
    const s = stripe();
    await call();
    const [plain, tester] = s.creates();
    const who = { business: "TEST checkout health (deploy)", email: "checkout-health@example.com", origin: "https://my302studio.com" };
    expect(Object.fromEntries(plain.params)).toEqual(sessionParams(env(), NOW, { ...who, promo: null }));
    expect(Object.fromEntries(tester.params)).toEqual({ ...sessionParams(env(), NOW, { ...who, promo: { code: "HEALTHCHECK" } }), "discounts[0][coupon]": "302_TESTER_HALF" });
    expect(plain.idem).toBeTruthy();
    expect(tester.idem).not.toBe(plain.idem);
  });
  it("leaves /start closed", async () => {
    stripe();
    await call();
    const s = stripe();
    const e = env();
    const r = await siteWorker.fetch(new Request("https://my302studio.com/start/go", { method: "POST", headers: { origin: "https://my302studio.com" }, body: new URLSearchParams({ business: "x", email: "x@example.test" }) }), e as never);
    expect(await r.text()).not.toContain("checkout.stripe.com");
    expect(r.headers.get("location")).toBeNull();
    expect(s.creates()).toEqual([]);
    expect(e.TRIAL_SIGNUP_ENABLED).toBe("0");
  });
});

describe("what it catches", () => {
  it("a wrong monthly price id is ok:false and 503", async () => {
    stripe();
    const r = await call(env({ STRIPE_PRICE_MONTHLY: "price_wrong" }));
    expect(r.status).toBe(503);
    expect(r.body.ok).toBe(false);
    expect(r.body.sessions).toEqual({ opened: 0, expired: 0 });
    expect(r.body.problems).toContain("monthlyActive: stripe 404 resource_missing");
    expect(r.body.problems).toContain("session: stripe 404 resource_missing");
  });
  it("a wrong setup price id is ok:false although both sessions open", async () => {
    stripe();
    const r = await call(env({ STRIPE_PRICE_SETUP: "price_wrong" }));
    expect(r.body.ok).toBe(false);
    expect(r.body.sessions).toEqual({ opened: 2, expired: 2 });
    expect(r.body.problems).toContain("price_amounts");
  });
  it("an archived price is ok:false", async () => {
    stripe((c) => (c.path === "/v1/prices/price_setupTest1" ? reply({ unit_amount: 50000, currency: "usd", recurring: null, active: false, livemode: true }) : undefined));
    const r = await call();
    expect(r.body.ok).toBe(false);
    expect(r.body.problems).toEqual(["setupActive: inactive"]);
  });
  it("a wrong coupon is ok:false, and the session that did open is still expired", async () => {
    const s = stripe();
    const r = await call(env({ STRIPE_TESTER_COUPON: "NOPE" }));
    expect(r.body.ok).toBe(false);
    expect(r.body.coupon.valid).toBe(false);
    expect(r.body.sessions).toEqual({ opened: 1, expired: 1 });
    expect(r.body.problems).toContain("tester_session: stripe 404 resource_missing");
    expect([...s.open.values()]).toEqual(["expired"]);
  });
  it("a coupon that is used up, or is not half off, is ok:false", async () => {
    for (const c of [{ valid: false, percent_off: 50 }, { valid: true, percent_off: 100 }]) {
      stripe((x) => (x.path.startsWith("/v1/coupons/") ? reply({ ...c, livemode: true }) : undefined));
      const r = await call();
      expect(r.body.ok).toBe(false);
      expect(r.body.problems).toEqual(["coupon: not_valid_half_off"]);
    }
  });
  it("a key that may not read tester codes is ok:false", async () => {
    stripe((c) => (c.path === "/v1/promotion_codes" ? reply({ error: { type: "invalid_request_error" } }, 403) : undefined));
    const r = await call();
    expect(r.body.ok).toBe(false);
    expect(r.body.promoCodesReadable).toBe(false);
  });
  it("a key that may not create a session is ok:false", async () => {
    stripe((c) => (c.path === "/v1/checkout/sessions" ? reply({ error: { type: "invalid_request_error" } }, 403) : undefined));
    const r = await call();
    expect(r.status).toBe(503);
    expect(r.body.ok).toBe(false);
    expect(r.body.problems).toContain("session: stripe 403 invalid_request_error");
  });
  it("test-mode Stripe is ok:false: the site would take no real card", async () => {
    stripe(undefined, false);
    const r = await call();
    expect(r.body.ok).toBe(false);
    expect(r.body.livemode).toBe(false);
    expect(r.body.problems).toEqual(["not_livemode"]);
    expect(r.body.sessions.expired).toBe(2);
  });
  it("a missing key or id is ok:false without calling Stripe", async () => {
    const s = stripe();
    for (const over of [{ STRIPE_SECRET_KEY: undefined }, { STRIPE_WEBHOOK_SECRET: "" }, { STRIPE_PRICE_SETUP: "" }, { STRIPE_TESTER_COUPON: undefined }]) {
      const r = await call(env(over));
      expect(r.body.ok).toBe(false);
      expect(r.body.problems).toEqual(["not_configured"]);
    }
    expect(s.calls).toEqual([]);
  });
  it("Stripe unreachable is ok:false", async () => {
    stripe(() => {
      throw new Error("offline");
    });
    const r = await call();
    expect(r.status).toBe(503);
    expect(r.body.ok).toBe(false);
    expect(r.body.sessions).toEqual({ opened: 0, expired: 0 });
  });
  // The site promises a free trial. Stripe's own answer is what is read, never what we sent.
  it.each([
    ["would charge the first month today", 5000],
    ["says nothing about what is due today", undefined],
    ["says null is due today", null],
  ])("a session that %s is ok:false by name, and still expired", async (_what, amount_total) => {
    let made = 0;
    const s = stripe((c) => {
      if (c.method !== "POST" || c.path !== "/v1/checkout/sessions") return undefined;
      const id = `cs_live_t${++made}`;
      return reply({ id, url: `https://checkout.stripe.com/c/pay/${id}`, livemode: true, status: "open", amount_total });
    });
    const r = await call();
    expect(r.status).toBe(503);
    expect(r.body.problems).toEqual(["session: trial_not_applied", "tester_session: trial_not_applied"]);
    expect(r.body.trialSessions).toBe(0);
    expect(r.body.sessions).toEqual({ opened: 2, expired: 2 });
    expect(s.expires()).toHaveLength(2);
  });
  it("only the tester's session losing the trial is named alone", async () => {
    stripe((c) => (c.method === "POST" && c.path === "/v1/checkout/sessions" && c.params.get("discounts[0][coupon]") ? reply({ id: "cs_live_tester", url: "https://checkout.stripe.com/c/pay/x", livemode: true, amount_total: 55000 }) : undefined));
    const r = await call();
    expect(r.body.problems).toEqual(["tester_session: trial_not_applied"]);
    expect(r.body.trialSessions).toBe(1);
  });
  it("a session with no checkout address is ok:false and still expired", async () => {
    const s = stripe((c) => (c.method === "POST" && c.path === "/v1/checkout/sessions" ? reply({ id: "cs_live_bare", livemode: true }) : undefined));
    const r = await call();
    expect(r.body.ok).toBe(false);
    expect(r.body.problems).toContain("session: no_checkout_url");
    expect(s.expires().map((c) => c.path)).toContain("/v1/checkout/sessions/cs_live_bare/expire");
  });
});

describe("no session is left open", () => {
  it("a lost answer to the create is asked again with the same idempotency key, and that session is expired", async () => {
    let lost = false;
    const s = stripe((c) => {
      if (lost || c.method !== "POST" || c.path !== "/v1/checkout/sessions") return undefined;
      lost = true;
      throw new Error("reset");
    });
    const r = await call();
    expect(r.body.ok).toBe(true);
    const [a, again] = s.creates();
    expect(again.idem).toBe(a.idem);
    expect(s.expires()).toHaveLength(2);
  });
  it("a failed expire is tried again", async () => {
    let failed = false;
    const s = stripe((c) => {
      if (failed || !c.path.endsWith("/expire")) return undefined;
      failed = true;
      return reply({ error: { type: "api_error" } }, 500);
    });
    const r = await call();
    expect(r.body.ok).toBe(true);
    expect([...s.open.values()]).toEqual(["expired", "expired"]);
  });
  it("an expire that keeps failing is ok:false and the session id is logged, not returned", async () => {
    stripe((c) => (c.path.endsWith("/expire") ? reply({ error: { type: "api_error" } }, 500) : undefined));
    const r = await call();
    expect(r.status).toBe(503);
    expect(r.body.ok).toBe(false);
    expect(r.body.sessions).toEqual({ opened: 2, expired: 0 });
    expect(r.body.problems).toEqual(["session: not_expired", "tester_session: not_expired"]);
    expect(console.warn).toHaveBeenCalledWith("checkout.health.unexpired", "cs_live_1");
    expect(r.text).not.toContain("cs_live");
  });
  it("an expire Stripe did but never answered counts, because Stripe is asked", async () => {
    const done = stripe((c) => {
      if (!c.path.endsWith("/expire")) return undefined;
      done.open.set(c.path.split("/")[4], "expired");
      throw new Error("reset");
    });
    const r = await call();
    expect(r.body.ok).toBe(true);
    expect(r.body.sessions.expired).toBe(2);
  });
});

// The step itself, taken from deploy.yml and run in bash with a stand-in curl.
describe("the deploy step", () => {
  const steps: { name?: string; run?: string }[] = parse(readFileSync(".github/workflows/deploy.yml", "utf8")).jobs.deploy.steps;
  const names = steps.map((s) => s.name ?? "");
  const step = steps.find((s) => s.name === "Checkout health (team site)");
  const good = JSON.stringify({ ok: true, sessions: { opened: 2, expired: 2 } });

  function run(body: string, code: string, vars: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), "health-step-"));
    writeFileSync(join(dir, "curl"), `#!/bin/sh
echo "$@" >> "${dir}/args"
cat >> "${dir}/stdin"
while [ $# -gt 0 ]; do [ "$1" = "-o" ] && printf '%s' "$FAKE_BODY" > "$2"; shift; done
printf '%s' "$FAKE_CODE"
`, { mode: 0o755 });
    writeFileSync(join(dir, "sleep"), "#!/bin/sh\n", { mode: 0o755 });
    const r = spawnSync("bash", ["-e", "-c", step!.run!], {
      encoding: "utf8",
      env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, CLOUDFLARE_API_TOKEN: "t", TEAM_ADMIN_KEY: ADMIN, FAKE_BODY: body, FAKE_CODE: code, ...vars },
    });
    const file = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
    return { status: r.status, out: r.stdout + r.stderr, args: file("args"), stdin: file("stdin") };
  }

  it("runs after the team site is deployed", () => {
    expect(names.indexOf("Checkout health (team site)")).toBeGreaterThan(names.indexOf("Team site (npm run deploy:site)"));
  });
  it("passes on a good answer, sending the key on stdin and never printing it", () => {
    const r = run(good, "200");
    expect(r.status).toBe(0);
    expect(r.stdin).toContain(`Authorization: Bearer ${ADMIN}`);
    expect(r.args).toContain("https://my302studio.com/api/checkout/health");
    expect(r.args + r.out).not.toContain(ADMIN);
  });
  it.each([
    ["ok:false", JSON.stringify({ ok: false, sessions: { opened: 2, expired: 2 } }), "503"],
    ["a session left unexpired", JSON.stringify({ ok: true, sessions: { opened: 2, expired: 1 } }), "200"],
    ["ok:false with a 200", JSON.stringify({ ok: false, sessions: { opened: 2, expired: 2 } }), "200"],
    ["a refused key", JSON.stringify({ ok: false, error: "unauthorized" }), "401"],
    ["a page that is not the check", "<!doctype html>", "200"],
    ["no answer", "", "000"],
  ])("fails the run on %s, after three tries", (_what, body, code) => {
    const r = run(body, code);
    expect(r.status).toBe(1);
    expect(r.out).toContain("CHECKOUT_HEALTH_FAILED");
    expect(r.args.trim().split("\n")).toHaveLength(3);
  });
  it("fails without the team key, and is a named skip when nothing was deployed", () => {
    const noKey = run(good, "200", { TEAM_ADMIN_KEY: "" });
    expect(noKey.status).toBe(1);
    expect(noKey.out).toContain("CHECKOUT_HEALTH_NO_KEY");
    const skipped = run(good, "200", { CLOUDFLARE_API_TOKEN: "" });
    expect(skipped.status).toBe(0);
    expect(skipped.out).toContain("NAMED SKIP [NO_DEPLOY_TOKEN]");
    expect(skipped.args).toBe("");
  });
});
