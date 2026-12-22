// The host's signed "weekly recap now" on a studio that digests its emails (per-studio switch
// emailDigest): it goes out at once, so the weekly email can be proven on any day; the Monday lane's
// own recap still waits in the digest.
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { Env, Vars } from "@worker/env";
import { fakeServices } from "@worker/env";
import { sqliteD1 } from "./helpers/sqlite-d1";
import { memoryR2 } from "./helpers/r2-memory";
import { ops } from "@worker/routes/ops";
import { weeklyRecap } from "@worker/crons/weekly";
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
const recapRows = () => db.raw.prepare("SELECT provider_id FROM emails_sent WHERE kind = 'weekly_recap'").all() as { provider_id: string }[];
const queued = () => (db.raw.prepare("SELECT COUNT(*) AS n FROM digest_items WHERE kind = 'weekly_recap'").get() as { n: number }).n;

beforeEach(async () => {
  db = sqliteD1();
  env = { DB: db.DB, FILES: memoryR2().FILES, JOB_SHARED_SECRET: SECRET, SESSION_SECRET: "s", APP_NAME: "S", FAKE_SERVICES: "1", AUTH_MODE: "code", PUBLIC_BASE_URL: "http://w.example", GITHUB_REPO: "example/jobs", OWNER_EMAIL: "o@example.com", UPGRADES: JSON.stringify({ emailDigest: true }) } as unknown as Env;
  await setSetting(env.DB, "features", { voice: true, deeper_research: false, weekly_recap: true, help_ask: false });
  db.raw.exec(`INSERT INTO dumps (id, door, notes, status) VALUES ('dmp_w', 'new', '', 'ready');
    INSERT INTO assets (id, dump_id, file_name, mime_type, r2_key, upload_status) VALUES ('ast_w', 'dmp_w', 'TEST-a.mp4', 'video/mp4', 'raw/dmp_w/a', 'uploaded');
    INSERT INTO clips (id, asset_id, dump_id, start_s, end_s, recipe, r2_key, status) VALUES ('clp_w', 'ast_w', 'dmp_w', 0, 5, 'montage', 'clips/dmp_w/k.mp4', 'approved');`);
});

describe("weekly recap on a digest studio", () => {
  it("on demand: sent at once, never queued", async () => {
    const r = await app.request("http://w.example/api/ops/weekly-recap", { method: "POST", headers: { "content-type": "application/json", ...sign("{}") }, body: "{}" }, env);
    expect(await r.json()).toMatchObject({ ok: true, sent: true });
    expect(queued()).toBe(0);
    expect(recapRows().map((x) => x.provider_id.split("_")[0])).toEqual(["fake"]);
  });
  it("the Monday lane still waits for the digest", async () => {
    expect(await weeklyRecap(env)).toMatchObject({ sent: true });
    expect(queued()).toBe(1);
    expect(recapRows().map((x) => x.provider_id.split("_")[0])).toEqual(["digest"]);
  });
});
