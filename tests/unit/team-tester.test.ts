// Founding testers on the team Studios page: a "Founding tester" box and a "free until" day on /team/new and in Edit brand,
// shown as one line on that studio's card. Team-only: the signed registry a deploy reads never carries it, and nothing is
// charged or sent. The site handler runs over the real site migrations; GitHub is a fake fetcher.
import { beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { handleTeam } from "../../site/src/team/app";
import { addMonths, checkForm, cleanTester, editBrand, handleRegistry, realDay, todayChicago } from "../../site/src/team/handover";
import { testerLine } from "../../site/src/team/views";
import { outbox, type TeamEnv } from "../../site/src/team/mail";
import { STUDIOS } from "../../site/src/team/studios";
// @ts-expect-error plain .mjs, no types
import { signHeaders } from "../../scripts/lib/private-registry.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1";

const ROOT = path.resolve(__dirname, "../..");
const O1 = "owner-one@example.test";
const KEY = "team-admin-key-for-tests-0123456789abcdef";
const SECRET = "team-session-secret-for-tests-0123456789";
const D1ID = "11111111-2222-3333-4444-555555555555";
const docs = { plan: "# Plan", costs: "# Costs" };

let site: ReturnType<typeof sqliteD1>;
let dispatches: string[];
const gh = async (url: string) => {
  dispatches.push(url);
  return new Response(null, { status: 204 });
};
const env = () => ({ DB: site.DB, TEAM_SEED: O1, TEAM_SESSION_SECRET: SECRET, FAKE_SERVICES: "1", TEAM_ADMIN_KEY: KEY, PROVISION_DISPATCH_TOKEN: "gh-token-for-tests" }) as TeamEnv;

beforeEach(() => {
  outbox.length = 0;
  dispatches = [];
  site = sqliteD1("../../../site/migrations");
  STUDIOS.splice(0, STUDIOS.length, { slug: "demo", name: "Sample", url: "https://demo.my302studio.com", demo: true });
});

async function team(method: string, p: string, init: { form?: Record<string, string>; multi?: FormData; cookie?: string } = {}) {
  const headers: Record<string, string> = { origin: "https://localhost", "cf-connecting-ip": "203.0.113.5" };
  if (init.cookie) headers.cookie = init.cookie;
  let body: BodyInit | undefined;
  if (init.form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(init.form).toString();
  } else if (init.multi) {
    const packed = new Response(init.multi);
    headers["content-type"] = packed.headers.get("content-type")!;
    const buf = new Uint8Array(await packed.arrayBuffer());
    headers["content-length"] = String(buf.length);
    body = buf;
  }
  return handleTeam(new Request(`https://localhost${p}`, { method, headers, body }), env(), docs, gh as never);
}
async function login(): Promise<string> {
  await team("POST", "/team/request", { form: { email: O1 } });
  const code = /\b(\d{6})\b/.exec(outbox.at(-1)!.text)![1];
  const r = await team("POST", "/team/verify", { form: { email: O1, code } });
  outbox.length = 0;
  return (r.headers.get("set-cookie") ?? "").split(";")[0];
}
let n = 0;
const newForm = (o: { name?: string; tester?: string; until?: string } = {}) => {
  const fd = new FormData();
  fd.set("name", o.name ?? `Tester Studio ${++n}`);
  fd.set("email", `client${n}@example.test`);
  fd.set("request_id", `req-00000000000${String(n).padStart(5, "0")}`);
  if (o.tester !== undefined) fd.set("founding_tester", o.tester);
  if (o.until !== undefined) fd.set("free_until", o.until);
  return fd;
};
const rows = () => site.raw.prepare("SELECT * FROM team_handovers ORDER BY slug").all() as Record<string, unknown>[];
const until = (slug: string) => (site.raw.prepare("SELECT tester_free_until AS u FROM team_handovers WHERE slug = ?").get(slug) as { u: string | null }).u;
const today = () => todayChicago();
const plus = (months: number) => addMonths(today(), months);
const addDays = (day: string, d: number) => new Date(Date.parse(`${day}T00:00:00Z`) + d * 86400000).toISOString().slice(0, 10);
const goLive = (slug: string) => site.raw.prepare("UPDATE team_handovers SET status = 'live', d1_id = ? WHERE slug = ?").run(D1ID, slug);

describe("the days", () => {
  it("three months on, ending on the last day of a short month (never spilling into the next)", () => {
    expect(addMonths("2026-12-22", 3)).toBe("2027-03-22");
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
    expect(addMonths("2027-11-30", 3)).toBe("2028-02-29");
    expect(addMonths("2026-12-31", 2)).toBe("2027-02-28");
    expect(addMonths("2026-10-31", 3)).toBe("2027-01-31");
  });
  it("a real calendar day only", () => {
    expect(realDay("2027-02-28")).toBe("2027-02-28");
    for (const bad of ["2027-02-30", "2027-2-3", "2027-03-22T00:00:00Z", "", "soon", null, 20270322, undefined]) expect(realDay(bad), String(bad)).toBeNull();
  });
  it("today is the Central day: late evening there is already tomorrow in UTC", () => {
    expect(todayChicago(Date.UTC(2027, 0, 1, 3, 0))).toBe("2026-12-31");
    expect(todayChicago(Date.UTC(2027, 0, 1, 7, 0))).toBe("2027-01-01");
    expect(todayChicago(Date.UTC(2027, 6, 1, 4, 30))).toBe("2027-06-30");
  });
});

describe("what the form fields mean", () => {
  const T = "2026-12-22";
  it("only the exact word yes makes a tester; a forged or half-sent flag does not", () => {
    for (const f of [undefined, "", "no", "on", "true", "YES", "1", true, ["yes"]]) expect(cleanTester(f, "2027-01-05", T), String(f)).toEqual({ ok: true, until: null });
    expect(cleanTester("yes", "2027-01-05", T)).toEqual({ ok: true, until: "2027-01-05" });
  });
  it("a tester with no day gets three months from today", () => {
    expect(cleanTester("yes", "", T)).toEqual({ ok: true, until: "2027-03-22" });
    expect(cleanTester("yes", undefined, T)).toEqual({ ok: true, until: "2027-03-22" });
    expect(cleanTester("yes", "   ", T)).toEqual({ ok: true, until: "2027-03-22" });
  });
  it("edges: today is fine, yesterday is not, a year out is fine, a day past a year is not, an unreal day is not", () => {
    expect(cleanTester("yes", "2026-12-22", T)).toEqual({ ok: true, until: "2026-12-22" });
    expect(cleanTester("yes", "2026-12-21", T)).toMatchObject({ ok: false, code: "past_free_until" });
    expect(cleanTester("yes", "2027-12-22", T)).toEqual({ ok: true, until: "2027-12-22" });
    expect(cleanTester("yes", "2027-12-23", T)).toMatchObject({ ok: false, code: "far_free_until" });
    expect(cleanTester("yes", "2207-01-01", T)).toMatchObject({ ok: false, code: "far_free_until" });
    expect(cleanTester("yes", "2027-02-30", T)).toMatchObject({ ok: false, code: "bad_free_until" });
    expect(cleanTester("yes", "soon", T)).toMatchObject({ ok: false, code: "bad_free_until" });
  });
  it("the day already saved stays valid even after it has passed (renaming an ended tester must not fail)", () => {
    expect(cleanTester("yes", "2026-10-01", T, "2026-10-01")).toEqual({ ok: true, until: "2026-10-01" });
    expect(cleanTester("yes", "2026-10-02", T, "2026-10-01")).toMatchObject({ ok: false });
  });
  it("checkForm carries the day, and a bad day stops the form before anything is stored", () => {
    const base = { name: "Tester Studio", email: "a@example.test", requestId: "req-0000000000000001", logo: null, today: T };
    expect(checkForm({ ...base, tester: "yes", freeUntil: "" })).toMatchObject({ ok: true, testerUntil: "2027-03-22" });
    expect(checkForm({ ...base })).toMatchObject({ ok: true, testerUntil: null });
    expect(checkForm({ ...base, tester: "yes", freeUntil: "2020-01-01" })).toMatchObject({ ok: false, code: "past_free_until" });
  });
});

describe("/team/new", () => {
  it("shows the box and the day, empty, to a signed-in member", async () => {
    const t = await (await team("GET", "/team/new", { cookie: await login() })).text();
    expect(t).toContain('name="founding_tester"');
    expect(t).toContain('name="free_until" type="date"');
    expect(t).not.toMatch(/name="founding_tester"[^>]*checked/);
  });
  it("a tester with no day is saved with three months from today", async () => {
    const cookie = await login();
    const r = await team("POST", "/team/new", { multi: newForm({ tester: "yes" }), cookie });
    expect(r.headers.get("location")).toBe("/team/studios?m=started");
    expect(until("studio1")).toBe(plus(3));
  });
  it("a tester with a picked day keeps it; a studio without the box has none, even when a day is sent", async () => {
    const cookie = await login();
    const day = addDays(today(), 40);
    await team("POST", "/team/new", { multi: newForm({ tester: "yes", until: day }), cookie });
    await team("POST", "/team/new", { multi: newForm({ until: day }), cookie });
    await team("POST", "/team/new", { multi: newForm({ tester: "true", until: day }), cookie });
    expect(until("studio1")).toBe(day);
    expect(until("studio2")).toBeNull();
    expect(until("studio3")).toBeNull();
  });
  it("a bad day creates nothing, starts nothing, says why and keeps what was typed", async () => {
    const cookie = await login();
    const r = await team("POST", "/team/new", { multi: newForm({ name: "Keep My Typing Salon", tester: "yes", until: "2020-01-01" }), cookie });
    expect(r.status).toBe(400);
    const page = await r.text();
    expect(page).toContain("already passed");
    expect(page).toContain("Keep My Typing Salon");
    expect(page).toMatch(/name="founding_tester"[^>]*checked/);
    expect(rows()).toHaveLength(0);
    expect(dispatches).toHaveLength(0);
  });
  it("without a team login nothing is created", async () => {
    const r = await team("POST", "/team/new", { multi: newForm({ tester: "yes" }) });
    expect(r.status).not.toBe(303);
    expect(rows()).toHaveLength(0);
  });
});

describe("the Studios page", () => {
  it("a tester's studio shows 'free until <date>'; an ordinary studio shows no tester line at all", async () => {
    const cookie = await login();
    await team("POST", "/team/new", { multi: newForm({ name: "Founding Salon", tester: "yes", until: addDays(today(), 60) }), cookie });
    await team("POST", "/team/new", { multi: newForm({ name: "Ordinary Cafe" }), cookie });
    goLive("studio1");
    goLive("studio2");
    const page = await (await team("GET", "/team/studios", { cookie })).text();
    const lines = page.match(/<p class="sub tester">[^]*?<\/p>/g) ?? [];
    expect(lines.length).toBeGreaterThanOrEqual(1);
    for (const l of lines) expect(l).toMatch(/Founding tester<\/b> · free until [A-Z][a-z]{2} \d{1,2}, \d{4}/);
    const cardOf = (name: string) => page.split('<li class="row">').filter((c) => c.includes(name));
    expect(cardOf("Founding Salon").every((c) => c.includes('class="sub tester"'))).toBe(true);
    expect(cardOf("Ordinary Cafe").some((c) => c.includes('class="sub tester"'))).toBe(false);
  });
  it("an existing studio made before this change shows nothing new", async () => {
    const cookie = await login();
    await team("POST", "/team/new", { multi: newForm({ name: "Old Studio" }), cookie });
    site.raw.prepare("UPDATE team_handovers SET tester_free_until = NULL").run();
    expect(await (await team("GET", "/team/studios", { cookie })).text()).not.toContain('class="sub tester"');
  });
  it("the line says when the free period is over, and escapes its text", () => {
    const at = Date.UTC(2027, 5, 1, 17);
    expect(testerLine("2027-03-22", at)).toContain("free period ended Mar 22, 2027");
    expect(testerLine("2027-06-01", at)).toContain("free until Jun 1, 2027");
    expect(testerLine("2027-06-02", at)).toContain("free until Jun 2, 2027");
    expect(testerLine(null, at)).toBe("");
    expect(testerLine("<script>", at)).toBe("");
  });
});

describe("Edit brand carries the founding tester", () => {
  const made = async (cookie: string, o: Parameters<typeof newForm>[0] = {}) => {
    await team("POST", "/team/new", { multi: newForm(o), cookie });
    const slug = (rows().at(-1) as { slug: string }).slug;
    goLive(slug);
    dispatches.length = 0;
    return slug;
  };
  const edit = (cookie: string | undefined, form: Record<string, string>) => team("POST", "/team/studios/brand", { form, cookie });

  it("the panel is prefilled from what is saved", async () => {
    const cookie = await login();
    const slug = await made(cookie, { tester: "yes", until: addDays(today(), 30) });
    const page = await (await team("GET", "/team/studios", { cookie })).text();
    expect(page).toContain(`id="bf-${slug}" name="founding_tester" type="checkbox" value="yes" checked`);
    expect(page).toContain(`id="bd-${slug}" name="free_until" type="date" value="${addDays(today(), 30)}"`);
    expect(page).toContain('name="tester_form" value="1"');
  });
  it("making a studio a tester, with and without a day, then removing it", async () => {
    const cookie = await login();
    const slug = await made(cookie, { name: "Plain Studio" });
    expect(until(slug)).toBeNull();
    let r = await edit(cookie, { slug, name: "Plain Studio", tester_form: "1", founding_tester: "yes" });
    expect(r.headers.get("location")).toBe("/team/studios?m=brand");
    expect(until(slug)).toBe(plus(3));
    const day = addDays(today(), 20);
    await edit(cookie, { slug, name: "Plain Studio", tester_form: "1", founding_tester: "yes", free_until: day });
    expect(until(slug)).toBe(day);
    r = await edit(cookie, { slug, name: "Plain Studio", tester_form: "1" });
    expect(r.headers.get("location")).toBe("/team/studios?m=brand");
    expect(until(slug)).toBeNull();
  });
  it("a call that does not carry the tester marker never changes the tester", async () => {
    const cookie = await login();
    const day = addDays(today(), 25);
    const slug = await made(cookie, { name: "Marked Studio", tester: "yes", until: day });
    await edit(cookie, { slug, name: "Marked Studio Renamed", accent_text: "#112233" });
    expect(until(slug)).toBe(day);
    expect(rows()[0].name).toBe("Marked Studio Renamed");
  });
  it("a bad day saves nothing at all (not even the name), starts no redeploy and says why", async () => {
    const cookie = await login();
    const day = addDays(today(), 25);
    const slug = await made(cookie, { name: "Strict Studio", tester: "yes", until: day });
    for (const bad of ["2020-01-01", "2027-02-30", "2207-01-01", "x"]) {
      const r = await edit(cookie, { slug, name: "Should Not Save", tester_form: "1", founding_tester: "yes", free_until: bad });
      expect(r.headers.get("location") ?? "", bad).toContain("/team/studios?err=");
    }
    expect(until(slug)).toBe(day);
    expect(rows()[0].name).toBe("Strict Studio");
    expect(dispatches).toHaveLength(0);
  });
  it("an ended tester can still be renamed with its old day left in the box", async () => {
    const cookie = await login();
    const slug = await made(cookie, { name: "Ended Studio", tester: "yes" });
    site.raw.prepare("UPDATE team_handovers SET tester_free_until = '2026-01-15' WHERE slug = ?").run(slug);
    const r = await edit(cookie, { slug, name: "Ended Studio Two", tester_form: "1", founding_tester: "yes", free_until: "2026-01-15" });
    expect(r.headers.get("location")).toBe("/team/studios?m=brand");
    expect(until(slug)).toBe("2026-01-15");
    expect(await (await team("GET", "/team/studios", { cookie })).text()).toContain("free period ended Jan 15, 2026");
  });
  it("only a signed-in member can set it; a forged flag value does nothing", async () => {
    const cookie = await login();
    const slug = await made(cookie, { name: "Locked Studio" });
    const r = await edit(undefined, { slug, name: "Locked Studio", tester_form: "1", founding_tester: "yes" });
    expect(r.headers.get("location") ?? "").not.toBe("/team/studios?m=brand");
    expect(until(slug)).toBeNull();
    await edit(cookie, { slug, name: "Locked Studio", tester_form: "1", founding_tester: "on" });
    expect(until(slug)).toBeNull();
  });
  it("editBrand leaves the tester alone when no tester argument is given", async () => {
    const cookie = await login();
    const day = addDays(today(), 25);
    const slug = await made(cookie, { name: "Direct Studio", tester: "yes", until: day });
    expect(await editBrand(site.DB, slug, "Direct Studio Two", "", [])).toEqual({ ok: true });
    expect(until(slug)).toBe(day);
  });
});

describe("what stays out of other places", () => {
  it("the signed registry a deploy reads never carries the tester day", async () => {
    const cookie = await login();
    await team("POST", "/team/new", { multi: newForm({ tester: "yes" }), cookie });
    const h = signHeaders(KEY, "GET", "/api/team/registry", Date.now());
    const res = await handleRegistry(new Request("https://my302studio.com/api/team/registry", { headers: h }), env() as never, gh as never);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text).studios).toHaveLength(1);
    expect(text).not.toMatch(/tester|free_until/);
  });
});

