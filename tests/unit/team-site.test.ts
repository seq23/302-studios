// my302studio.com/team: email-code login, plan and costs behind login, owner-only admin.
// Runs the real handler over a SQLite stand-in loaded with the real site migration.
import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { handleTeam } from "../../site/src/team/app";
import { outbox, type TeamEnv } from "../../site/src/team/mail";
import { parseSeed, removeMember } from "../../site/src/team/db";
import { renderMarkdown } from "../../site/src/team/markdown";
import { signSession } from "../../shared/emailCode";
import { sqliteD1 } from "./helpers/sqlite-d1";

const ROOT = path.resolve(__dirname, "../..");
const O1 = "owner-one@example.test";
const O2 = "owner-two@example.test";
const docs = { plan: readFileSync(path.join(ROOT, "docs/302/PLAN.md"), "utf8"), costs: readFileSync(path.join(ROOT, "docs/302/COSTS-AND-SIGNUPS.md"), "utf8") };
const SECRET = "team-session-secret-for-tests-0123456789";

let db: ReturnType<typeof sqliteD1>;
let sendThrows = false;
const sent: unknown[] = [];
const envFor = (over: Partial<TeamEnv> = {}, host = "localhost"): { env: TeamEnv; host: string } => ({
  env: { DB: db.DB, TEAM_SEED: `${O1}, ${O2}`, TEAM_SESSION_SECRET: SECRET, FAKE_SERVICES: "1", ...over },
  host,
});
type Opts = { env?: Partial<TeamEnv>; host?: string; cookie?: string; origin?: string | null; ip?: string; json?: boolean };
async function call(method: string, p: string, body: Record<string, string> | null = null, o: Opts = {}) {
  const { env, host } = envFor(o.env, o.host);
  const origin = o.origin === undefined ? `https://${host}` : o.origin;
  const headers: Record<string, string> = { "cf-connecting-ip": o.ip ?? "203.0.113.5" };
  if (origin) headers.origin = origin;
  if (o.cookie) headers.cookie = o.cookie;
  let init: RequestInit = { method, headers };
  if (body) {
    if (o.json) init = { ...init, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) };
    else init = { ...init, headers: { ...headers, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() };
  }
  return handleTeam(new Request(`https://${host}${p}`, init), env, docs);
}
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];
const lastCode = () => /(\d{6}) is your/.exec(outbox[outbox.length - 1]?.subject ?? "")?.[1] ?? "";
// host "my302studio.com" is not loopback: the fake mailer and dev_code are off, so these tests use a real-looking EMAIL binding.
const emailBinding = { send: async (m: unknown) => { if (sendThrows) throw Object.assign(new Error("x"), { code: "E_SENDER_DOMAIN_NOT_AVAILABLE" }); sent.push(m); } };

async function login(email: string): Promise<string> {
  await call("POST", "/team/request", { email });
  const r = await call("POST", "/team/verify", { email, code: lastCode() });
  expect(r.status).toBe(303);
  return cookieOf(r);
}
const audit = () => (db.raw.prepare("SELECT actor, action, target, old_role, new_role FROM team_audit ORDER BY id").all() as Record<string, string | null>[]);
const members = () => db.raw.prepare("SELECT email, role, removed_at FROM team_members ORDER BY email").all() as { email: string; role: string; removed_at: string | null }[];

beforeEach(() => {
  db = sqliteD1("../../../site/migrations");
  outbox.length = 0;
  sent.length = 0;
  sendThrows = false;
});

