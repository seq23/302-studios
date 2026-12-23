// /team/studios (gap: a studio list with usage, pause, download and delete). The site handler runs over the real
// site migrations; each studio is the real team door (worker/routes/team.ts) and paused gate over a SQLite D1 with
// every studio migration and an in-memory bucket. Nothing reaches a network.
import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import type { Env, Vars } from "@worker/env";
import { team } from "@worker/routes/team";
import { pausedGate, setStudioState, studioState, wipeIfDue } from "@worker/lib/studioState";
import worker from "@worker/index";
import { handleTeam } from "../../site/src/team/app";
import { outbox, type TeamEnv } from "../../site/src/team/mail";
import { STUDIOS, type StudioEntry } from "../../site/src/team/studios";
import { teamSign, teamVerify } from "../../shared/teamSign";
// @ts-expect-error plain .mjs, no types
import { loadRegistry, siteStudiosJson } from "../../scripts/studio.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1";
import { memoryR2 } from "./helpers/r2-memory";

const ROOT = path.resolve(__dirname, "../..");
const O1 = "owner-one@example.test";
const M1 = "member-one@example.test";
const KEY = "team-admin-key-for-tests-0123456789abcdef";
const SECRET = "team-session-secret-for-tests-0123456789";
const docs = { plan: "# Plan", costs: "# Costs" };
const CLIENT: StudioEntry = { slug: "acme", name: "Acme Studio", url: "https://acme.my302studio.com", demo: false };

let site: ReturnType<typeof sqliteD1>;
let studioDb: ReturnType<typeof sqliteD1>;
let r2: ReturnType<typeof memoryR2>;
let studioEnv: Env;
let reachable = true;

const studioApp = new Hono<{ Bindings: Env; Variables: Vars }>();
studioApp.use("*", pausedGate);
studioApp.route("/api/team", team);
studioApp.get("/api/home", (c) => c.json({ ok: true }));

const fetcher = async (url: string, init: RequestInit) => {
  if (!reachable) throw new Error("down");
  return studioApp.request(url, init, studioEnv);
};

beforeEach(async () => {
  outbox.length = 0;
  reachable = true;
  site = sqliteD1("../../../site/migrations");
  studioDb = sqliteD1();
  r2 = memoryR2();
  studioEnv = { DB: studioDb.DB, FILES: r2.FILES, TEAM_ADMIN_KEY: KEY, STUDIO_SLUG: "acme" } as unknown as Env;
  studioDb.raw.exec("INSERT INTO users (id, email, role, last_login_at) VALUES ('u1', 'client@example.test', 'owner', '2026-12-20T10:00:00.000Z')");
  studioDb.raw.exec("INSERT INTO dumps (id, door, status) VALUES ('d1', 'new', 'ready')");
  await r2.FILES.put("clips/a.mp4", new Uint8Array(1000));
  await r2.FILES.put("covers/a.jpg", new Uint8Array(200));
  STUDIOS.splice(0, STUDIOS.length, CLIENT, { slug: "demo", name: "Sample", url: "https://demo.my302studio.com", demo: true });
});