describe("migration 0005 (additive, pinned)", () => {
  const sql = readFileSync(path.join(ROOT, "site/migrations/0005_founding_tester.sql"), "utf8");
  const code = sql.replace(/--.*$/gm, "");
  it("only adds one empty column: no drop, delete, rename, update or table rebuild", () => {
    expect(code).not.toMatch(/\b(DROP|DELETE|RENAME|UPDATE|INSERT)\b/i);
    expect(code.match(/ALTER TABLE/g)).toHaveLength(1);
    expect(code).toMatch(/ADD COLUMN tester_free_until TEXT/);
    expect(code).not.toMatch(/NOT NULL|DEFAULT/i);
  });
  it("a studio row written before it reads as no tester, and the database refuses a stored day that is not a date shape", () => {
    const ins = (v: string | null) => site.raw.prepare("INSERT INTO team_handovers (slug, name, name_key, owner_email, request_id, tester_free_until, status, created_by) VALUES (?, 'n', ?, 'a@example.test', ?, ?, 'creating', 'x')").run(`studio${Math.floor(Math.random() * 1e6)}`, `k${Math.random()}`, `r${Math.random()}`, v);
    expect(() => ins("2027-03-22")).not.toThrow();
    expect(() => ins(null)).not.toThrow();
    expect(() => ins("soon")).toThrow();
    expect(() => ins("2027-3-22")).toThrow();
    const col = (site.raw.prepare("PRAGMA table_info(team_handovers)").all() as { name: string; notnull: number }[]).find((c) => c.name === "tester_free_until")!;
    expect(col.notnull).toBe(0);
  });
  it("is the next number after 0004 and the only new migration", () => {
    expect(readdirSync(path.join(ROOT, "site/migrations")).filter((f) => f.startsWith("0005"))).toEqual(["0005_founding_tester.sql"]);
  });
});
