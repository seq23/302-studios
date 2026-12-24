/// <reference path="../../site/src/md.d.ts" />
// The trial's length and what a cancel does. The site's webhook runs over the real site migrations; the studio it
// pauses is the real team door and paused gate (worker/routes/team.ts) over every studio migration. Stripe and GitHub
// are fakes; nothing reaches a network. Key-shaped strings are built, never typed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env, Vars } from "@worker/env";
import { team } from "@worker/routes/team";
import { pausedGate, setStudioState, studioState } from "@worker/lib/studioState";
import siteWorker from "../../site/src/index";
import { handleTrial } from "../../site/src/trial/app";
import { retryCancelled } from "../../site/src/trial/cancel";
import { chargeLine, createCheckout, dayKey, dayLabel, signForTest, trialEndMs, type Deps, type TrialEnv } from "../../site/src/trial/stripe";
import { handleRegistry } from "../../site/src/team/handover";
import { outbox, type TeamEnv } from "../../site/src/team/mail";
import { STUDIOS, type StudioEntry } from "../../site/src/team/studios";
// @ts-expect-error plain .mjs, no types
import { signHeaders } from "../../scripts/lib/private-registry.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1";

// The site worker bundles these as text (wrangler rules); Node cannot load them and no test here reads them.
vi.mock("../../docs/302/PLAN.md", () => ({ default: "" }));
vi.mock("../../docs/302/COSTS-AND-SIGNUPS.md", () => ({ default: "" }));

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = Date.now();
const WHSEC = ["whsec", "FAKEFAKEFAKE0002"].join("_");
const ADMIN = "team-admin-key-for-tests-0123456789abcdef";
const OPEN = {
  STRIPE_SECRET_KEY: ["sk", "test", "FAKEFAKEFAKE0001"].join("_"),
  STRIPE_WEBHOOK_SECRET: WHSEC,
  STRIPE_PRICE_MONTHLY: "price_monthlyTest1",
  STRIPE_PRICE_SETUP: "price_setupTest1",
  STRIPE_TESTER_COUPON: "TESTERHALF",
  TRIAL_SIGNUP_ENABLED: "1",
  TEAM_SESSION_SECRET: "team-session-secret-for-tests-0123456789",
  TEAM_ADMIN_KEY: ADMIN,
  FAKE_SERVICES: "1",
  PROVISION_DISPATCH_TOKEN: "test-start-key",
};
const OWNER_STUDIO: StudioEntry = { slug: "studio1", name: "Owner Studio", url: "https://studio1.my302studio.com", demo: false };

// ---------- trial length ----------

/** Whole days Stripe's page can show when it is opened `later` after the session was made. */
const freeDays = (now: number, later: number) => Math.floor((Math.floor(trialEndMs(now) / 1000) * 1000 - (now + later)) / DAY);

describe("the trial is 14 days on Stripe's page and ends on the day our pages name", () => {
  // Every hour of a year, so every hour of the day and both clock changes are walked.
  const instants = Array.from({ length: 24 * 366 }, (_, i) => Date.parse("2026-12-23T00:17:00Z") + i * HOUR);

  it("still reads 14 free days at the last minute of the Checkout session", () => {
    const bad = instants.filter((t) => freeDays(t, 0) !== 14 || freeDays(t, 31 * 60_000) !== 14);
    expect(bad.length).toBe(0);
  });

  it("the first charge, about an hour after the trial ends, falls on the named day", () => {
    const bad = instants.filter((t) => dayKey(trialEndMs(t) + HOUR) !== dayKey(trialEndMs(t)));
    expect(bad.map((t) => new Date(t).toISOString())).toEqual([]);
  });

  it("sends Stripe the instant whose day the page's charge line names, within Stripe's limits", async () => {
    // Tuesday evening in Memphis, late evening, and the night the clocks go forward.
    for (const at of ["2027-01-05T01:30:00Z", "2027-01-05T04:45:00Z", "2027-03-01T06:30:00Z"]) {
      const now = Date.parse(at);
      let sent = 0;
      const deps: Deps = {
        now: () => now,
        fetch: async (_url, init) => {
          sent = Number(new URLSearchParams(String(init?.body)).get("subscription_data[trial_end]")) * 1000;
          return new Response(JSON.stringify({ url: "https://checkout.stripe.com/c/pay/cs_test_1" }), { status: 200 });
        },
      };
      await createCheckout(OPEN as unknown as TrialEnv, deps, { business: "Reed Pilates", email: "reed@example.test", promo: null, origin: "https://my302studio.com" });
      expect(chargeLine(now, false)).toContain(`Free until ${dayLabel(sent)}. On ${dayLabel(sent)} we charge`);
      expect(sent - now).toBeGreaterThan(48 * HOUR);
      expect(sent - now).toBeLessThan(730 * DAY);
    }
  });
});

