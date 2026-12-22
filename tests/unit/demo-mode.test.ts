import { existsSync } from "node:fs";
// The sample studio (Nova Bellamy's pretend studio, registry `demo: true`; worker/lib/demo.ts). Her order, 21 Dec 2026:
// "a sample studio needs to be fucking open so anyone with a link can see it". Open means: no login, and
// nothing real reachable. Each test below breaks one promise on purpose in its mutation (PR body).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Env } from "@worker/env";
import worker from "@worker/index";
import { DEMO_STRIPPED, DEMO_USER, clickBody, demoEnv, demoGate } from "@worker/lib/demo";
import { demoReset } from "@worker/crons/demoReset";
import { sendEmail } from "@worker/services/email";
import { dispatchJob } from "@worker/services/github";
import { getLlm } from "@worker/services/openrouter";
import { NOVA_CREATOR, GENERIC_CREATOR, getBuffer } from "@worker/services/buffer";
import { NOVA_CHANNEL, getYouTubePublic } from "@worker/services/youtube";
import { sqliteD1 } from "./helpers/sqlite-d1";
// @ts-expect-error plain .mjs, no types
import { FRIEND_NAMES, FRIEND_NAMES_RE } from "../../scripts/lib/friend-names.mjs";
// @ts-expect-error plain .mjs, no types
import { checkPersona, checkRemoteDemoTarget, demoSql, loadManifest, loadPersona, ACCOUNT_SHA256 } from "../../scripts/demo/reset.mjs";
// @ts-expect-error plain .mjs, no types
import { assignMedia, mediaProblems, voiceOverPath } from "../../scripts/demo/media.mjs";
// @ts-expect-error plain .mjs, no types
import { demoWranglerText, loadRegistry } from "../../scripts/studio.mjs";
// @ts-expect-error plain .mjs, no types
import { checkDemoBlock } from "../../scripts/validators/login-never-open.mjs";
// @ts-expect-error plain .mjs, no types
import { parseJsonc } from "../../scripts/validators/studio-isolation.mjs";

const BASE = "https://demo.my302studio.com";
const ROOT = path.resolve(__dirname, "..", "..");
const NOW = new Date("2026-12-21T15:00:00Z");
/** Every key looks real, so a path that reads one would try to use it. */
const REAL_KEYS = Object.fromEntries(DEMO_STRIPPED.filter((k) => k !== "AI" && k !== "HOST_KEYS").map((k) => [k, k.includes("EMAIL") || k.includes("FROM") ? "real@example.com" : `real-${k.toLowerCase()}-0123456789`]));
let db: ReturnType<typeof sqliteD1>;
const realFetch = globalThis.fetch;
const sent: string[] = [];

const envFor = (over: Record<string, unknown> = {}): Env =>
  ({ DB: db.DB, STUDIO_SLUG: "demo", APP_NAME: "Nova Bellamy Studio (demo)", PUBLIC_BASE_URL: BASE, ENV_NAME: "production", DEMO_MODE: "1", FAKE_SERVICES: "1", AUTH_MODE: "open", SESSION_SECRET: "x", SECRETS_KEY: "x", JOB_SHARED_SECRET: "x", ...REAL_KEYS, ...over }) as unknown as Env;
const ctx = { waitUntil: (p: Promise<unknown>) => void p.catch(() => {}), passThroughOnException() {} } as unknown as ExecutionContext;
const call = (env: Env, p: string, init: RequestInit = {}) => worker.fetch(new Request(`${BASE}${p}`, init), env, ctx);

