// The post-deploy form proofs' signed-in sessions (site/src/team/testHarness.ts, worker/lib/testSession.ts). Every
// test here is about what such a session must NOT reach: real people, real studios, and costly studio routes.
import { beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { Env, Vars } from "@worker/env";
import { team } from "@worker/routes/team";
import { pausedGate } from "@worker/lib/studioState";
import { testSessionGate } from "@worker/lib/testSession";
import { userFromRequest } from "@worker/lib/auth";
import { handleTeam } from "../../site/src/team/app";
import { outbox, type TeamEnv } from "../../site/src/team/mail";
import { STUDIOS, type StudioEntry } from "../../site/src/team/studios";
import { teamSign } from "../../shared/teamSign";
import { isTestIdentity, isTestStudio, testAddress } from "../../shared/testIdentity";
import { sqliteD1 } from "./helpers/sqlite-d1";

const O1 = "owner-one@example.test";
const M1 = "member-one@example.test";
// Stands in for the developer inbox (a deploy-time secret, DEVELOPER_EMAIL).
const HER = "dev@example.test";
const TEST_OWNER = testAddress(HER, "owner");
const TEST_MEMBER = testAddress(HER, "member");
const HARNESS = "test-harness-key-for-tests-0123456789abcdef";
const KEY = "team-admin-key-for-tests-0123456789abcdef";
const SECRET = "team-session-secret-for-tests-0123456789";
const docs = { plan: "# Plan", costs: "# Costs" };
const CLIENT: StudioEntry = { slug: "acme", name: "Acme Studio", url: "https://acme.my302studio.com", demo: false };

let site: ReturnType<typeof sqliteD1>;
let studioDb: ReturnType<typeof sqliteD1>;
let studioEnv: Env;
let studioCalls: string[] = [];

const studioApp = new Hono<{ Bindings: Env; Variables: Vars }>();
studioApp.use("*", pausedGate);
studioApp.use("*", testSessionGate);
studioApp.route("/api/team", team);
studioApp.all("/api/*", (c) => c.json({ reached: true }));
const fetcher = async (url: string, init: RequestInit) => {
  studioCalls.push(url);
  return studioApp.request(url, init, studioEnv);
};

const env = (over: Partial<TeamEnv> = {}): TeamEnv => ({ DB: site.DB, TEAM_SEED: O1, TEAM_SESSION_SECRET: SECRET, FAKE_SERVICES: "1", TEAM_ADMIN_KEY: KEY, TEST_HARNESS_KEY: HARNESS, DEVELOPER_EMAIL: HER, ...over });

function handover(slug: string, name: string, owner: string) {
  site.raw
    .prepare("INSERT INTO team_handovers (slug, name, name_key, owner_email, request_id, status, created_by) VALUES (?, ?, ?, ?, ?, 'invited', ?)")
    .run(slug, name, name.toLowerCase(), owner, `request-${slug}-0000000000`, O1);
}

beforeEach(async () => {
  outbox.length = 0;
  studioCalls = [];
  site = sqliteD1("../../../site/migrations");
  studioDb = sqliteD1();
  studioEnv = { DB: studioDb.DB, TEAM_ADMIN_KEY: KEY, SESSION_SECRET: SECRET, APP_NAME: "TEST Studio Hand-over", OWNER_EMAIL: HER, DEVELOPER_EMAIL: HER, STUDIO_SLUG: "studio2" } as unknown as Env;
  STUDIOS.splice(0, STUDIOS.length, CLIENT, { slug: "demo", name: "Sample", url: "https://demo.my302studio.com", demo: true });
  handover("studio2", "TEST Studio Hand-over", HER);
  handover("studio3", "Real Client Studio", "client@example.test");
  handover("studio4", "TEST Lookalike", "client@example.test");
  handover("studio5", "My Real Studio", HER);
  await call("POST", "/team/request", { email: O1 }); // seeds the team with its one real owner
  outbox.length = 0;
});

async function signed(method: string, p: string, key = HARNESS, over: Partial<TeamEnv> = {}, now = Date.now()) {
  const headers = await teamSign(key, method, p, now);
  return handleTeam(new Request(`https://localhost${p}`, { method, headers }), env(over), docs, fetcher);
}
async function mint(role: "owner" | "member"): Promise<string> {
  const r = await signed("POST", `/team/test/session?role=${role}`);
  return ((await r.json()) as { cookie: string }).cookie;
}
async function call(method: string, p: string, body: Record<string, string> | null = null, cookie = "") {
  const headers: Record<string, string> = { origin: "https://localhost", "cf-connecting-ip": "203.0.113.5" };
  if (cookie) headers.cookie = cookie;
  const init: RequestInit = body ? { method, headers: { ...headers, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() } : { method, headers };
  return handleTeam(new Request(`https://localhost${p}`, init), env(), docs, fetcher);
}
async function login(email: string): Promise<string> {
  await call("POST", "/team/request", { email });
  const code = /\b(\d{6})\b/.exec(outbox.at(-1)!.text)![1];
  const r = await call("POST", "/team/verify", { email, code });
  return (r.headers.get("set-cookie") ?? "").split(";")[0]!;
}
const members = () => site.raw.prepare("SELECT email, role FROM team_members WHERE removed_at IS NULL ORDER BY email").all() as { email: string; role: string }[];

describe("who counts as TEST", () => {
  it("only a +test- address of her inbox, and only a TEST-named studio she owns", () => {
    expect([TEST_OWNER, TEST_MEMBER]).toEqual(["dev+test-owner@example.test", "dev+test-member@example.test"]);
    expect(isTestIdentity(TEST_OWNER, HER) && isTestIdentity(TEST_MEMBER, HER)).toBe(true);
    for (const e of [HER, "dev+other@example.test", "dev+test-x@example.test.evil.test", "x+test-owner@example.test", "devx+test-a@example.test", "dev+test-owner@other.test"]) expect(isTestIdentity(e, HER), e).toBe(false);
    expect(isTestStudio("TEST Brand", HER, HER)).toBe(true);
    expect(isTestStudio("TEST Brand", "client@example.test", HER)).toBe(false);
    // No inbox set: nothing is TEST.
    expect(testAddress(undefined, "owner") || testAddress("", "member")).toBe("");
    expect(isTestIdentity(TEST_OWNER, undefined) || isTestStudio("TEST Brand", HER, undefined)).toBe(false);
    expect(isTestStudio("Brand", HER, HER)).toBe(false);
    expect(isTestStudio("TESTIMONY Studio", HER, HER)).toBe(false);
  });
});

describe("minting a session", () => {
  it("is a 404 with no key on the site, a wrong key, an old signature or no signature, and mints nothing", async () => {
    expect((await signed("POST", "/team/test/session?role=owner", HARNESS, { TEST_HARNESS_KEY: undefined })).status).toBe(404);
    expect((await signed("POST", "/team/test/session?role=owner", KEY)).status).toBe(404);
    expect((await signed("POST", "/team/test/session?role=owner", HARNESS, {}, Date.now() - 10 * 60_000)).status).toBe(404);
    expect((await call("POST", "/team/test/session?role=owner", {})).status).toBe(404);
    // No inbox set on the site: no harness.
    expect((await signed("POST", "/team/test/session?role=owner", HARNESS, { DEVELOPER_EMAIL: undefined })).status).toBe(404);
    expect(site.raw.prepare("SELECT COUNT(*) AS n FROM team_test_sessions").get()).toEqual({ n: 0 });
  });
  it("gives only the two fixed TEST identities, whatever the caller asks for, for 15 minutes", async () => {
    const r = await signed("POST", `/team/test/session?role=owner&email=${encodeURIComponent(O1)}`);
    const got = (await r.json()) as { email: string; expiresAt: string };
    expect(got.email).toBe(TEST_OWNER);
    expect(Date.parse(got.expiresAt) - Date.now()).toBeLessThanOrEqual(15 * 60_000);
    expect(((await (await signed("POST", "/team/test/session?role=root")).json()) as { role: string }).role).toBe("member");
  });
  it("stops working when it expires", async () => {
    const c = await mint("member");
    expect((await call("GET", "/team/plan", null, c)).status).toBe(200);
    site.raw.exec("UPDATE team_test_sessions SET expires_at = '2026-01-01T00:00:00.000Z'");
    expect((await call("GET", "/team/plan", null, c)).status).toBe(401);
  });
  it("ends at logout", async () => {
    const c = await mint("member");
    await call("POST", "/team/logout", {}, c);
    expect((await call("GET", "/team/plan", null, c)).status).toBe(401);
  });
  it("cannot be written for a real address even straight into the table", () => {
    expect(() => site.raw.exec(`INSERT INTO team_test_sessions (id_hash, email, role, expires_at) VALUES ('x', '${HER}', 'owner', '2999-01-01')`)).toThrow();
  });
});

describe("a TEST session on the team site", () => {
  it("cannot touch a real person: add, role and remove are refused and nothing changes", async () => {
    const c = await mint("owner");
    const before = members();
    for (const [p, body] of [
      ["/team/admin/add", { email: M1, role: "member" }],
      ["/team/admin/add", { email: HER, role: "owner" }],
      ["/team/admin/role", { email: O1, role: "member" }],
      ["/team/admin/remove", { email: O1 }],
    ] as const) {
      expect((await call("POST", p, body, c)).status, p).toBe(403);
    }
    expect(members()).toEqual(before);
    expect((await call("GET", "/team/admin", null, c)).status).toBe(403);
  });
  it("can add, promote and remove the TEST member", async () => {
    const c = await mint("owner");
    expect((await call("POST", "/team/admin/add", { email: TEST_MEMBER, role: "member" }, c)).status).toBe(303);
    expect((await call("POST", "/team/admin/role", { email: TEST_MEMBER, role: "owner" }, c)).status).toBe(303);
    expect(members().find((m) => m.email === TEST_MEMBER)?.role).toBe("owner");
    await call("POST", "/team/admin/remove", { email: TEST_MEMBER }, c);
    expect(members().some((m) => m.email === TEST_MEMBER)).toBe(false);
    expect(outbox.every((m) => m.to !== TEST_MEMBER || m.subject.startsWith("TEST: "))).toBe(true);
    expect(outbox.some((m) => m.to === TEST_MEMBER)).toBe(true);
  });
  it("never counts as the other owner: the last real owner cannot be removed or demoted", async () => {
    const c = await mint("owner");
    await call("POST", "/team/admin/add", { email: TEST_MEMBER, role: "owner" }, c);
    const o = await login(O1);
    await call("POST", "/team/admin/remove", { email: O1 }, o);
    await call("POST", "/team/admin/role", { email: O1, role: "member" }, o);
    expect(members().find((m) => m.email === O1)?.role).toBe("owner");
  });
  it("stays fenced when the TEST identity signs in with an emailed code instead", async () => {
    const c = await mint("owner");
    await call("POST", "/team/admin/add", { email: TEST_MEMBER, role: "owner" }, c);
    const viaCode = await login(TEST_MEMBER);
    expect((await call("GET", "/team/plan", null, viaCode)).status).toBe(200);
    expect((await call("POST", "/team/admin/add", { email: M1, role: "member" }, viaCode)).status).toBe(403);
    const row = site.raw.prepare("SELECT expires_at FROM team_sessions WHERE email = ?").get(TEST_MEMBER) as { expires_at: string };
    expect(Date.parse(row.expires_at) - Date.now()).toBeLessThanOrEqual(15 * 60_000);
  });
  it("acts only on a TEST studio, and only with the allowed actions", async () => {
    const c = await mint("owner");
    for (const slug of ["studio3", "studio4", "studio5", "acme", "demo"]) {
      expect((await call("POST", "/team/studios/act", { slug, action: "pause" }, c)).status, slug).toBe(403);
      expect((await call("POST", "/team/studios/brand", { slug, name: "TEST Renamed", accent_text: "#2255aa" }, c)).status, slug).toBe(403);
    }
    expect(studioCalls).toEqual([]);
    expect((await call("POST", "/team/studios/act", { slug: "studio2", action: "reset", confirm: "studio2" }, c)).status).toBe(403);
    expect((await call("POST", "/team/studios/brand", { slug: "studio2", name: "Real Name Now" }, c)).status).toBe(403);
    expect((await call("POST", "/team/studios/act", { slug: "studio2", action: "pause" }, c)).status).not.toBe(403);
  });
  it("is deny by default: exports, sign-ups, tester codes and retry are refused", async () => {
    const c = await mint("owner");
    for (const p of ["/team/studios/export?slug=studio3", "/team/studios/file?slug=studio3&key=a", "/team/costs", "/team/new/logo?slug=studio3"]) expect((await call("GET", p, null, c)).status, p).toBe(403);
    for (const p of ["/team/signups/done", "/team/testers/code", "/team/new/retry"]) expect((await call("POST", p, { slug: "studio2" }, c)).status, p).toBe(403);
  });
  it("sees only TEST studios on the studios page", async () => {
    const page = await (await call("GET", "/team/studios", null, await mint("owner"))).text();
    expect(page).toContain("TEST Studio Hand-over");
    for (const hidden of ["Real Client Studio", "TEST Lookalike", "My Real Studio", "Acme Studio", "client@example.test"]) expect(page, hidden).not.toContain(hidden);
  });
  it("can hand over only the one proof studio, to a TEST address", async () => {
    const c = await mint("owner");
    const post = async (name: string, email: string) => {
      const f = new FormData();
      f.set("name", name);
      f.set("email", email);
      f.set("request_id", "test-form-proof-v1");
      // A real upload carries its length; readForm refuses one that does not.
      const encoded = new Response(f);
      const body = new Uint8Array(await encoded.arrayBuffer());
      const headers = { origin: "https://localhost", cookie: c, "content-type": encoded.headers.get("content-type")!, "content-length": String(body.length) };
      return handleTeam(new Request("https://localhost/team/new", { method: "POST", headers, body }), env(), docs, fetcher);
    };
    expect((await post("Real Person Studio", TEST_OWNER)).status).toBe(403);
    expect((await post("TEST Form Proof", "client@example.test")).status).toBe(403);
    expect((await post("TEST Form Proof", HER)).status).toBe(403);
    expect((await post("TEST Form Proof", TEST_OWNER)).status).toBe(303);
    expect(site.raw.prepare("SELECT owner_email FROM team_handovers WHERE name = 'TEST Form Proof'").get()).toEqual({ owner_email: TEST_OWNER });
  });
});

describe("the other signed test routes", () => {
  it("lists only TEST studios", async () => {
    const got = (await (await signed("GET", "/team/test/studios")).json()) as { studios: { slug: string }[] };
    expect(got.studios.map((s) => s.slug)).toEqual(["studio2"]);
  });
  it("mints a sign-in code only for the TEST member, and only once it is on the team", async () => {
    expect((await signed("POST", "/team/test/code")).status).toBe(409);
    await call("POST", "/team/admin/add", { email: TEST_MEMBER, role: "member" }, await mint("owner"));
    const got = (await (await signed("POST", `/team/test/code?email=${encodeURIComponent(O1)}`)).json()) as { email: string; code: string };
    expect(got.email).toBe(TEST_MEMBER);
    expect((await call("POST", "/team/verify", { email: TEST_MEMBER, code: got.code })).headers.get("set-cookie")).toBeTruthy();
  });
  it("asks only a TEST studio for a studio session", async () => {
    for (const slug of ["studio3", "studio4", "studio5", "acme", "demo", ""]) expect((await signed("POST", `/team/test/studio-session?slug=${slug}`)).status, slug).toBe(403);
    expect(studioCalls).toEqual([]);
    const r = await signed("POST", "/team/test/studio-session?slug=studio2");
    expect(r.status).toBe(200);
    expect(studioCalls).toEqual(["https://studio2.my302studio.com/api/team/test-session"]);
  });
});

describe("DEVELOPER_EMAIL unset or changed while a TEST session is live", () => {
  it("signs the minted session and the emailed-code TEST session out, never unfenced", async () => {
    const minted = await mint("owner");
    await call("POST", "/team/admin/add", { email: TEST_MEMBER, role: "owner" }, minted);
    const viaCode = await login(TEST_MEMBER);
    for (const inbox of [undefined, "", "someone.else@example.test"]) {
      const closed = { ...env(), DEVELOPER_EMAIL: inbox };
      for (const cookie of [minted, viaCode]) {
        const plan = await handleTeam(new Request("https://localhost/team/plan", { headers: { cookie } }), closed, docs, fetcher);
        expect(plan.status, String(inbox)).not.toBe(200);
        const add = await handleTeam(new Request("https://localhost/team/admin/add", { method: "POST", headers: { cookie, origin: "https://localhost", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ email: M1, role: "member" }).toString() }), closed, docs, fetcher);
        expect(add.status, String(inbox)).not.toBe(200);
      }
    }
    expect(members().map((m) => m.email)).not.toContain(M1);
    // Put back, the same sessions work again and are still fenced.
    for (const cookie of [minted, viaCode]) expect((await call("GET", "/team/plan", null, cookie)).status).toBe(200);
  });
});

describe("the studio side", () => {
  const ask = async () => studioApp.request("https://studio2/api/team/test-session", { method: "POST", headers: await teamSign(KEY, "POST", "/api/team/test-session") }, studioEnv);
  const sessions = () => (studioDb.raw.prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number }).n;

  it("gives a 15-minute owner session on a TEST studio that the studio accepts", async () => {
    const got = (await (await ask()).json()) as { cookie: string; expiresAt: string };
    expect(Date.parse(got.expiresAt) - Date.now()).toBeLessThanOrEqual(15 * 60_000);
    const app = new Hono<{ Bindings: Env; Variables: Vars }>();
    app.get("/who", async (c) => c.json(await userFromRequest(c)));
    const who = (await (await app.request("https://studio2/who", { headers: { cookie: got.cookie } }, studioEnv)).json()) as { role: string; email: string } | null;
    expect(who).toMatchObject({ role: "owner", email: HER });
  });
  it("refuses a real studio, a real owner and the demo, and writes no session", async () => {
    for (const over of [{ APP_NAME: "Real Client Studio" }, { OWNER_EMAIL: "client@example.test" }, { STUDIO_SLUG: "demo" }]) {
      studioEnv = { ...studioEnv, APP_NAME: "TEST Studio Hand-over", OWNER_EMAIL: HER, STUDIO_SLUG: "studio2", ...over } as Env;
      expect((await ask()).status, JSON.stringify(over)).toBe(409);
    }
    expect(sessions()).toBe(0);
  });
  it("signs an unclaimed TEST studio in as the developer, and leaves it unclaimed", async () => {
    studioEnv = { ...studioEnv, APP_NAME: "TEST Studio Hand-over", OWNER_EMAIL: "", STUDIO_SLUG: "studio2" } as Env;
    const r = await ask();
    expect(r.status).toBe(200);
    const owner = studioDb.raw.prepare("SELECT value FROM settings WHERE key = 'owner_email'").get() as { value: string } | undefined;
    expect(owner?.value ?? null).toBeNull();
    studioEnv = { ...studioEnv, APP_NAME: "Real Client Studio" } as Env;
    expect((await ask()).status).toBe(409);
  });
  it("is a 404 without the team signature", async () => {
    expect((await studioApp.request("https://studio2/api/team/test-session", { method: "POST" }, studioEnv)).status).toBe(404);
    expect(sessions()).toBe(0);
  });
  it("closes a live session when DEVELOPER_EMAIL is unset or changed, or the studio stops being TEST", async () => {
    const { cookie } = (await (await ask()).json()) as { cookie: string };
    const read = async (over: Partial<Env>) => (await studioApp.request("https://studio2/api/setup", { headers: { cookie } }, { ...studioEnv, ...over } as Env)).status;
    expect(await read({})).toBe(200);
    for (const over of [{ DEVELOPER_EMAIL: undefined }, { DEVELOPER_EMAIL: "someone.else@example.test" }, { APP_NAME: "Real Client Studio" }]) {
      expect(await read(over as Partial<Env>), JSON.stringify(over)).toBe(403);
    }
  });
  it("fences that session to the setup and connection forms", async () => {
    const { cookie } = (await (await ask()).json()) as { cookie: string };
    const go = async (method: string, p: string) => (await studioApp.request(`https://studio2${p}`, { method, headers: { cookie } }, studioEnv)).status;
    for (const p of ["/api/setup/buffer/test", "/api/setup/buffer/save", "/api/setup/buffer/remove", "/api/connections/buffer/key"]) expect(await go("POST", p), p).toBe(200);
    for (const p of ["/api/setup", "/api/connections", "/api/me"]) expect(await go("GET", p), p).toBe(200);
    for (const p of ["/api/setup/brief/retry", "/api/posts", "/api/dumps", "/api/settings", "/api/setup/buffer/test/extra"]) expect(await go("POST", p), p).toBe(403);
    for (const p of ["/api/export", "/api/home", "/api/clips"]) expect(await go("GET", p), p).toBe(403);
    expect(await go("DELETE", "/api/connections/buffer")).toBe(403);
  });
});