// ---------- cancel ----------

let site: ReturnType<typeof sqliteD1>;
let studioDb: ReturnType<typeof sqliteD1>;
let studioEnv: Env;
let reachable = true;
let subStatus = "trialing";
let pauses: string[] = [];

const studioApp = new Hono<{ Bindings: Env; Variables: Vars }>();
studioApp.use("*", pausedGate);
studioApp.route("/api/team", team);
studioApp.get("/api/home", (c) => c.json({ ok: true }));

const net = async (url: string, init?: RequestInit): Promise<Response> => {
  const u = new URL(url);
  const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
  if (u.hostname === "api.github.com") return new Response(null, { status: 204 });
  if (u.hostname.endsWith(".my302studio.com")) {
    pauses.push(`${u.hostname}${u.pathname}${u.search}`);
    if (!reachable) throw new Error("down");
    return studioApp.request(url, init, studioEnv);
  }
  if (u.pathname.startsWith("/v1/subscriptions/")) return ok({ id: u.pathname.split("/").pop(), status: subStatus, trial_end: Math.floor(NOW / 1000) + 14 * 86_400 });
  if (u.pathname === "/v1/invoiceitems") return ok((init?.method ?? "GET") === "GET" ? { data: [] } : { id: "ii_1", invoice: null });
  return new Response(JSON.stringify({ error: { code: "nope" } }), { status: 404 });
};
const deps: Deps = { now: () => NOW, fetch: net };

beforeEach(() => {
  site = sqliteD1("../../../site/migrations");
  studioDb = sqliteD1();
  studioEnv = { DB: studioDb.DB, TEAM_ADMIN_KEY: ADMIN, STUDIO_SLUG: "studio2" } as unknown as Env;
  reachable = true;
  subStatus = "trialing";
  pauses = [];
  outbox.length = 0;
  STUDIOS.splice(0, STUDIOS.length, OWNER_STUDIO);
});
afterEach(() => vi.unstubAllGlobals());

const env = (over: Record<string, unknown> = {}) => ({ DB: site.DB, ...OPEN, ...over }) as unknown as TrialEnv & TeamEnv;
const row = (id = 1) => site.raw.prepare("SELECT * FROM trial_signups WHERE id = ?").get(id) as Record<string, any>;
const paused = async () => (await studioState(studioDb.DB, Date.now() + 60_000)).paused;
const cancelMails = () => outbox.filter((m) => m.subject.endsWith(" cancelled"));

let events = 0;
async function send(type: string, object: Record<string, unknown>, e = env(), id = `evt_${++events}`) {
  const raw = JSON.stringify({ id, type, data: { object } });
  const sig = await signForTest(raw, WHSEC, Math.floor(NOW / 1000));
  return handleTrial(new Request("https://my302studio.com/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": sig }, body: raw }), e, deps);
}
const checkout = (n = 1, email = "reed@example.test", business = "Reed Pilates", e = env()) =>
  send("checkout.session.completed", { id: `cs_${n}`, mode: "subscription", customer: `cus_${n}`, subscription: `sub_${n}`, customer_email: email, metadata: { business } }, e);
const cancel = (n = 1, e = env(), id?: string) => send("customer.subscription.deleted", { id: `sub_${n}` }, e, id);
const teamStudio = (email: string) =>
  site.raw.prepare("INSERT INTO team_handovers (slug, name, name_key, owner_email, request_id, status, step, created_by, d1_id) VALUES ('studio9', 'Nova', 'nova', ?, 'team-1', 'invited', 'ready', 'will@example.test', 'd1-9')").run(email);