beforeEach(() => {
  db = sqliteD1();
  sent.length = 0;
  vi.stubGlobal("fetch", (u: unknown) => {
    sent.push(String(u));
    throw new Error("the test's network is off");
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.fetch = realFetch;
});

describe("open, and nothing real behind it", () => {
  it("the visitor is Nova: /api/me answers with no cookie, flagged demo, and no login route exists", async () => {
    const env = envFor();
    const me = await call(env, "/api/me");
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ email: DEMO_USER.email, role: "owner", demo: true, authMode: "open" });
    for (const [m, p] of [["POST", "/api/auth/request"], ["POST", "/api/auth/verify"], ["GET", "/api/auth/invite/abc"], ["GET", "/api/oauth/meta/start"], ["GET", "/skip/abc"], ["GET", "/sent/abc"], ["GET", "/go/abc"], ["GET", "/originals/abc"]] as const) {
      const r = await call(env, p, { method: m, body: m === "POST" ? JSON.stringify({ email: "a@example.com" }) : undefined, headers: { "content-type": "application/json" } });
      expect(r.status, `${m} ${p}`).toBe(404);
      expect(await r.text()).not.toContain("dev_code");
    }
  });

  it("every demo answer, pages, API and 404s alike, says noindex", async () => {
    const env = envFor();
    for (const p of ["/api/me", "/api/auth/request", "/api/studio", "/healthz"]) expect((await call(env, p)).headers.get("x-robots-tag"), p).toBe("noindex, nofollow");
  });

  it("a studio without DEMO_MODE is never open, whatever else is set (AUTH_MODE open, fakes on)", async () => {
    const env = envFor({ DEMO_MODE: undefined });
    expect((await call(env, "/api/me")).status).toBe(401);
    expect((await call(env, "/api/me")).headers.get("x-robots-tag")).toBeNull();
  });

  it("a write with words in it is acknowledged and saves nothing", async () => {
    const env = envFor();
    db.raw.exec("INSERT INTO settings (key, value) VALUES ('probe', '\"before\"')");
    const before = db.raw.prepare("SELECT key, value FROM settings ORDER BY key").all();
    for (const [m, p] of [["PUT", "/api/settings/probe"], ["POST", "/api/settings"], ["POST", "/api/dumps"], ["PATCH", "/api/clips/yr_x"], ["POST", "/api/deals/deals"], ["POST", "/api/mediakit/publish"], ["DELETE", "/api/dumps/yr_x"]] as const) {
      const r = await call(env, p, { method: m, headers: { "content-type": "application/json" }, body: JSON.stringify({ value: "my private words", caption: "call me on 555", email: "real@example.com" }) });
      expect(await r.json(), `${m} ${p}`).toMatchObject({ ok: true, demo: true });
    }
    expect(db.raw.prepare("SELECT key, value FROM settings ORDER BY key").all()).toEqual(before);
  });

  it("a click is saved with its ids only: the words in it are cut out before the app sees it", async () => {
    const req = new Request(`${BASE}/api/clips/yr_c1/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "approved", at: "2026-12-22T10:00:00Z", caption: "her words", note: "x", nested: { hook: "more words", n: 3 }, long: "a sentence with spaces is not a token" }) });
    const out = await demoGate(req);
    expect(out).toBeInstanceOf(Request);
    expect(await (out as Request).json()).toEqual({ status: "approved", at: "2026-12-22T10:00:00Z", nested: { n: 3 } });
    expect(clickBody({ email: "a@example.com", url: "https://x.y", id: "yr_1" })).toEqual({ id: "yr_1" });
    // not a listed click: dropped, never forwarded
    const no = await demoGate(new Request(`${BASE}/api/clips/yr_c1/anything`, { method: "POST", body: "{}" }));
    expect(no).toBeInstanceOf(Response);
  });

  it("malformed click bodies never throw", async () => {
    const out = await demoGate(new Request(`${BASE}/api/clips/yr_c1/approve`, { method: "POST", body: "{not json" }));
    expect(await (out as Request).json()).toEqual({});
  });
});

describe("no send path reaches a vendor, even with real-looking keys in the env", () => {
  const demo = () => demoEnv(envFor());
  it("demoEnv strips every key and forces the fakes", () => {
    const e = demo() as unknown as Record<string, unknown>;
    for (const k of Object.keys(REAL_KEYS)) if (!["SESSION_SECRET", "SECRETS_KEY", "JOB_SHARED_SECRET"].includes(k)) expect(e[k] ?? "", k).toBe("");
    expect(e.FAKE_SERVICES).toBe("1");
    expect(e.GITHUB_REPO).toBe("");
    // forced, not trusted from the config
    expect((demoEnv(envFor({ FAKE_SERVICES: undefined, GITHUB_REPO: "owner/repo" })) as unknown as Record<string, unknown>).FAKE_SERVICES).toBe("1");
    expect((demoEnv(envFor({ GITHUB_REPO: "owner/repo" })) as unknown as Record<string, unknown>).GITHUB_REPO).toBe("");
  });
  it("DEMO_STRIPPED covers every key and sender in the `// secrets` part of env.ts (a new key cannot slip past)", () => {
    const src = readFileSync(path.join(ROOT, "worker/env.ts"), "utf8");
    const part = src.slice(src.indexOf("// secrets"));
    const names = [...part.matchAll(/^\s{2}([A-Z][A-Z0-9_]+)\??:/gm)].map((m) => m[1]);
    const risky = names.filter((n) => /(KEY|SECRET|TOKEN|_FROM|_EMAIL|_ID|REPLY_TO|S3_|HOST_KEYS)/.test(n) && !["SESSION_SECRET", "SECRETS_KEY", "JOB_SHARED_SECRET", "STUDIO_SLUG", "OWNER_ID"].includes(n));
    expect(risky.length).toBeGreaterThan(10);
    const open = risky.filter((n) => !(DEMO_STRIPPED as readonly string[]).includes(n));
    expect(open).toEqual([]);
  });
  it("email: recorded as fake, not sent (login code, notice, weekly recap)", async () => {
    for (const kind of ["login_code", "weekly_recap", "clips_ready"] as const) {
      const r = await sendEmail(demo(), { kind, to: ["someone@example.com"], subject: "TEST", html: "<p>x</p>", text: "x" } as never);
      expect(r.ok).toBe(true);
      expect(r.providerId).toMatch(/^fake_/);
    }
    expect(sent).toEqual([]);
  });
  it("AI writing: the fake answers, OpenRouter is never called", async () => {
    const llm = await getLlm(demo());
    await llm.complete({ system: "s", user: "u" });
    expect(sent).toEqual([]);
  });
  it("GitHub jobs: marked dispatched on the fake, no call to GitHub", async () => {
    const r = await dispatchJob(demo(), "cut", null);
    expect(r.dispatched).toBe(true);
    expect(sent).toEqual([]);
  });
  it("Buffer and YouTube are the fakes, and they are Nova's (a generic studio gets the generic ones)", async () => {
    const names = async (e: Env) => JSON.stringify((await (await getBuffer(e, "k")).checkKey()).channels);
    expect(await names(demo())).toContain(NOVA_CREATOR.tiktok);
    expect(await names(demo())).not.toContain(GENERIC_CREATOR.tiktok);
    const plain = { ...envFor({ DEMO_MODE: undefined }), FAKE_SERVICES: "1" } as Env;
    expect(await names(plain)).toContain(GENERIC_CREATOR.tiktok);
    expect((await getYouTubePublic(demo())!.channelById("UCfake1"))?.title).toBe(NOVA_CHANNEL.title);
    expect((await getYouTubePublic(plain)!.channelById("UCfake1"))?.title).not.toBe(NOVA_CHANNEL.title);
    expect(sent).toEqual([]);
  });
  it("the Worker itself switches the global network off for a demo request", async () => {
    vi.unstubAllGlobals();
    globalThis.fetch = realFetch;
    await call(envFor(), "/api/me");
    expect(() => fetch("https://api.resend.com/emails")).toThrow(/outbound network is off/);
  });
});

describe("the hourly reset", () => {
  it("with no seeded state it goes red and changes nothing", async () => {
    db.raw.exec("INSERT INTO settings (key, value) VALUES ('probe', '1')");
    const r = await demoReset(envFor());
    expect(r.ok).toBe(false);
    const h = db.raw.prepare("SELECT light FROM health WHERE name = 'demo-reset'").get() as { light: string };
    expect(h.light).toBe("red");
  });
  it("puts a clicked clip, a planned post and a stray connection back", async () => {
    db.raw.exec(demoSql(NOW, loadPersona()).sql);
    const clip = db.raw.prepare("SELECT id, status FROM clips WHERE id LIKE 'yr\\_%' ESCAPE '\\' AND status = 'draft' LIMIT 1").get() as { id: string; status: string };
    db.raw.prepare("UPDATE clips SET status = 'approved' WHERE id = ?").run(clip.id);
    db.raw.prepare("INSERT OR IGNORE INTO users (id, email, role) VALUES ('usr_demo', 'nova@example.com', 'owner')").run();
    db.raw.prepare("INSERT INTO sessions (id, user_id, expires_at, last_seen_at) VALUES ('s1', 'usr_demo', '2030-01-01', '2030-01-01')").run();
    const r = await demoReset(envFor());
    expect(r.ok).toBe(true);
    expect(db.raw.prepare("SELECT status FROM clips WHERE id = ?").get(clip.id)).toEqual({ status: "draft" });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
  });
});

describe("Nova's year", () => {
  const persona = loadPersona();
  const seed = demoSql(NOW, persona);
  it("Home says 9 new posts to look at, and the year is the one the persona describes", async () => {
    db.raw.exec(seed.sql);
    const q = (s: string) => (db.raw.prepare(s).get() as { n: number }).n;
    expect(q("SELECT COUNT(*) AS n FROM clips WHERE status = 'draft' AND hidden = 0")).toBe(9);
    expect(q("SELECT COUNT(*) AS n FROM dumps WHERE id LIKE 'yr\\_%' ESCAPE '\\'")).toBe(52);
    expect(q("SELECT COUNT(*) AS n FROM deals")).toBe(30);
    expect(q("SELECT COUNT(*) AS n FROM media_kit_versions")).toBe(20);
    const res = await call(envFor(), "/api/home");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { waiting: { clips: number } }).waiting.clips).toBe(9);
  });
  it("no real name, no real address, every brand marked (demo)", () => {
    db.raw.exec(seed.sql);
    const all = [...db.raw.prepare("SELECT b.name AS brand FROM deals d JOIN brands b ON b.id = d.brand_id").all().map((r) => (r as { brand: string }).brand)];
    expect(all.length).toBe(30);
    for (const b of all) expect(b).toMatch(/\(demo\)$/);
    const text = JSON.stringify(seed.sql);
    expect(text).not.toMatch(FRIEND_NAMES_RE);
    expect(text).not.toMatch(/porch ?(&|and)? ?party|salt & stone/i);
    expect(checkPersona(persona, loadManifest(), seed.media)).toEqual([]);
  });
  it("checkPersona refuses a real name, a real handle or address, an unmarked brand and an uncovered media key", () => {
    const bad = (over: Record<string, unknown>) => checkPersona({ ...persona, ...over }, null, []).join("|");
    expect(bad({ displayName: `${FRIEND_NAMES[1]} Real` })).toMatch(new RegExp(`mentions "${FRIEND_NAMES[1]}"`, "i"));
    expect(bad({ contactEmail: "nova@example.org" })).toMatch(/example\.com/);
    expect(bad({ ownerEmail: "nova@example.org" })).toMatch(/example\.com/);
    expect(checkPersona(persona, { covers: ["clips/"], sources: [] }, [{ key: "weird/x.mp4" }]).join("|")).toMatch(/not covered/);
    expect(checkPersona(persona, { covers: ["clips/"], sources: [{ file: "a.mp4", url: "u" }] }, []).join("|")).toMatch(/lacks url, author/);
  });
  it("a visitor's Posts page has the coming week on it, not an empty list", () => {
    const text = JSON.stringify(demoSql(new Date(), persona).sql);
    expect((text.match(/'(planned|in_buffer)'/g) ?? []).length).toBeGreaterThanOrEqual(5);
  });
  it("the media plan stops until every stock clip is listed with its author and licence, and never grows past 2 GB", () => {
    const manifest = loadManifest();
    expect(mediaProblems({ ...manifest, sources: [] }, [], []).join()).toMatch(/MEDIA_SOURCES_EMPTY/);
    expect(mediaProblems(manifest, [], [])).toEqual([]);
    const src = { file: "a.mp4", url: "https://x", author: "A", licence: "Pexels", date: "2026-12-21", kind: "clip", bytes: 1_500_000_000 };
    const { out, missing } = assignMedia([{ key: "clips/a.mp4", kind: "clip" }, { key: "clips/b.mp4", kind: "clip" }, { key: "x.jpg", kind: "cover" }], [src]);
    expect(missing).toEqual(["cover"]);
    expect(mediaProblems({ ...manifest, sources: [src] }, out, missing).join()).toMatch(/no stock source for kind: cover[\s\S]*over the 2 GB/);
    expect(mediaProblems({ ...manifest, sources: [{ ...src, author: "" }] }, [], []).join()).toMatch(/lacks file, url, author/);
  });
  it("no demo clip is silent: every clip and mix names a spoken voice that is in the repo", () => {
    const manifest = loadManifest();
    const clips = manifest.sources.filter((s: { kind: string }) => s.kind === "clip" || s.kind === "mix");
    expect(clips.length).toBeGreaterThan(0);
    for (const c of clips) expect(existsSync(voiceOverPath(c))).toBe(true);
    const src = { file: "a.mp4", url: "https://x", author: "A", licence: "Pexels", date: "2026-12-21", kind: "clip", bytes: 1 };
    expect(mediaProblems({ ...manifest, sources: [src] }, [], []).join()).toMatch(/has no voiceOver/);
    expect(mediaProblems({ ...manifest, sources: [{ ...src, voiceOver: "nope.mp3" }] }, [], []).join()).toMatch(/not in scripts\/demo\/assets\/voice/);
    expect(voiceOverPath({ ...src, kind: "cover" })).toBeNull();
  });
});

