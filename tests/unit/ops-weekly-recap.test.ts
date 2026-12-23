// The host's signed "weekly recap now" (worker/routes/ops.ts weekly-recap): the Monday recap email on
// demand, through the same function the Monday lane runs (worker/crons/weekly.ts weeklyRecap), so a
// studio's weekly email can be proven on any day. Refused unsigned; skipped on an empty week; sent to
// the studio's own notify list and recorded in emails_sent.
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { Env, Vars } from "@worker/env";
import { fakeServices } from "@worker/env";
import { sqliteD1 } from "./helpers/sqlite-d1";
import { memoryR2 } from "./helpers/r2-memory";
import { ops } from "@worker/routes/ops";
import { setSetting } from "@worker/lib/db";

const SECRET = "job-secret-for-tests";
const app = new Hono<{ Bindings: Env; Variables: Vars }>();
app.use("*", async (c, next) => {
  c.set("fake", fakeServices(c.env));
  await next();
});
app.route("/api/ops", ops);
let env: Env;
let db: ReturnType<typeof sqliteD1>;
const sign = (body: string, ts = Math.floor(Date.now() / 1000)) => ({ "x-ops-timestamp": String(ts), "x-ops-signature": createHmac("sha256", SECRET).update(`${ts}.ops:${body}`).digest("hex") });
const post = (headers: Record<string, string>) => app.request("http://w.example/api/ops/weekly-recap", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" }, env);
const sent = () => db.raw.prepare("SELECT COUNT(*) AS n FROM emails_sent WHERE kind = 'weekly_recap'").get() as { n: number };

beforeEach(async () => {
  db = sqliteD1();
  env = { DB: db.DB, FILES: memoryR2().FILES, JOB_SHARED_SECRET: SECRET, SESSION_SECRET: "s", APP_NAME: "S", FAKE_SERVICES: "1", AUTH_MODE: "code", PUBLIC_BASE_URL: "http://w.example", GITHUB_REPO: "example/jobs", OWNER_EMAIL: "o@example.com" } as unknown as Env;
  await setSetting(env.DB, "features", { voice: true, deeper_research: false, weekly_recap: true, help_ask: false });
});

describe("signed weekly recap", () => {
  it("refuses an unsigned call and sends nothing", async () => {
    expect((await post({})).status).toBe(401);
    expect(sent().n).toBe(0);
  });
  it("skips an empty week, as Monday does", async () => {
    const r = await post(sign("{}"));
    expect(await r.json()).toMatchObject({ ok: true, sent: false, reason: "nothing_happened" });
    expect(sent().n).toBe(0);
  });
  it("with an approved clip waiting, sends the recap once and records it", async () => {
    db.raw.exec(`INSERT INTO dumps (id, door, notes, status) VALUES ('dmp_w', 'new', '', 'ready');
      INSERT INTO assets (id, dump_id, file_name, mime_type, r2_key, upload_status) VALUES ('ast_w', 'dmp_w', 'TEST-a.mp4', 'video/mp4', 'raw/dmp_w/a', 'uploaded');
      INSERT INTO clips (id, asset_id, dump_id, start_s, end_s, recipe, r2_key, status) VALUES ('clp_w', 'ast_w', 'dmp_w', 0, 5, 'montage', 'clips/dmp_w/k.mp4', 'approved');`);
    const r = await post(sign("{}"));
    expect(await r.json()).toMatchObject({ ok: true, sent: true });
    expect(sent().n).toBe(1);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'weekly.ops_recap'").get()).toEqual({ n: 1 });
    // Named, not a bare "Weekly recap": a generic subject from a new domain reads as bulk mail.
    expect(db.raw.prepare("SELECT subject FROM emails_sent WHERE kind = 'weekly_recap'").get()).toEqual({ subject: "S: your week at a glance" });
  });
  it("a claimed studio with no OWNER_EMAIL secret sends to the claimed owner (was [undefined]: a 500)", async () => {
    env = { ...env, OWNER_EMAIL: undefined, UPGRADES: JSON.stringify({ emailDigest: true }) } as unknown as Env;
    await setSetting(env.DB, "owner_email", "claimed@example.com");
    db.raw.exec(`INSERT INTO dumps (id, door, notes, status) VALUES ('dmp_c', 'new', '', 'ready');
      INSERT INTO assets (id, dump_id, file_name, mime_type, r2_key, upload_status) VALUES ('ast_c', 'dmp_c', 'TEST-c.mp4', 'video/mp4', 'raw/dmp_c/a', 'uploaded');
      INSERT INTO clips (id, asset_id, dump_id, start_s, end_s, recipe, r2_key, status) VALUES ('clp_c', 'ast_c', 'dmp_c', 0, 5, 'montage', 'clips/dmp_c/k.mp4', 'approved');`);
    const r = await post(sign("{}"));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, sent: true });
    expect(db.raw.prepare("SELECT to_email FROM emails_sent WHERE kind = 'weekly_recap'").all()).toEqual([{ to_email: "claimed@example.com" }]);
  });
  const oneClipWaiting = () =>
    db.raw.exec(`INSERT INTO dumps (id, door, notes, status) VALUES ('dmp_n', 'new', '', 'ready');
      INSERT INTO assets (id, dump_id, file_name, mime_type, r2_key, upload_status) VALUES ('ast_n', 'dmp_n', 'TEST-n.mp4', 'video/mp4', 'raw/dmp_n/a', 'uploaded');
      INSERT INTO clips (id, asset_id, dump_id, start_s, end_s, recipe, r2_key, status) VALUES ('clp_n', 'ast_n', 'dmp_n', 0, 5, 'montage', 'clips/dmp_n/k.mp4', 'approved');`);
  it("nobody to send to (unclaimed studio): says it was not sent (was sent: true with no email at all)", async () => {
    env = { ...env, OWNER_EMAIL: undefined } as unknown as Env;
    oneClipWaiting();
    const r = await post(sign("{}"));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, sent: false, reason: "no_recipient" });
    expect(sent().n).toBe(0);
  });
  it("a refused send answers an error, never sent", async () => {
    const EMAIL = { send: async () => Promise.reject(new Error("TEST refusal")) };
    env = { ...env, FAKE_SERVICES: "0", EMAIL, STUDIO_EMAIL_ADDRESS: "login@studio.example" } as unknown as Env;
    oneClipWaiting();
    const r = await post(sign("{}"));
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({ ok: false, sent: false, reason: "send_failed" });
  });
  it("a practice record (no email account at all) is not a send", async () => {
    env = { ...env, FAKE_SERVICES: "0", PRACTICE: ["resend"] } as unknown as Env;
    oneClipWaiting();
    expect(await (await post(sign("{}"))).json()).toMatchObject({ sent: false, reason: "practice" });
  });
  it("a studio with the recap switched off sends nothing", async () => {
    await setSetting(env.DB, "features", { voice: true, deeper_research: false, weekly_recap: false, help_ask: false });
    expect(await (await post(sign("{}"))).json()).toMatchObject({ sent: false, reason: "switched_off" });
    expect(sent().n).toBe(0);
  });
});