describe("login", () => {
  it("emails a code, logs in, and plan and costs render from the docs", async () => {
    const cookie = await login(O1);
    expect(cookie).toMatch(/^team=/);
    const plan = await call("GET", "/team/plan", null, { cookie });
    expect(plan.status).toBe(200);
    expect(await plan.text()).toContain("the approved plan");
    const costs = await call("GET", "/team/costs", null, { cookie });
    expect(costs.status).toBe(200);
    expect(await costs.text()).toContain("Cloudflare base");
    expect((await call("GET", "/team", null, { cookie })).status).toBe(303);
  });

  it("a known and an unknown email get the same answer on a real host, and no code leaks", async () => {
    const o = { host: "my302studio.com", env: { EMAIL: emailBinding } };
    const known = await call("POST", "/team/request", { email: O1 }, { ...o, json: true });
    const unknown = await call("POST", "/team/request", { email: "stranger@example.test" }, { ...o, json: true });
    expect(known.status).toBe(unknown.status);
    expect(await known.text()).toBe(await unknown.text());
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toContain("stranger");
  });

  it("dev_code appears only on localhost", async () => {
    const local = (await (await call("POST", "/team/request", { email: O1 }, { json: true })).json()) as { dev_code?: string };
    expect(local.dev_code).toMatch(/^\d{6}$/);
    const real = await call("POST", "/team/request", { email: O1 }, { json: true, host: "my302studio.com", env: { EMAIL: emailBinding } });
    expect(await real.text()).not.toMatch(/\d{6}/);
  });

  it("with no sender it says so plainly to everyone, and mints nothing", async () => {
    const o = { host: "my302studio.com", env: {} };
    const page = await (await call("GET", "/team", null, o)).text();
    expect(page).toContain("cannot send login codes yet");
    const a = await call("POST", "/team/request", { email: O1 }, { ...o, json: true });
    const b = await call("POST", "/team/request", { email: "x@example.test" }, { ...o, json: true });
    expect(a.status).toBe(503);
    expect(await a.text()).toBe(await b.text());
    expect((db.raw.prepare("SELECT COUNT(*) AS n FROM team_codes").get() as { n: number }).n).toBe(0);
  });

  it("a send that throws is refused, not a login", async () => {
    sendThrows = true;
    const r = await call("POST", "/team/request", { email: O1 }, { host: "my302studio.com", env: { EMAIL: emailBinding }, json: true });
    expect(r.status).toBe(502);
  });

  it("verify gives one message for wrong, unknown, expired and over-tried", async () => {
    await call("POST", "/team/request", { email: O1 });
    const good = lastCode();
    const bad = good === "000000" ? "111111" : "000000";
    const msgs = new Set<string>();
    const unknown = await call("POST", "/team/verify", { email: "stranger@example.test", code: bad }, { json: true });
    msgs.add(JSON.stringify(await unknown.json()));
    for (let i = 0; i < 5; i++) msgs.add(JSON.stringify(await (await call("POST", "/team/verify", { email: O1, code: bad }, { json: true })).json()));
    const locked = await call("POST", "/team/verify", { email: O1, code: good }, { json: true });
    expect(locked.status).toBe(401);
    msgs.add(JSON.stringify(await locked.json()));
    expect(msgs.size).toBe(1);
  });

  it("a code works once", async () => {
    await call("POST", "/team/request", { email: O1 });
    const code = lastCode();
    expect((await call("POST", "/team/verify", { email: O1, code })).status).toBe(303);
    expect((await call("POST", "/team/verify", { email: O1, code })).status).toBe(401);
  });

  it("limits requests per connection with the same answer for every email", async () => {
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await call("POST", "/team/request", { email: `u${i}@example.test` }, { ip: "198.51.100.9", json: true })).status;
    expect(last).toBe(429);
  });

  it("a down database is a plain-word refusal, never a login", async () => {
    const broken = { prepare() { throw new Error("D1 down"); }, batch() { throw new Error("D1 down"); } } as unknown as D1Database;
    const r = await call("POST", "/team/verify", { email: O1, code: "123456" }, { env: { DB: broken } });
    expect(r.status).toBe(503);
    expect(r.headers.get("set-cookie")).toBeNull();
    expect(await r.text()).toContain("Try again in a minute");
    expect((await call("GET", "/team/plan", null, { env: { DB: broken }, cookie: `team=${await signSession(SECRET, "abc")}` })).status).toBe(503);
  });

  it("no session secret or no database refuses everything", async () => {
    expect((await call("GET", "/team", null, { env: { TEAM_SESSION_SECRET: undefined } })).status).toBe(503);
    expect((await call("GET", "/team", null, { env: { DB: undefined } })).status).toBe(503);
  });

  it("log out ends the session on the server too", async () => {
    const cookie = await login(O1);
    const r = await call("POST", "/team/logout", {}, { cookie });
    expect(r.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await call("GET", "/team/plan", null, { cookie })).status).toBe(401);
  });

  it("a forged or unsigned cookie is a 401", async () => {
    expect((await call("GET", "/team/plan", null, { cookie: "team=deadbeef.00" })).status).toBe(401);
    expect((await call("GET", "/team/plan", null, { cookie: "team=deadbeef" })).status).toBe(401);
    expect((await call("GET", "/team/plan")).status).toBe(401);
  });
});

