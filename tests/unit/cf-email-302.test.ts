// A 302 studio needs no Resend account: with no Resend key it sends through 302's Cloudflare Email
// binding (login codes too), one message per recipient from the studio's name; a studio's own
// Resend still wins; a refused send is a red light, never "sent".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendEmail } from "@worker/services/email";
import type { Env } from "@worker/env";
import { sqliteD1 } from "./helpers/sqlite-d1";
// @ts-expect-error plain .mjs, no types
import { envBlock, secretPlan } from "../../scripts/studio.mjs";

let env: Env;
let raw: ReturnType<typeof sqliteD1>["raw"];
let sent: { to: string; from: { email: string; name: string }; subject: string }[];
const recap = { kind: "weekly_recap" as const, to: ["owner@example.com"], subject: "Your week", html: "h", text: "t" };

beforeEach(() => {
  const d = sqliteD1();
  raw = d.raw;
  sent = [];
  env = {
    DB: d.DB, FAKE_SERVICES: "0", APP_NAME: "Studio One", OWNER_EMAIL: "owner@example.com", PUBLIC_BASE_URL: "https://studio1.my302studio.com",
    STUDIO_EMAIL_ADDRESS: "login@my302studio.com",
    EMAIL: { send: async (m: (typeof sent)[number]) => { sent.push(m); } },
  } as unknown as Env;
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network in this test"); }));
});
afterEach(() => vi.unstubAllGlobals());

describe("302 studio email", () => {
  it("sends a notice through Cloudflare Email from the studio's name, and the light is green", async () => {
    const r = await sendEmail(env, recap);
    expect(r.ok).toBe(true);
    expect(sent).toEqual([expect.objectContaining({ to: "owner@example.com", from: { email: "login@my302studio.com", name: "Studio One" }, subject: "Your week" })]);
    expect(raw.prepare("SELECT light FROM health WHERE name = 'Email (Resend)'").get()).toEqual({ light: "green" });
  });
  it("sends a login code the same way when no platform key is set", async () => {
    const r = await sendEmail(env, { kind: "login_code", to: ["owner@example.com"], subject: "Your code", html: "h", text: "t" });
    expect(r.ok).toBe(true);
    expect(sent.map((m) => m.subject)).toEqual(["Your code"]);
  });
  it("a studio's own Resend key wins over 302's sender", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: "re_1" }), { status: 200 })));
    const r = await sendEmail({ ...env, RESEND_API_KEY: "re_own" } as Env, recap);
    expect(r).toMatchObject({ ok: true, providerId: "re_1" });
    expect(sent).toEqual([]);
  });
  it("a recurring email carries List-Unsubscribe to its Settings page; a sender that refuses the header still delivers it", async () => {
    await sendEmail(env, { ...recap, unsubscribeUrl: "https://studio1.my302studio.com/settings" });
    expect(sent).toEqual([expect.objectContaining({ headers: { "List-Unsubscribe": "<https://studio1.my302studio.com/settings>" } })]);
    const got: Record<string, unknown>[] = [];
    const picky = { send: async (m: Record<string, unknown>) => { if (m.headers) throw new Error("header not allowed"); got.push(m); } };
    const r = await sendEmail({ ...env, EMAIL: picky } as unknown as Env, { ...recap, unsubscribeUrl: "https://x.example/settings" });
    expect(r.ok).toBe(true);
    expect(got).toHaveLength(1);
    expect(got[0].headers).toBeUndefined();
  });
  it("a one-off email carries no List-Unsubscribe", async () => {
    await sendEmail(env, recap);
    expect(sent[0]).not.toHaveProperty("headers");
  });
  it("a refused send is red with the reason, never recorded as sent", async () => {
    const r = await sendEmail({ ...env, EMAIL: { send: async () => { throw new Error("sender not verified"); } } } as unknown as Env, recap);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Cloudflare Email did not send it/);
    expect(raw.prepare("SELECT light FROM health WHERE name = 'Email (Resend)'").get()).toEqual({ light: "red" });
  });
});

describe("302 studio config", () => {
  const s302 = { slug: "studio1", worker: "studio1-302", hostname: "studio1.my302studio.com", url: "https://studio1.my302studio.com", appName: "Studio One", kind: "client", theme: "nova", d1: { name: "studio1-db" }, r2: { bucket: "studio1-media" } };
  const themes = { nova: {} };
  it("binds 302's sender and needs no Resend secret", () => {
    const b = envBlock(s302, themes);
    expect(b.send_email).toEqual([{ name: "EMAIL", allowed_sender_addresses: ["login@my302studio.com"] }]);
    expect(b.vars.STUDIO_EMAIL_ADDRESS).toBe("login@my302studio.com");
    const plan = secretPlan(s302);
    expect(plan.PLATFORM_RESEND_API_KEY).toBeUndefined();
    expect(plan.PLATFORM_EMAIL_FROM).toBe("literal:Studio One <login@my302studio.com>");
  });
  it("a studio elsewhere keeps the Resend platform sender", () => {
    const other = { ...s302, hostname: "x.example.com", url: "https://x.example.com" };
    expect(envBlock(other, themes).send_email).toBeUndefined();
    expect(secretPlan(other).PLATFORM_RESEND_API_KEY).toBeDefined();
  });
});