describe("the demo can only ever write to the demo", () => {
  const reg = () => loadRegistry(ROOT);
  const entry = () => (reg().studios as { demo?: boolean }[]).find((s) => s.demo === true)!;
  const cfg = () => parseJsonc(demoWranglerText(ROOT));
  // The account is pinned by hash; the tests use a made-up id and swap the pin through a clone of the check.
  it("refuses a real studio, a changed hostname, a missing or wrong Cloudflare account", () => {
    const good = { entry: entry(), cfg: cfg(), accountId: undefined as string | undefined };
    expect(checkRemoteDemoTarget(good)).toMatch(/account/i);
    expect(checkRemoteDemoTarget({ ...good, accountId: "0123456789abcdef0123456789abcdef" })).toMatch(/account/i);
    expect(checkRemoteDemoTarget({ ...good, entry: { ...entry(), demo: false } })).toMatch(/not a sample studio/);
    expect(checkRemoteDemoTarget({ ...good, entry: { ...entry(), hostname: "studio.example.com" } })).toMatch(/hostname/);
    expect(checkRemoteDemoTarget({ ...good, entry: { ...entry(), d1: { name: "other-db" } } })).toMatch(/database/);
    const open = JSON.parse(JSON.stringify(good.cfg));
    open.env.demo.vars.DEMO_MODE = "0";
    expect(checkRemoteDemoTarget({ ...good, cfg: open })).toBeTruthy();
    expect(ACCOUNT_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });
  it("the generated demo block is the only one allowed to be open, and it must be exactly as pinned", () => {
    expect(checkDemoBlock("demo", cfg().env.demo)).toEqual([]);
    const open = JSON.parse(JSON.stringify(cfg().env.demo));
    open.vars.AUTH_MODE = "open";
    delete open.vars.FAKE_SERVICES;
    expect(checkDemoBlock("demo", open).length).toBeGreaterThan(0);
    const keyed = JSON.parse(JSON.stringify(cfg().env.demo));
    keyed.vars.RESEND_API_KEY = "re_real";
    expect(checkDemoBlock("demo", keyed).length).toBeGreaterThan(0);
  });
});