/** The setup job reports the studio online. */
async function goLive(slug: string) {
  const text = JSON.stringify({ state: "live", d1_id: "11111111-2222-3333-4444-555555555555" });
  const h = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const pq = `/api/team/registry/${slug}/status?h=${h}`;
  const r = await handleRegistry(new Request(`https://my302studio.com${pq}`, { method: "POST", headers: { ...signHeaders(ADMIN, "POST", pq, Date.now()), "content-type": "application/json" }, body: text }), env() as never, net as never);
  expect(r.status).toBe(200);
}
/** A self-serve sign-up whose studio is online. */
async function signedUp() {
  expect((await checkout()).status).toBe(200);
  const slug = row().studio_slug as string;
  await goLive(slug);
  outbox.length = 0;
  return slug;
}

describe("a cancel pauses the studio and tells the team once", () => {
  it("pauses through the real team door, records it, and emails info@ with the owner and the 30 days", async () => {
    const slug = await signedUp();
    expect((await studioApp.request("https://x/api/home", {}, studioEnv)).status).toBe(200);

    expect((await cancel(1, env(), "evt_del")).status).toBe(200);

    expect(pauses).toEqual([`${slug}.my302studio.com/api/team/pause?on=1`]);
    expect(await paused()).toBe(true);
    expect((await studioApp.request("https://x/api/home", {}, studioEnv)).status).toBe(423);
    expect(row()).toMatchObject({ status: "canceled", cancel_pause: "paused", cancelled_at: new Date(NOW).toISOString(), flag: "cancelled: studio paused" });
    expect(row().cancel_alerted_at).toBeTruthy();
    expect(site.raw.prepare("SELECT actor, action, studio, ok FROM studio_audit").all()).toEqual([expect.objectContaining({ actor: "self-serve sign-up", action: "pause", studio: slug, ok: 1 })]);
    expect(cancelMails()).toHaveLength(1);
    const mail = cancelMails()[0];
    expect(mail).toMatchObject({ to: "info@my302studio.com", subject: "ACTION REQUIRED: Reed Pilates cancelled" });
    expect(mail.text).toContain("Reed Pilates (reed@example.test) cancelled on");
    expect(mail.text).toContain(`30-day download window has started and ends on ${dayLabel(NOW + 30 * DAY)}`);
    expect(mail.text).toContain(`Their studio ${slug} is paused.`);
    expect(mail.text).toContain("Download data");
  });

  it("a replay, a second event and a canceled 'updated' send no second email, and a studio resumed by the team stays on", async () => {
    await signedUp();
    await cancel(1, env(), "evt_del");
    await setStudioState(studioDb.DB, { paused: false });
    expect((await cancel(1, env(), "evt_del")).status).toBe(200);
    expect((await cancel(1)).status).toBe(200);
    expect((await send("customer.subscription.updated", { id: "sub_1", status: "canceled" })).status).toBe(200);
    expect(await retryCancelled(env(), deps)).toEqual({ tried: 0, failed: 0 });
    expect(cancelMails()).toHaveLength(1);
    expect(pauses).toHaveLength(1);
    expect(await paused()).toBe(false);
  });

  it("a subscription that reaches canceled by an 'updated' event is closed too, and a late event never revives it", async () => {
    await signedUp();
    expect((await send("customer.subscription.updated", { id: "sub_1", status: "canceled" })).status).toBe(200);
    expect(await paused()).toBe(true);
    await send("customer.subscription.updated", { id: "sub_1", status: "active" });
    expect(row().status).toBe("canceled");
  });

  it("a studio that does not answer is never called paused: 500 so Stripe retries, one email, paused on the retry", async () => {
    await signedUp();
    reachable = false;
    expect((await cancel(1, env(), "evt_del")).status).toBe(500);
    expect(row().cancel_pause).toBeNull();
    expect(cancelMails()).toHaveLength(1);
    expect(cancelMails()[0].text).toContain("is NOT paused yet. The studio did not answer.");
    reachable = true;
    expect((await cancel(1, env(), "evt_del")).status).toBe(200);
    expect(row().cancel_pause).toBe("paused");
    expect(await paused()).toBe(true);
    expect(cancelMails()).toHaveLength(1);
  });

  it("with no team key nothing is claimed paused", async () => {
    await signedUp();
    expect((await cancel(1, env({ TEAM_ADMIN_KEY: undefined }))).status).toBe(500);
    expect(row().cancel_pause).toBeNull();
    expect(cancelMails()[0].text).toContain("is NOT paused yet.");
    expect(await paused()).toBe(false);
  });

  it("the daily run of the site worker finishes a pause that failed", async () => {
    await signedUp();
    reachable = false;
    await cancel();
    reachable = true;
    vi.stubGlobal("fetch", net);
    await siteWorker.scheduled({}, env() as never);
    expect(row().cancel_pause).toBe("paused");
    expect(await paused()).toBe(true);
    expect(cancelMails()).toHaveLength(1);
  });

  it("an email that does not go is given back and sent once by the retry", async () => {
    await signedUp();
    let down = true;
    const sent: string[] = [];
    const real = env({
      FAKE_SERVICES: "0",
      EMAIL: {
        send: async (m: { subject: string }) => {
          if (down) throw new Error("mail down");
          sent.push(m.subject);
        },
      },
    });
    expect((await cancel(1, real, "evt_del")).status).toBe(500);
    expect(row()).toMatchObject({ cancel_pause: "paused", cancel_alerted_at: null });
    down = false;
    expect((await cancel(1, real, "evt_del")).status).toBe(200);
    await cancel(1, real);
    expect(sent).toEqual(["ACTION REQUIRED: Reed Pilates cancelled"]);
  });

  it("a studio still being set up is paused once it is online", async () => {
    await checkout();
    outbox.length = 0;
    expect((await cancel()).status).toBe(200);
    expect(row().cancel_pause).toBeNull();
    expect(pauses).toEqual([]);
    expect(cancelMails()[0].text).toContain("is not online yet");
    await goLive(row().studio_slug);
    expect(await retryCancelled(env(), deps)).toEqual({ tried: 1, failed: 0 });
    expect(await paused()).toBe(true);
    expect(cancelMails()).toHaveLength(1);
  });

  it("a stranger using the owner's email cannot pause a studio the team made", async () => {
    teamStudio("nova@example.test");
    await checkout(1, "nova@example.test", "Not Nova");
    expect(row().studio_slug).toBe("studio9");
    outbox.length = 0;
    await cancel();
    expect(pauses).toEqual([]);
    expect(row()).toMatchObject({ cancel_pause: "left", flag: expect.stringContaining("cancelled but the studio is NOT paused: check it") });
    expect(cancelMails()[0].text).toContain("the team made it and this sign-up never paid");
    expect(cancelMails()[0].text).not.toContain("Delete");
  });

  it("a team-made studio whose sign-up has paid is paused", async () => {
    teamStudio("nova@example.test");
    await checkout(1, "nova@example.test", "Nova");
    await send("invoice.paid", { id: "in_1", subscription: "sub_1", amount_paid: 55000 });
    await cancel();
    expect(row().cancel_pause).toBe("paused");
    expect(pauses).toEqual(["studio9.my302studio.com/api/team/pause?on=1"]);
  });

  it("a studio another live sign-up uses is left running", async () => {
    const slug = await signedUp();
    await checkout(2);
    expect(row(2).studio_slug).toBe(slug);
    outbox.length = 0;
    await cancel(2);
    expect(pauses).toEqual([]);
    expect(row(2).cancel_pause).toBe("left");
    expect(cancelMails()[0].text).toContain("another sign-up that is not cancelled (#1) uses it");
  });

  it("a studio in the public registry is never touched", async () => {
    await checkout();
    site.raw.prepare("UPDATE trial_signups SET studio_slug = 'studio1' WHERE id = 1").run();
    await cancel();
    expect(pauses).toEqual([]);
    expect(row().cancel_pause).toBe("left");
  });

  it("another plan on the Payment Link is nobody's cancel", async () => {
    await checkout();
    site.raw.prepare("UPDATE trial_signups SET setup_state = 'not_ours', studio_slug = NULL WHERE id = 1").run();
    outbox.length = 0;
    expect((await cancel()).status).toBe(200);
    expect(outbox).toEqual([]);
    expect(row().cancelled_at).toBeNull();
  });

  it("a checkout recorded after its subscription ended builds nothing, welcomes nobody and tells the team once", async () => {
    subStatus = "canceled";
    expect((await cancel()).status).toBe(200);
    expect((await checkout()).status).toBe(200);
    expect(row()).toMatchObject({ status: "canceled", cancel_pause: "none", studio_slug: null });
    expect(outbox.map((m) => m.subject)).toEqual(["ACTION REQUIRED: Reed Pilates cancelled"]);
    expect(outbox[0].text).toContain("No studio had been built");
  });
});