describe("pages behind login", () => {
  it("plan, costs and admin carry noindex, a locked CSP and no body without a session", async () => {
    for (const p of ["/team", "/team/plan", "/team/costs", "/team/admin"]) {
      const r = await call("GET", p);
      expect(r.headers.get("x-robots-tag")).toContain("noindex");
      expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(r.headers.get("content-security-policy")).not.toContain("unsafe-inline");
      if (p !== "/team") {
        expect(r.status).toBe(401);
        expect(await r.text()).not.toContain("approved plan");
      }
    }
  });

  it("markdown cannot inject script or javascript links", () => {
    const html = renderMarkdown("<script>alert(1)</script>\n\n[x](javascript:alert(1)) ![i](http://e.test/a.png)");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<img");
  });

  it("the Worker bundles the committed docs, and no copy sits under site/public", () => {
    const idx = readFileSync(path.join(ROOT, "site/src/index.ts"), "utf8");
    expect(idx).toContain('"../../docs/302/PLAN.md"');
    expect(idx).toContain('"../../docs/302/COSTS-AND-SIGNUPS.md"');
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(path.join(d, f)).isDirectory() ? walk(path.join(d, f)) : [path.join(d, f)]));
    for (const f of walk(path.join(ROOT, "site/public"))) {
      expect(f.endsWith(".md")).toBe(false);
      if (/\.(html|txt|xml|css)$/.test(f)) expect(readFileSync(f, "utf8")).not.toContain("the approved plan");
    }
    expect(readFileSync(path.join(ROOT, "site/wrangler.jsonc"), "utf8")).toMatch(/"type": "Text"/);
  });

  it("robots keeps /team out and the sitemap never lists it", () => {
    expect(readFileSync(path.join(ROOT, "site/public/robots.txt"), "utf8")).toMatch(/^Disallow: \/team$/m);
    expect(readFileSync(path.join(ROOT, "site/public/sitemap.xml"), "utf8")).not.toContain("/team");
  });

  it("the privacy page says what is kept about team members", () => {
    const t = readFileSync(path.join(ROOT, "site/public/privacy.html"), "utf8");
    expect(t).toContain("302 team sign-ins");
    expect(t).toContain("12 months");
  });

  it("no team address is in a committed site, doc or script file", () => {
    for (const f of ["site/wrangler.jsonc", "site/src/team/db.ts", "site/src/index.ts", "scripts/deploy-site.mjs", "RUNBOOK.md"]) {
      const emails = readFileSync(path.join(ROOT, f), "utf8").match(/[\w.+-]+@[\w-]+\.[a-z.]+/g) ?? [];
      for (const e of emails) expect(["login@my302studio.com", "login@mail.spryexecutiveos.com"]).toContain(e);
    }
  });
});

describe("origin check", () => {
  it("the pages send a referrer policy that lets the browser attach Origin to our own form posts (no-referrer makes Chrome send Origin: null and locks everyone out)", async () => {
    const r = await call("GET", "/team");
    expect(r.headers.get("referrer-policy")).toBe("same-origin");
  });

  it("refuses a POST with no or a foreign Origin, and changes nothing", async () => {
    const cookie = await login(O1);
    for (const origin of [null, "null", "https://evil.example"]) {
      const r = await call("POST", "/team/admin/add", { email: "new@example.test", role: "member" }, { cookie, origin });
      expect(r.status).toBe(403);
    }
    expect((await call("POST", "/team/request", { email: O1 }, { origin: "https://evil.example" })).status).toBe(403);
    expect(members().map((m) => m.email)).not.toContain("new@example.test");
  });
});