const env = (over: Partial<TeamEnv> = {}): TeamEnv => ({ DB: site.DB, TEAM_SEED: `${O1}`, TEAM_SESSION_SECRET: SECRET, FAKE_SERVICES: "1", TEAM_ADMIN_KEY: KEY, ...over });
async function call(method: string, p: string, body: Record<string, string> | null = null, cookie = "", over: Partial<TeamEnv> = {}) {
  const headers: Record<string, string> = { origin: "https://localhost", "cf-connecting-ip": "203.0.113.5" };
  if (cookie) headers.cookie = cookie;
  const init: RequestInit = body ? { method, headers: { ...headers, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() } : { method, headers };
  return handleTeam(new Request(`https://localhost${p}`, init), env(over), docs, fetcher);
}
async function login(email: string): Promise<string> {
  await call("POST", "/team/request", { email });
  const code = /\b(\d{6})\b/.exec(outbox.at(-1)!.text)![1];
  const r = await call("POST", "/team/verify", { email, code });
  return (r.headers.get("set-cookie") ?? "").split(";")[0];
}
const state = () => studioState(studioDb.DB, Date.now() + 60_000);

describe("the signed team door", () => {
  it("accepts only a fresh signature from the shared key, for that exact method and path", async () => {
    const h = await teamSign(KEY, "POST", "/api/team/pause?on=1");
    expect(await teamVerify(KEY, "POST", "/api/team/pause?on=1", h["X-Team-Exp"], h["X-Team-Sig"])).toBe(true);
    expect(await teamVerify(KEY, "POST", "/api/team/pause?on=0", h["X-Team-Exp"], h["X-Team-Sig"])).toBe(false);
    expect(await teamVerify(KEY, "GET", "/api/team/pause?on=1", h["X-Team-Exp"], h["X-Team-Sig"])).toBe(false);
    expect(await teamVerify("another-key-0123456789abcdef0123456789", "POST", "/api/team/pause?on=1", h["X-Team-Exp"], h["X-Team-Sig"])).toBe(false);
    expect(await teamVerify(KEY, "POST", "/api/team/pause?on=1", h["X-Team-Exp"], h["X-Team-Sig"], Date.now() + 10 * 60_000)).toBe(false);
  });
  it("is a 404 with no key, a missing or wrong signature", async () => {
    expect((await studioApp.request("https://acme/api/team/usage", {}, studioEnv)).status).toBe(404);
    const h = await teamSign(KEY, "GET", "/api/team/usage");
    expect((await studioApp.request("https://acme/api/team/usage", { headers: h }, { ...studioEnv, TEAM_ADMIN_KEY: undefined })).status).toBe(404);
    expect((await studioApp.request("https://acme/api/team/export", { headers: h }, studioEnv)).status).toBe(404);
    expect((await studioApp.request("https://acme/api/team/usage", { headers: h }, studioEnv)).status).toBe(200);
  });
});

describe("/team/studios", () => {
  it("owners only: no session is the login, a member is refused", async () => {
    expect((await call("GET", "/team/studios")).status).toBe(401);
    const o = await login(O1);
    await call("POST", "/team/admin/add", { email: M1, role: "member" }, o);
    const m = await login(M1);
    expect((await call("GET", "/team/studios", null, m)).status).toBe(403);
    expect((await call("POST", "/team/studios/act", { slug: "acme", action: "pause" }, m)).status).toBe(403);
    expect((await state()).paused).toBe(false);
  });
  it("lists each studio read live; the sample is listed without buttons; a studio that is down says so", async () => {
    const o = await login(O1);
    let html = await (await call("GET", "/team/studios", null, o)).text();
    expect(html).toContain("Acme Studio");
    expect(html).toMatch(/Running.*1 dumps.*2 files, 1 KB.*last login Dec 20, 2026/s);
    expect(html).toContain("Sample studio: open to anyone");
    expect(html).toContain('name="action" value="pause"');
    reachable = false;
    html = await (await call("GET", "/team/studios", null, o)).text();
    expect(html).toContain("the studio did not answer");
    expect(html).not.toContain("Running");
    html = await (await call("GET", "/team/studios", null, o, { TEAM_ADMIN_KEY: undefined })).text();
    expect(html).toContain("Not linked");
  });
  it("pause blocks the client's studio and stops nothing else; resume opens it again", async () => {
    const o = await login(O1);
    expect((await call("POST", "/team/studios/act", { slug: "acme", action: "pause" }, o)).headers.get("location")).toBe("/team/studios?m=pause");
    expect((await state()).paused).toBe(true);
    const r = await studioApp.request("https://acme/api/home", {}, studioEnv);
    expect(r.status).toBe(423);
    expect(((await r.json()) as { error: string }).error).toMatch(/paused/);
    await call("POST", "/team/studios/act", { slug: "acme", action: "resume" }, o);
    expect((await studioApp.request("https://acme/api/home", {}, studioEnv)).status).toBe(200);
    const log = site.raw.prepare("SELECT action, studio, ok FROM studio_audit ORDER BY id").all();
    expect(log).toEqual([{ action: "pause", studio: "acme", ok: 1 }, { action: "resume", studio: "acme", ok: 1 }]);
  });
  it("delete needs the typed short name, pauses now, can be cancelled, and never touches the sample", async () => {
    const o = await login(O1);
    expect((await call("POST", "/team/studios/act", { slug: "acme", action: "delete", confirm: "nope" }, o)).headers.get("location")).toBe("/team/studios?m=confirm");
    expect((await state()).deleteAt).toBeNull();
    expect((await call("POST", "/team/studios/act", { slug: "demo", action: "pause" }, o)).headers.get("location")).toBe("/team/studios?m=unknown");
    await call("POST", "/team/studios/act", { slug: "acme", action: "delete", confirm: "acme" }, o);
    const s = await state();
    expect(s.paused).toBe(true);
    const days = (Date.parse(s.deleteAt!) - Date.now()) / 86_400_000;
    // An hour or more inside the promised 30 days, so the hourly run lands within it.
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30 - 1 / 24);
    const resume = await call("POST", "/team/studios/act", { slug: "acme", action: "resume" }, o);
    expect(decodeURIComponent(resume.headers.get("location")!)).toMatch(/Cancel the delete first/);
    await call("POST", "/team/studios/act", { slug: "acme", action: "cancel_delete" }, o);
    expect((await state()).deleteAt).toBeNull();
  });
  it("reset to unclaimed needs the typed short name, is never offered for the sample, and says why a used studio is refused", async () => {
    const o = await login(O1);
    expect((await call("POST", "/team/studios/act", { slug: "acme", action: "reset", confirm: "nope" }, o)).headers.get("location")).toBe("/team/studios?m=confirm");
    expect(studioDb.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 1 });
    expect((await call("POST", "/team/studios/act", { slug: "demo", action: "reset", confirm: "demo" }, o)).headers.get("location")).toBe("/team/studios?m=unknown");
    studioDb.raw.exec("INSERT INTO assets (id, dump_id, file_name, mime_type, r2_key) VALUES ('a9', 'd1', 'client-talk.mp4', 'video/mp4', 'k')");
    const used = await call("POST", "/team/studios/act", { slug: "acme", action: "reset", confirm: "acme" }, o);
    expect(decodeURIComponent(used.headers.get("location")!)).toMatch(/used for real/);
    expect(studioDb.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 1 });
    studioDb.raw.exec("UPDATE assets SET file_name = 'TEST-10min.mp4'");
    expect((await call("POST", "/team/studios/act", { slug: "acme", action: "reset", confirm: "acme" }, o)).headers.get("location")).toBe("/team/studios?m=reset");
    expect(studioDb.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 0 });
    expect((await r2.FILES.list({})).objects).toHaveLength(0);
  });
  it("a studio that is down changes nothing and says so", async () => {
    const o = await login(O1);
    reachable = false;
    const r = await call("POST", "/team/studios/act", { slug: "acme", action: "pause" }, o);
    expect(decodeURIComponent(r.headers.get("location")!)).toMatch(/did not answer\. Nothing changed/);
    reachable = true;
    expect((await state()).paused).toBe(false);
    expect(site.raw.prepare("SELECT ok FROM studio_audit").all()).toEqual([{ ok: 0 }]);
  });
  it("download: every table's rows without logins, codes or keys, and a link to every file", async () => {
    studioDb.raw.exec("INSERT INTO connections (service, status, secret_enc) VALUES ('buffer', 'ok', 'ENCRYPTED-KEY')");
    studioDb.raw.exec("INSERT INTO login_codes (id, email, code_hash, expires_at) VALUES ('c1', 'client@example.test', 'h', '2030-01-01')");
    const o = await login(O1);
    const r = await call("GET", "/team/studios/export?slug=acme", null, o);
    expect(r.headers.get("content-disposition")).toMatch(/attachment; filename="acme-data-/);
    const data = (await r.json()) as { tables: Record<string, Record<string, unknown>[]>; files: { key: string; download: string }[] };
    expect(data.tables.dumps).toHaveLength(1);
    expect(data.tables.users[0].email).toBe("client@example.test");
    expect(data.tables.login_codes).toBeUndefined();
    expect(data.tables.connections).toEqual([expect.objectContaining({ service: "buffer", status: "ok" })]);
    expect(JSON.stringify(data)).not.toContain("ENCRYPTED-KEY");
    expect(data.tables.sessions).toBeUndefined();
    for (const rows of Object.values(data.tables)) for (const row of rows) for (const k of Object.keys(row)) expect(k).not.toMatch(/secret|token|hash|_enc$/i);
    expect(data.files.map((f) => f.key).sort()).toEqual(["clips/a.mp4", "covers/a.jpg"]);
    const file = await call("GET", new URL(data.files[0].download).pathname + new URL(data.files[0].download).search, null, o);
    expect(file.status).toBe(200);
    expect((await file.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });
});

describe("the delete date", () => {
  it("before the date nothing is deleted; on it every file and row goes, and the record of the deletion stays", async () => {
    await setStudioState(studioDb.DB, { paused: true, deleteAt: new Date(Date.now() + 86_400_000).toISOString() });
    expect((await wipeIfDue(studioEnv)).wiped).toBe(false);
    expect(r2.objects.size).toBe(2);
    const later = new Date(Date.now() + 2 * 86_400_000);
    const w = await wipeIfDue(studioEnv, later);
    expect(w.wiped).toBe(true);
    expect(w.leftTables).toEqual([]);
    expect(r2.objects.size).toBe(0);
    expect(studioDb.raw.prepare("SELECT COUNT(*) AS n FROM dumps").get()).toEqual({ n: 0 });
    expect(studioDb.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 0 });
    expect(studioDb.raw.prepare("SELECT key FROM settings").all()).toEqual([{ key: "team_state" }]);
    const s = await studioState(studioDb.DB, later.getTime() + 60_000);
    expect(s.deletedAt).toBe(later.toISOString());
    expect((await studioApp.request("https://acme/api/home", {}, studioEnv)).status).toBe(423);
  });
  const tick = async () => {
    const waits: Promise<unknown>[] = [];
    await worker.scheduled({ cron: "0 * * * *" } as ScheduledController, studioEnv, { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as unknown as ExecutionContext);
    await Promise.all(waits);
  };
  it("the hourly run deletes on the date: it never waits for the once-a-day run, and never runs early", async () => {
    await setStudioState(studioDb.DB, { paused: true, deleteAt: new Date(Date.now() + 60_000).toISOString() });
    await tick();
    expect(r2.objects.size).toBe(2);
    await setStudioState(studioDb.DB, { deleteAt: new Date(Date.now() - 1000).toISOString() });
    await tick();
    expect(r2.objects.size).toBe(0);
    expect((await state()).deletedAt).not.toBeNull();
  });
  it("a delete date that cannot be read deletes nothing", async () => {
    await setStudioState(studioDb.DB, { paused: true, deleteAt: "soon" });
    expect((await wipeIfDue(studioEnv)).wiped).toBe(false);
    expect(r2.objects.size).toBe(2);
    expect(studioDb.raw.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 1 });
  });
  it("a studio whose files live in the client's own storage keeps those files", async () => {
    await setStudioState(studioDb.DB, { paused: true, deleteAt: new Date(Date.now() - 1000).toISOString() });
    const w = await wipeIfDue({ ...studioEnv, FILES_PLACE: "own" } as Env);
    expect(w.wiped).toBe(true);
    expect(r2.objects.size).toBe(2);
  });
});

describe("the list comes from the registry", () => {
  it("site/src/team/studios.json is what `studio.mjs gen` makes from studios/", () => {
    expect(readFileSync(path.join(ROOT, "site/src/team/studios.json"), "utf8")).toBe(siteStudiosJson(loadRegistry(ROOT)));
  });
});