describe("admin", () => {
  it("a member is refused by the server on every admin route", async () => {
    const owner = await login(O1);
    await call("POST", "/team/admin/add", { email: "mem@example.test", role: "member" }, { cookie: owner });
    const member = await login("mem@example.test");
    expect((await call("GET", "/team/plan", null, { cookie: member })).status).toBe(200);
    const page = await call("GET", "/team/admin", null, { cookie: member });
    expect(page.status).toBe(403);
    expect(await page.text()).not.toContain("Add a teammate");
    expect((await call("GET", "/team/plan", null, { cookie: member }).then((r) => r.text()))).not.toContain('href="/team/admin"');
    const before = JSON.stringify(members());
    for (const [p, b] of [["add", { email: "x@example.test", role: "owner" }], ["role", { email: O2, role: "member" }], ["remove", { email: O2 }]] as const) {
      expect((await call("POST", `/team/admin/${p}`, b, { cookie: member })).status).toBe(403);
      expect((await call("POST", `/team/admin/${p}`, b, { cookie: member, json: true })).status).toBe(403);
    }
    expect(JSON.stringify(members())).toBe(before);
  });

  it("adds a person, tells them once, and writes one audit line", async () => {
    const cookie = await login(O1);
    const r = await call("POST", "/team/admin/add", { email: "New.Person@Example.test", role: "member" }, { cookie });
    expect(r.headers.get("location")).toBe("/team/admin?m=added");
    expect(members().find((m) => m.email === "new.person@example.test")?.role).toBe("member");
    const notices = outbox.filter((m) => m.to === "new.person@example.test");
    expect(notices).toHaveLength(1);
    expect(notices[0].text).not.toMatch(/\d{6}/);
    expect(notices[0].text).not.toMatch(/https?:\/\/\S+\?/);
    await call("POST", "/team/admin/add", { email: "new.person@example.test", role: "member" }, { cookie });
    expect(outbox.filter((m) => m.to === "new.person@example.test")).toHaveLength(1);
    expect(audit().filter((a) => a.action === "add")).toEqual([{ actor: O1, action: "add", target: "new.person@example.test", old_role: null, new_role: "member" }]);
  });

  it("removing a member ends their open session at once, and a removed address gets no code", async () => {
    const owner = await login(O1);
    await call("POST", "/team/admin/add", { email: "gone@example.test", role: "member" }, { cookie: owner });
    const gone = await login("gone@example.test");
    expect((await call("GET", "/team/plan", null, { cookie: gone })).status).toBe(200);
    expect((await call("POST", "/team/admin/remove", { email: "gone@example.test" }, { cookie: owner })).headers.get("location")).toBe("/team/admin?m=removed");
    expect((await call("GET", "/team/plan", null, { cookie: gone })).status).toBe(401);
    expect(members().find((m) => m.email === "gone@example.test")?.removed_at).toBeTruthy();
    const n = outbox.length;
    await call("POST", "/team/request", { email: "gone@example.test" });
    expect(outbox.length).toBe(n);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM team_sessions WHERE email = 'gone@example.test'").get()).toEqual({ n: 0 });
    expect(audit().filter((a) => a.action === "remove")).toHaveLength(1);
  });

  it("a removed member's session is dead even if the session row was never deleted (the join checks it)", async () => {
    const owner = await login(O1);
    await call("POST", "/team/admin/add", { email: "ghost@example.test", role: "member" }, { cookie: owner });
    const ghost = await login("ghost@example.test");
    db.raw.prepare("UPDATE team_members SET removed_at = '2026-01-01T00:00:00.000Z' WHERE email = ?").run("ghost@example.test");
    expect((db.raw.prepare("SELECT COUNT(*) AS n FROM team_sessions WHERE email = ?").get("ghost@example.test") as { n: number }).n).toBe(1);
    expect((await call("GET", "/team/plan", null, { cookie: ghost })).status).toBe(401);
  });

  it("a code minted before removal does not log them in", async () => {
    const owner = await login(O1);
    await call("POST", "/team/admin/add", { email: "late@example.test", role: "member" }, { cookie: owner });
    await call("POST", "/team/request", { email: "late@example.test" });
    const code = lastCode();
    await call("POST", "/team/admin/remove", { email: "late@example.test" }, { cookie: owner });
    const r = await call("POST", "/team/verify", { email: "late@example.test", code });
    expect(r.status).toBe(401);
    expect(r.headers.get("set-cookie")).toBeNull();
  });

  it("the last owner can never be removed or demoted: by form, by JSON, or straight in SQL", async () => {
    const cookie = await login(O1);
    expect((await call("POST", "/team/admin/remove", { email: O2 }, { cookie })).headers.get("location")).toBe("/team/admin?m=removed");
    for (const [p, b] of [["remove", { email: O1 }], ["role", { email: O1, role: "member" }]] as const) {
      const r = await call("POST", `/team/admin/${p}`, b, { cookie, json: true });
      expect(r.status).toBe(409);
    }
    expect(() => db.raw.exec(`UPDATE team_members SET removed_at = 'now' WHERE email = '${O1}'`)).toThrow();
    expect(() => db.raw.exec(`UPDATE team_members SET role = 'member' WHERE email = '${O1}'`)).toThrow();
    expect(() => db.raw.exec(`DELETE FROM team_members WHERE email = '${O1}'`)).toThrow();
    expect(members().filter((m) => m.role === "owner" && !m.removed_at)).toHaveLength(1);
  });

  it("two owners removing each other at once leaves one (the SQL guard, not the page)", async () => {
    await call("POST", "/team/request", { email: O1 }); // seeds both
    const rs = await Promise.all([removeMember(db.DB, O1, O2), removeMember(db.DB, O2, O1)]);
    expect([...rs].sort()).toEqual(["done", "last_owner"]);
    expect(members().filter((m) => m.role === "owner" && !m.removed_at)).toHaveLength(1);
  });

  it("changes a role with one audit line, and refuses a bad role", async () => {
    const cookie = await login(O1);
    await call("POST", "/team/admin/add", { email: "m@example.test", role: "member" }, { cookie });
    await call("POST", "/team/admin/role", { email: "m@example.test", role: "owner" }, { cookie });
    expect(members().find((m) => m.email === "m@example.test")?.role).toBe("owner");
    expect(audit().filter((a) => a.action === "role")).toEqual([{ actor: O1, action: "role", target: "m@example.test", old_role: "member", new_role: "owner" }]);
    expect((await call("POST", "/team/admin/role", { email: "m@example.test", role: "root" }, { cookie, json: true })).status).toBe(400);
    expect((await call("POST", "/team/admin/add", { email: "not-an-email", role: "member" }, { cookie, json: true })).status).toBe(400);
  });

  it("holds the team at 25", async () => {
    const cookie = await login(O1);
    for (let i = 0; i < 23; i++) expect((await call("POST", "/team/admin/add", { email: `p${i}@example.test`, role: "member" }, { cookie, json: true })).status).toBe(200);
    expect(members().filter((m) => !m.removed_at)).toHaveLength(25);
    const r = await call("POST", "/team/admin/add", { email: "p99@example.test", role: "member" }, { cookie, json: true });
    expect(r.status).toBe(409);
    expect(members().filter((m) => !m.removed_at)).toHaveLength(25);
  });

  it("audit has one row per change, one per login, and never a code", async () => {
    const cookie = await login(O1);
    await call("POST", "/team/admin/add", { email: "z@example.test", role: "member" }, { cookie });
    const rows = audit();
    expect(rows.map((r) => r.action)).toEqual(["seed", "seed", "login", "add"]);
    expect(JSON.stringify(rows)).not.toMatch(/\d{6}/);
    expect(JSON.stringify(db.raw.prepare("SELECT * FROM team_audit").all())).not.toContain(lastCode() || "no-code-here");
  });

  it("admin page shows members, a disabled remove for the only owner, and escapes emails", async () => {
    const cookie = await login(O1);
    await call("POST", "/team/admin/remove", { email: O2 }, { cookie });
    const t = await (await call("GET", "/team/admin", null, { cookie })).text();
    expect(t).toContain("Add a teammate");
    expect(t).toContain("A team needs at least one owner.");
    expect(t).not.toMatch(/<script/i);
    const evil = '"><img src=x>@example.test';
    db.raw.prepare("INSERT INTO team_members (email, role, added_by) VALUES (?, 'member', 'seed')").run(evil);
    const t2 = await (await call("GET", "/team/admin", null, { cookie })).text();
    expect(t2).not.toContain("<img src=x>");
  });
});

describe("seed", () => {
  it("seeds only an empty team, never re-adds or overwrites after that", async () => {
    const cookie = await login(O1);
    await call("POST", "/team/admin/remove", { email: O2 }, { cookie });
    db.raw.prepare("UPDATE team_members SET role='member' WHERE email=?").run(O2); // removed row stays removed
    await call("POST", "/team/request", { email: O1 }, { env: { TEAM_SEED: `${O1},${O2},third@example.test` } });
    const m = members();
    expect(m.find((x) => x.email === O2)?.removed_at).toBeTruthy();
    expect(m.find((x) => x.email === "third@example.test")).toBeUndefined();
    expect(audit().filter((a) => a.action === "seed")).toHaveLength(2);
  });

  it("an empty or bad seed adds nobody, so nobody can log in", async () => {
    expect(parseSeed(undefined)).toEqual([]);
    expect(parseSeed("not-an-email, ,")).toEqual([]);
    const r = await call("POST", "/team/request", { email: O1 }, { env: { TEAM_SEED: "" }, json: true });
    expect(r.status).toBe(200);
    expect(outbox).toHaveLength(0);
  });
});
