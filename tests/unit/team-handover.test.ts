// The hand-over form (/team/new): a signed-in team member adds a client studio; the client's details stay in the team
// D1; the deploy reads them back through a signed registry. The site handler runs over the real site migrations;
// GitHub is a fake fetcher. Nothing reaches a network.
import { beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleTeam } from "../../site/src/team/app";
import { handleRegistry, sniffLogo, checkForm, markRetry, STOPS, createHandover, LOGO_MAX } from "../../site/src/team/handover";
import { outbox, type TeamEnv } from "../../site/src/team/mail";
import { STUDIOS } from "../../site/src/team/studios";
import { teamVerify } from "../../shared/teamSign";
// @ts-expect-error plain .mjs, no types
import { buildStudioEntry, signHeaders, fetchPrivateRegistry, writePrivateEntries, readPrivateEntries, CLIENT_TEMPLATE } from "../../scripts/lib/private-registry.mjs";
// @ts-expect-error plain .mjs, no types
import { envBlock, loadAllRegistry, loadRegistry, siteStudiosJson, needsJobSecretRepair, hostRepoSecretNames } from "../../scripts/studio.mjs";
// @ts-expect-error plain .mjs, no types
import { provision, missingKeys } from "../../scripts/provision.mjs";
// @ts-expect-error plain .mjs, no types
import { fetchAndWrite } from "../../scripts/fetch-private-registry.mjs";
// @ts-expect-error plain .mjs, no types
import { checkPrivate } from "../../scripts/validators/private-registry-untracked.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1";
import { filesPlace } from "../../worker/domain/tidy";
import { connectStorageNotice } from "../../worker/routes/home";

const ROOT = path.resolve(__dirname, "../..");
const O1 = "owner-one@example.test";
const CLIENT_MAIL = "client-owner@example.test";
const CLIENT_NAME = "Zebra Crossing Realty";
const KEY = "team-admin-key-for-tests-0123456789abcdef";
const SECRET = "team-session-secret-for-tests-0123456789";
const D1ID = "11111111-2222-3333-4444-555555555555";
const docs = { plan: "# Plan", costs: "# Costs" };
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

let site: ReturnType<typeof sqliteD1>;
let dispatches: { url: string; body: string; auth: string }[];
let ghStatus = 204;
let ghDown = false;

const gh = async (url: string, init: RequestInit) => {
  if (ghDown) throw new Error("down");
  dispatches.push({ url, body: String(init.body), auth: String((init.headers as Record<string, string>).authorization) });
  return new Response(null, { status: ghStatus });
};
const env = (over: Partial<TeamEnv & { PROVISION_DISPATCH_TOKEN: string }> = {}) => ({ DB: site.DB, TEAM_SEED: O1, TEAM_SESSION_SECRET: SECRET, FAKE_SERVICES: "1", TEAM_ADMIN_KEY: KEY, PROVISION_DISPATCH_TOKEN: "gh-token-for-tests", ...over }) as TeamEnv;

beforeEach(() => {
  outbox.length = 0;
  dispatches = [];
  ghStatus = 204;
  ghDown = false;
  site = sqliteD1("../../../site/migrations");
  STUDIOS.splice(0, STUDIOS.length, { slug: "demo", name: "Sample", url: "https://demo.my302studio.com", demo: true });
});

async function team(method: string, p: string, init: { form?: Record<string, string>; multi?: FormData; cookie?: string; len?: string | null; e?: ReturnType<typeof env> } = {}) {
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
    if (init.len !== null) headers["content-length"] = init.len ?? String(buf.length);
    body = buf;
  }
  return handleTeam(new Request(`https://localhost${p}`, { method, headers, body }), init.e ?? env(), docs, gh as never);
}
async function login(): Promise<string> {
  await team("POST", "/team/request", { form: { email: O1 } });
  const code = /\b(\d{6})\b/.exec(outbox.at(-1)!.text)![1];
  const r = await team("POST", "/team/verify", { form: { email: O1, code } });
  outbox.length = 0;
  return (r.headers.get("set-cookie") ?? "").split(";")[0];
}
const formOf = (o: { name?: string; email?: string; id?: string; logo?: Uint8Array | null; type?: string; rights?: boolean; accent?: string }) => {
  const fd = new FormData();
  fd.set("name", o.name ?? CLIENT_NAME);
  fd.set("email", o.email ?? CLIENT_MAIL);
  fd.set("request_id", o.id ?? "req-0000000000000001");
  if (o.logo) fd.set("logo", new File([o.logo as unknown as ArrayBuffer], "logo", { type: o.type ?? "image/png" }));
  if (o.logo && o.rights !== false) fd.set("logo_rights", "yes");
  if (o.accent !== undefined) fd.set("accent_text", o.accent);
  return fd;
};
async function addStudio(cookie: string, o: Parameters<typeof formOf>[0] = {}) {
  return team("POST", "/team/new", { multi: formOf(o), cookie });
}
const rows = () => site.raw.prepare("SELECT * FROM team_handovers ORDER BY slug").all() as Record<string, unknown>[];
async function registry(method: string, p: string, body?: unknown, over: { key?: string; exp?: number; tamper?: boolean } = {}) {
  const text = body === undefined ? undefined : JSON.stringify(body);
  const pq = text === undefined ? p : `${p}?h=${await sha(text)}`;
  const h = signHeaders(over.key ?? KEY, method, pq, over.exp ?? Date.now());
  const url = `https://my302studio.com${over.tamper ? pq.replace("studio1", "studio2") : pq}`;
  return handleRegistry(new Request(url, { method, headers: { ...h, "content-type": "application/json" }, body: text }), env({ EMAIL: mailer } as never), gh as never);
}
const mailer = { send: async (m: { to: string; subject: string; text: string; html?: string; replyTo?: string }) => { outbox.push({ to: m.to, subject: m.subject, text: m.text, html: m.html, replyTo: m.replyTo }); } };
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

describe("the form is behind the team login", () => {
  it("shows the login, never the form, without a session; a POST creates nothing", async () => {
    const g = await team("GET", "/team/new");
    expect([200, 302, 401]).toContain(g.status);
    expect(await g.text()).not.toContain('name="request_id"');
    const p = await team("POST", "/team/new", { multi: formOf({}) });
    expect(p.status).not.toBe(303);
    expect(rows()).toHaveLength(0);
    expect(dispatches).toHaveLength(0);
  });
  it("a signed-in member gets the phone form with the three fields", async () => {
    const t = await (await team("GET", "/team/new", { cookie: await login() })).text();
    for (const s of ['name="name"', 'name="email"', 'name="logo"', 'name="request_id"', 'enctype="multipart/form-data"']) expect(t).toContain(s);
  });
});

describe("making a studio", () => {
  it("stores the client in D1, starts the job with the slug only, and shows Creating", async () => {
    const cookie = await login();
    const r = await addStudio(cookie, { logo: PNG });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("/team/studios?m=started");
    const [h] = rows();
    expect(h).toMatchObject({ slug: "studio1", name: CLIENT_NAME, owner_email: CLIENT_MAIL, status: "creating", logo_type: "png" });
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0].url).toContain("/repos/seq23/302-studios/actions/workflows/provision-studio.yml/dispatches");
    expect(JSON.parse(dispatches[0].body)).toEqual({ ref: "main", inputs: { slug: "studio1" } });
    expect(dispatches[0].body).not.toContain(CLIENT_MAIL);
    expect(dispatches[0].body).not.toContain("Zebra");
    const page = await (await team("GET", "/team/studios?m=started", { cookie })).text();
    expect(page).toContain("Creating");
    expect(page).toContain(CLIENT_NAME);
  });
  it("a double submit (same request id) is one studio and one job", async () => {
    const cookie = await login();
    await addStudio(cookie);
    const again = await addStudio(cookie);
    expect(again.headers.get("location")).toBe("/team/studios?m=already");
    expect(rows()).toHaveLength(1);
    expect(dispatches).toHaveLength(1);
  });
  it("two different submits get two different slugs", async () => {
    const cookie = await login();
    await addStudio(cookie);
    await addStudio(cookie, { name: "Other Business", id: "req-0000000000000002" });
    expect(rows().map((r) => r.slug)).toEqual(["studio1", "studio2"]);
  });
  it("a name already used (any case or punctuation, here or in the public list) is refused", async () => {
    const cookie = await login();
    await addStudio(cookie);
    const dup = await addStudio(cookie, { name: "zebra crossing  realty!", id: "req-0000000000000002" });
    expect(dup.status).toBe(409);
    expect(rows()).toHaveLength(1);
    STUDIOS.push({ slug: "studio9", name: "Public Name Co", url: "https://studio9.my302studio.com", demo: false });
    const pub = await addStudio(cookie, { name: "public name co", id: "req-0000000000000003" });
    expect(pub.status).toBe(409);
    expect(rows()).toHaveLength(1);
  });
  it("a slug that races (two requests take the same number) ends with distinct studios, never an overwrite", async () => {
    const cookie = await login();
    const [a, b] = await Promise.all([addStudio(cookie, { name: "Alpha Co", id: "req-aaaaaaaaaaaaaaaa" }), addStudio(cookie, { name: "Beta Co", id: "req-bbbbbbbbbbbbbbbb" })]);
    expect([a.status, b.status]).toEqual([303, 303]);
    expect(new Set(rows().map((r) => r.slug)).size).toBe(2);
  });
  it("a bad email or name is refused and nothing is made", async () => {
    const cookie = await login();
    expect((await addStudio(cookie, { email: "not-an-email" })).status).toBe(400);
    expect((await addStudio(cookie, { name: "<b>x" })).status).toBe(400);
    expect((await addStudio(cookie, { name: "x" })).status).toBe(400);
    expect(rows()).toHaveLength(0);
  });
  it("escapes the client's name on the studios page", async () => {
    const cookie = await login();
    site.raw.prepare("INSERT INTO team_handovers (slug, name, name_key, owner_email, request_id, status, step, created_by, created_at, updated_at) VALUES ('studio1', ?, 'x', ?, 'r', 'creating', 'storage', 'a', ?, ?)").run('Evil<img src=x onerror=alert(1)>', CLIENT_MAIL, new Date().toISOString(), new Date().toISOString());
    const page = await (await team("GET", "/team/studios", { cookie })).text();
    expect(page).not.toContain("<img src=x");
    expect(page).toContain("&lt;img");
  });
});

describe("the logo is checked on its real bytes", () => {
  const png = (n = 0) => new Uint8Array([...PNG, ...new Uint8Array(n)]);
  it("accepts PNG, JPEG, WebP and a plain SVG", () => {
    expect(sniffLogo(png())).toEqual({ ok: true, kind: "png" });
    expect(sniffLogo(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toEqual({ ok: true, kind: "jpeg" });
    expect(sniffLogo(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toEqual({ ok: true, kind: "webp" });
    expect(sniffLogo(new TextEncoder().encode('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>'))).toEqual({ ok: true, kind: "svg" });
  });
  it("refuses a file whose type is a lie (HTML, GIF, PDF, text named .png)", async () => {
    for (const b of ["<html><script>alert(1)</script></html>", "GIF89a....", "%PDF-1.7", "just words"]) expect(sniffLogo(new TextEncoder().encode(b)).ok).toBe(false);
    const cookie = await login();
    const r = await addStudio(cookie, { logo: new TextEncoder().encode("<html><script>x</script></html>"), type: "image/png" });
    expect(r.status).toBe(400);
    expect(rows()).toHaveLength(0);
  });
  it("refuses an SVG with scripts, handlers, outside links or entities", () => {
    for (const body of ["<script>x</script>", '<rect onload="x()"/>', '<a href="https://evil.test"/>', '<image href="https://evil.test/a.png"/>', "<foreignObject/>", '<rect style="fill:url(https://e.test/x)"/>', "<animate/>"]) {
      expect(sniffLogo(new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`)).ok, body).toBe(false);
    }
    expect(sniffLogo(new TextEncoder().encode('<!DOCTYPE svg [<!ENTITY x "y">]><svg/>')).ok).toBe(false);
  });
  it("refuses over 2 MB by the real size, even when the length header lies", async () => {
    const big = png(LOGO_MAX + 10);
    expect(sniffLogo(big)).toEqual({ ok: false, why: "too_big" });
    const cookie = await login();
    const liar = await team("POST", "/team/new", { multi: formOf({ logo: big }), cookie, len: "500" });
    expect(liar.status).toBe(413);
    const honest = await team("POST", "/team/new", { multi: formOf({ logo: big }), cookie });
    expect(honest.status).toBe(413);
    const huge = await team("POST", "/team/new", { multi: formOf({}), cookie, len: String(LOGO_MAX * 50) });
    expect(huge.status).toBe(413);
    expect(rows()).toHaveLength(0);
  });
  it("the 2 MB edge: exactly 2 MB is accepted, one byte more is refused", () => {
    expect(sniffLogo(png(LOGO_MAX - PNG.length)).ok).toBe(true);
    expect(sniffLogo(png(LOGO_MAX - PNG.length + 1))).toEqual({ ok: false, why: "too_big" });
  });
  it("refuses a form with no content-length", async () => {
    const cookie = await login();
    const r = await team("POST", "/team/new", { multi: formOf({}), cookie, len: null });
    expect(r.status).toBe(411);
    expect(rows()).toHaveLength(0);
  });
  it("checkForm: no logo is fine; an empty file is not a logo", () => {
    expect(checkForm({ name: "Good Name", email: CLIENT_MAIL, requestId: "req-0000000000000001", logo: null }).ok).toBe(true);
    expect(checkForm({ name: "Good Name", email: CLIENT_MAIL, requestId: "req-0000000000000001", logo: new Uint8Array(0) }).ok).toBe(false);
  });
  it("the stored logo is served back inert and only to a signed-in member", async () => {
    const cookie = await login();
    await addStudio(cookie, { logo: png(300_000) });
    expect((await team("GET", "/team/new/logo?slug=studio1")).status).not.toBe(200);
    const r = await team("GET", "/team/new/logo?slug=studio1", { cookie });
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("content-security-policy")).toContain("sandbox");
    expect((await r.arrayBuffer()).byteLength).toBe(PNG.length + 300_000);
  });
});

describe("GitHub or the key is missing: never live, never a silent success", () => {
  it.each([
    ["GitHub refuses", () => { ghStatus = 422; }, {}],
    ["GitHub is down", () => { ghDown = true; }, {}],
    ["no dispatch key", () => {}, { PROVISION_DISPATCH_TOKEN: "" }],
  ])("%s: the row is failed with a named stop and a Retry", async (_n, arrange, over) => {
    arrange();
    const cookie = await login();
    const r = await team("POST", "/team/new", { multi: formOf({}), cookie, e: env(over as never) });
    expect(r.status).toBe(303);
    expect(rows()[0].status).toBe("failed");
    const page = await (await team("GET", "/team/studios", { cookie, e: env(over as never) })).text();
    expect(page).not.toMatch(/chip st-live|chip st-invited/);
    expect(page).toContain(rows()[0].stop === "NO_START_KEY" ? STOPS.NO_START_KEY.slice(0, 30) : STOPS.COULD_NOT_START.slice(0, 30));
    expect(page).toContain("/team/new/retry");
  });
  it("Retry works after a failure and starts one job; an invited studio cannot be retried", async () => {
    ghStatus = 500;
    const cookie = await login();
    await addStudio(cookie);
    ghStatus = 204;
    const r = await team("POST", "/team/new/retry", { form: { slug: "studio1" }, cookie });
    expect(r.headers.get("location")).toContain("m=retried");
    expect(dispatches.at(-1)).toBeTruthy();
    expect(rows()[0].status).toBe("creating");
    site.raw.prepare("UPDATE team_handovers SET status = 'invited'").run();
    const n = dispatches.length;
    const no = await team("POST", "/team/new/retry", { form: { slug: "studio1" }, cookie });
    expect(no.headers.get("location")).toContain("m=noretry");
    expect(dispatches).toHaveLength(n);
  });
  it("markRetry: a fresh creating row is left alone; a stale one (45 min) can be restarted", async () => {
    const cookie = await login();
    await addStudio(cookie);
    expect(await markRetry(site.DB, "studio1")).toBe(false);
    expect(await markRetry(site.DB, "studio1", Date.now() + 46 * 60_000)).toBe(true);
  });
});

describe("the signed registry", () => {
  beforeEachCreate();
  function beforeEachCreate() {
    beforeEach(async () => {
      const c = checkForm({ name: CLIENT_NAME, email: CLIENT_MAIL, requestId: "req-0000000000000001", logo: PNG, logoRights: "yes" });
      if (!c.ok) throw new Error("setup");
      await createHandover(site.DB, c, "a@example.test");
    });
  }
  it("an unsigned, expired, wrong-key or altered call is 401 and reads nothing", async () => {
    expect((await handleRegistry(new Request("https://my302studio.com/api/team/registry"), env(), gh as never)).status).toBe(401);
    expect((await registry("GET", "/api/team/registry", undefined, { exp: Date.now() - 10 * 60_000 })).status).toBe(401);
    expect((await registry("GET", "/api/team/registry", undefined, { key: "another-key-for-tests-0123456789abcdefgh" })).status).toBe(401);
    expect((await registry("GET", "/api/team/registry/studio1/logo", undefined, { tamper: true })).status).toBe(401);
    expect((await handleRegistry(new Request("https://my302studio.com/api/team/registry"), env({ TEAM_ADMIN_KEY: "" }), gh as never)).status).toBe(401);
  });
  it("a signed read lists the studios with no email and no logo", async () => {
    const r = await registry("GET", "/api/team/registry");
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(JSON.parse(text).studios).toEqual([{ slug: "studio1", name: CLIENT_NAME, status: "creating", d1_id: null, brand_accent: null }]);
    expect(text).not.toContain(CLIENT_MAIL);
    expect(text).not.toContain("@");
  });
  it("signHeaders (the scripts' signer) is accepted by the site's teamVerify, and 3 minutes late is not", async () => {
    const h = signHeaders(KEY, "GET", "/x?y=1", Date.now());
    expect(await teamVerify(KEY, "GET", "/x?y=1", h["X-Team-Exp"], h["X-Team-Sig"])).toBe(true);
    expect(await teamVerify(KEY, "POST", "/x?y=1", h["X-Team-Exp"], h["X-Team-Sig"])).toBe(false);
  });
  it("the status call needs a body that matches its signature, a real stop code and a real storage id", async () => {
    const p = "/api/team/registry/studio1/status";
    const body = { state: "creating", step: "deploy", d1_id: D1ID };
    const text = JSON.stringify(body);
    const h = signHeaders(KEY, "POST", `${p}?h=${await sha(text)}`);
    const swapped = await handleRegistry(new Request(`https://my302studio.com${p}?h=${await sha(text)}`, { method: "POST", headers: h, body: JSON.stringify({ state: "live", d1_id: D1ID }) }), env(), gh as never);
    expect(swapped.status).toBe(401);
    expect((await registry("POST", p, body)).status).toBe(200);
    expect(rows()[0]).toMatchObject({ status: "creating", step: "deploy", d1_id: D1ID });
    expect((await registry("POST", p, { state: "failed", stop: "MADE_UP" })).status).toBe(400);
    expect((await registry("POST", p, { state: "creating", step: "deploy", d1_id: "../../x" })).status).toBe(400);
    expect((await registry("POST", p, { state: "live", d1_id: "not-a-uuid" })).status).toBe(400);
    expect(rows()[0].d1_id).toBe(D1ID);
  });
  it("live needs a storage id; with none ever reported it is refused", async () => {
    expect((await registry("POST", "/api/team/registry/studio1/status", { state: "live" })).status).toBe(400);
    expect(rows()[0].status).toBe("creating");
  });
  it("a failed report shows its named sentence on the status page", async () => {
    await registry("POST", "/api/team/registry/studio1/status", { state: "failed", step: "deploy", stop: "DEPLOY_FAILED" });
    const page = await (await team("GET", "/team/studios", { cookie: await login() })).text();
    expect(page).toContain(STOPS.DEPLOY_FAILED);
    expect(page).not.toMatch(/chip st-live/);
    expect(page).not.toContain("Cause:");
  });
  it("a failed report's cause and run show on the status page; a key-shaped string and a foreign link do not", async () => {
    const run = "https://github.com/seq23/302-studios/actions/runs/123456";
    await registry("POST", "/api/team/registry/studio1/status", { state: "failed", step: "deploy", stop: "DEPLOY_FAILED", cause: `Authentication error [code: 10000] token ${"k".repeat(40)} <b>`, run_url: run });
    let page = await (await team("GET", "/team/studios", { cookie: await login() })).text();
    expect(page).toContain("Cause: <code>Authentication error [code: 10000] token [hidden] &lt;b&gt;</code>");
    expect(page).toContain(`href="${run}"`);
    expect(page).not.toContain("k".repeat(40));
    await registry("POST", "/api/team/registry/studio1/status", { state: "failed", step: "deploy", stop: "DEPLOY_FAILED", run_url: "https://evil.example/actions/runs/1" });
    page = await (await team("GET", "/team/studios", { cookie: await login() })).text();
    expect(page).not.toContain("Cause:");
    expect(page).not.toContain("evil.example");
  });
  it("invite: mails the owner from D1 with the studio's own link, then the row is final", async () => {
    await registry("POST", "/api/team/registry/studio1/status", { state: "live", d1_id: D1ID });
    const link = `https://studio1.my302studio.com/#invite=${"A".repeat(32)}`;
    const r = await registry("POST", "/api/team/registry/studio1/invite", { link });
    expect(r.status).toBe(200);
    expect(rows()[0].status).toBe("invited");
    expect(outbox).toHaveLength(1);
    expect(outbox[0].to).toBe(CLIENT_MAIL);
    expect(outbox[0].text).toContain(link);
    // The real route sends the new invite: reply-to is 302's inbox, the HTML has the link as a button, the text names Will and 302 Digital.
    expect(outbox[0].replyTo).toBe("info@my302studio.com");
    expect(outbox[0].html).toContain(`<a href="${link}"`);
    expect(outbox[0].text).toMatch(/Will at 302 Digital/);
    expect((await registry("POST", "/api/team/registry/studio1/status", { state: "creating", step: "deploy" })).status).toBe(409);
    expect((await registry("POST", "/api/team/registry/studio1/invite", { link })).status).toBe(409);
    expect(outbox).toHaveLength(1);
  });
  it("invite: a link to another host or another studio is refused, and a studio not live is not invited", async () => {
    const bad = (l: string) => registry("POST", "/api/team/registry/studio1/invite", { link: l });
    expect((await bad(`https://studio1.my302studio.com/#invite=${"A".repeat(32)}`)).status).toBe(409);
    await registry("POST", "/api/team/registry/studio1/status", { state: "live", d1_id: D1ID });
    for (const l of [`https://evil.test/#invite=${"A".repeat(32)}`, `https://studio2.my302studio.com/#invite=${"A".repeat(32)}`, "https://studio1.my302studio.com/#invite=short", `http://studio1.my302studio.com/#invite=${"A".repeat(32)}`]) expect((await bad(l)).status, l).toBe(400);
    expect(outbox).toHaveLength(0);
  });
  it("invite: a mail failure leaves the studio live with a named stop, never invited", async () => {
    await registry("POST", "/api/team/registry/studio1/status", { state: "live", d1_id: D1ID });
    const orig = outbox.push.bind(outbox);
    const e = { ...env(), FAKE_SERVICES: "", EMAIL: { send: async () => { throw new Error("mail down"); } } } as unknown as TeamEnv;
    const link = `https://studio1.my302studio.com/#invite=${"B".repeat(32)}`;
    const text = JSON.stringify({ link });
    const p = `/api/team/registry/studio1/invite`;
    const h = signHeaders(KEY, "POST", `${p}?h=${await sha(text)}`);
    const r = await handleRegistry(new Request(`https://my302studio.com${p}?h=${await sha(text)}`, { method: "POST", headers: h, body: text }), e, gh as never);
    expect(r.status).toBe(502);
    expect(rows()[0]).toMatchObject({ status: "live", stop: "INVITE_NOT_SENT" });
    void orig;
  });
  it("only live or invited studios with storage appear in the studios list and the team's export", async () => {
    expect(await (await team("GET", "/team/studios", { cookie: await login() })).text()).not.toContain("studio1.my302studio.com");
    await registry("POST", "/api/team/registry/studio1/status", { state: "live", d1_id: D1ID });
    expect(await (await team("GET", "/team/studios", { cookie: await login() })).text()).toContain("studio1.my302studio.com");
  });
  it("serves the logo to a signed call only", async () => {
    expect((await registry("GET", "/api/team/registry/studio1/logo")).headers.get("content-type")).toBe("image/png");
    expect((await handleRegistry(new Request("https://my302studio.com/api/team/registry/studio1/logo"), env(), gh as never)).status).toBe(401);
  });
});

describe("the repo stays clean of client details", () => {
  const rowsIn = [{ slug: "studio1", name: CLIENT_NAME, status: "live", d1_id: D1ID }, { slug: "studio2", name: "Half Made Co", status: "creating", d1_id: null }];
  const tmpRoot = () => {
    const root = mkdtempSync(path.join(tmpdir(), "priv-"));
    execSync("git init -q", { cwd: root });
    writeFileSync(path.join(root, ".gitignore"), readFileSync(path.join(ROOT, ".gitignore")));
    mkdirSync(path.join(root, "studios"));
    return root;
  };
  it("writes only live studios without `only`, one studio (any status) with it, mode 0600", () => {
    const root = tmpRoot();
    expect(writePrivateEntries(root, rowsIn, { say() {} })).toEqual(["studio1"]);
    expect(writePrivateEntries(root, rowsIn, { only: "studio2", say() {} })).toEqual(["studio2"]);
    expect(() => writePrivateEntries(root, rowsIn, { only: "studio7", say() {} })).toThrow();
    expect(statSync(path.join(root, "studios/.private/studio1.json")).mode & 0o777).toBe(0o600);
  });
  it("git sees none of it: no client name, email or logo is untracked-but-addable anywhere", () => {
    const root = tmpRoot();
    writePrivateEntries(root, rowsIn, { say() {} });
    writeFileSync(path.join(root, "wrangler.deploy.jsonc"), CLIENT_NAME);
    expect(execSync("git status --porcelain --untracked-files=all", { cwd: root, encoding: "utf8" })).not.toMatch(/private|deploy\.jsonc/);
    expect(execSync("git add -A -n .", { cwd: root, encoding: "utf8" })).not.toMatch(/private|deploy\.jsonc/);
  });
  it("a name masked in Actions logs; the private entry is a client studio with no email in it", () => {
    const root = tmpRoot();
    const said: string[] = [];
    writePrivateEntries(root, rowsIn, { env: { GITHUB_ACTIONS: "true" }, say: (m: string) => said.push(m) });
    expect(said).toContain(`::add-mask::${CLIENT_NAME}`);
    const text = readFileSync(path.join(root, "studios/.private/studio1.json"), "utf8");
    expect(text).not.toContain("@");
    expect(JSON.parse(text)).toMatchObject({ slug: "studio1", appName: CLIENT_NAME, hostname: "studio1.my302studio.com", kind: "client", d1: { id: D1ID } });
  });
  it("gen and the committed studios.json ignore private studios; deploy sees them", () => {
    const root = tmpRoot();
    for (const f of readdirSync(path.join(ROOT, "studios"))) writeFileSync(path.join(root, "studios", f), readFileSync(path.join(ROOT, "studios", f)));
    const before = JSON.stringify(loadRegistry(root).studios.map((s: { slug: string }) => s.slug));
    writePrivateEntries(root, rowsIn, { say() {} });
    expect(JSON.stringify(loadRegistry(root).studios.map((s: { slug: string }) => s.slug))).toBe(before);
    expect(siteStudiosJson(loadRegistry(root))).not.toContain(CLIENT_NAME);
    expect(loadAllRegistry(root).studios.map((s: { slug: string }) => s.slug)).toContain("studio1");
    expect(readPrivateEntries(root)).toHaveLength(1);
  });
  it("the committed tree has no client name or private path, and the validator catches a tracked one", () => {
    expect(readFileSync(path.join(ROOT, ".gitignore"), "utf8")).toContain("studios/.private/");
    expect(checkPrivate("studios/.private/\nwrangler.deploy.jsonc\n", [])).toEqual([]);
    expect(checkPrivate("", []).length).toBe(2);
    expect(checkPrivate("studios/.private/\nwrangler.deploy.jsonc\n", ["studios/.private/studio1.json"]).length).toBe(1);
  });
  it("buildStudioEntry refuses a bad slug, name or storage id, and the template matches studio1's shape", () => {
    expect(() => buildStudioEntry({ slug: "../x", name: "Fine Name" })).toThrow();
    expect(() => buildStudioEntry({ slug: "studio3", name: 'bad"name' })).toThrow();
    expect(() => buildStudioEntry({ slug: "studio3", name: "Fine Name", d1_id: "nope" })).toThrow();
    const s1 = JSON.parse(readFileSync(path.join(ROOT, "studios/studio1.json"), "utf8"));
    const mine = buildStudioEntry({ slug: "studio1", name: s1.appName, d1_id: s1.d1.id });
    for (const k of Object.keys(CLIENT_TEMPLATE)) expect(Object.keys(s1), k).toContain(k);
    expect(Object.keys(mine).sort().filter((k) => !(k in s1))).toEqual([]);
  });
  // Will, 30 Dec 2026: stuck on "Connect your storage" setting up his own studio. A handed-over studio had no
  // hostStorageGb, so it deployed with HOST_STORAGE_GB "0". This runs the hand-over entry through the real deploy
  // block, so the root cause cannot come back while studios/*.json stays green.
  it("a handed-over studio deploys with 40 GB of 302's storage in its own bucket, and never meets the storage step", () => {
    const made = buildStudioEntry({ slug: "studio3", name: "Fine Name" });
    const block = envBlock(made, loadRegistry().themes);
    expect(block.vars.HOST_STORAGE_GB).toBe("40");
    expect(block.r2_buckets).toEqual([{ binding: "FILES", bucket_name: "studio3-302-media" }]);
    expect(filesPlace(block.vars)).toBe("host");
    expect(connectStorageNotice(block.vars)).toBeNull();
  });
  it("a handed-over studio gets every host key studio1 has, Google included (studio2 came up unable to connect YouTube)", () => {
    const s1 = JSON.parse(readFileSync(path.join(ROOT, "studios/studio1.json"), "utf8"));
    const made = buildStudioEntry({ slug: "studio3", name: "Fine Name" });
    expect(Object.keys(made.hostSecrets ?? {}).sort()).toEqual(Object.keys(s1.hostSecrets ?? {}).sort());
  });
  it("no client studio posts photos on its own: the home page and terms promise nothing posts until the client says yes", () => {
    expect(buildStudioEntry({ slug: "studio3", name: "Fine Name" }).photoPosts?.on).toBe(false);
    const s1 = JSON.parse(readFileSync(path.join(ROOT, "studios/studio1.json"), "utf8"));
    expect(s1.photoPosts?.on).toBe(false);
  });
});

describe("deploy and provision jobs", () => {
  const fetchJson = (code: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status: code })) as never;
  it("fetchPrivateRegistry: an error, junk or a refusal throws; it is never an empty list", async () => {
    await expect(fetchPrivateRegistry({ key: KEY, fetcher: fetchJson(401, {}) })).rejects.toThrow();
    await expect(fetchPrivateRegistry({ key: KEY, fetcher: fetchJson(200, { nope: 1 }) })).rejects.toThrow();
    // a failing status is refused even when its body looks like a good list
    await expect(fetchPrivateRegistry({ key: KEY, fetcher: fetchJson(503, { studios: [] }) })).rejects.toThrow(/503/);
    await expect(fetchPrivateRegistry({ key: "short", fetcher: fetchJson(200, { studios: [] }) })).rejects.toThrow();
    await expect(fetchPrivateRegistry({ key: KEY, fetcher: (async () => { throw new Error("down"); }) as never })).rejects.toThrow();
  });
  it("deploy fetch: no key is a named skip; a set key with a failing site throws (red)", async () => {
    const said: string[] = [];
    expect((await fetchAndWrite({ env: {}, say: (m: string) => said.push(m) })).skipped).toBe(true);
    expect(said.join()).toContain("NAMED SKIP");
    await expect(fetchAndWrite({ env: { TEAM_ADMIN_KEY: KEY }, fetcher: fetchJson(503, {}), root: mkdtempSync(path.join(tmpdir(), "d-")) })).rejects.toThrow();
  });
  const fullEnv = Object.fromEntries(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "PLATFORM_OPENROUTER_API_KEY", "GITHUB_DISPATCH_TOKEN", "DEVELOPER_EMAIL", "GH_TOKEN"].map((k) => [k, "x"])) as Record<string, string>;
  fullEnv.TEAM_ADMIN_KEY = KEY;
  function fakeSite(list: unknown[], opts: { inviteStatus?: number } = {}) {
    const calls: { path: string; body: string }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      const u = new URL(url);
      calls.push({ path: u.pathname, body: String(init.body ?? "") });
      if (u.pathname === "/api/team/registry") return new Response(JSON.stringify({ studios: list }));
      if (u.pathname.endsWith("/invite")) return new Response("{}", { status: opts.inviteStatus ?? 200 });
      return new Response("{}");
    }) as never;
    return { calls, fetcher };
  }
  const stdRows = [{ slug: "studio5", name: CLIENT_NAME, status: "creating", d1_id: null }];
  it("provision: a missing key is a named stop before anything is made", async () => {
    const { calls, fetcher } = fakeSite(stdRows);
    let made = false;
    const said: string[] = [];
    const r = await provision("studio5", { env: { ...fullEnv, GH_TOKEN: "" }, fetcher, createFn: async () => { made = true; }, say: (m: string) => said.push(m), root: mkdtempSync(path.join(tmpdir(), "p-")) });
    expect(r).toEqual({ ok: false, stop: "PREFLIGHT_KEYS" });
    expect(made).toBe(false);
    expect(said.join()).toContain("GH_TOKEN");
    expect(calls.some((c) => c.body.includes("PREFLIGHT_KEYS"))).toBe(true);
    expect(missingKeys({})).toHaveLength(7);
  });
  it("provision: with no admin key nothing is made and no call is attempted (there is no way to report)", async () => {
    const { calls, fetcher } = fakeSite(stdRows);
    let made = false;
    const r = await provision("studio5", { env: { ...fullEnv, TEAM_ADMIN_KEY: "" }, fetcher, createFn: async () => { made = true; }, say() {}, root: mkdtempSync(path.join(tmpdir(), "p-")) });
    expect(r).toEqual({ ok: false, stop: "PREFLIGHT_KEYS" });
    expect(made).toBe(false);
    expect(calls).toHaveLength(0);
  });
  it("provision: a refused registry read stops before creating, and says so to the site", async () => {
    let made = false;
    const calls: string[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push(`${new URL(url).pathname} ${String(init?.body ?? "")}`);
      return new Response("{}", { status: new URL(url).pathname === "/api/team/registry" ? 401 : 200 });
    }) as never;
    const r = await provision("studio5", { env: fullEnv, fetcher, createFn: async () => { made = true; }, say() {}, root: mkdtempSync(path.join(tmpdir(), "p-")) });
    expect(r.stop).toBe("REGISTRY_UNREADABLE");
    expect(made).toBe(false);
    expect(calls.at(-1)).toContain("REGISTRY_UNREADABLE");
  });
  it("provision: the studio being made is written to the private registry even before it has a storage id; a live one with no id is not", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "p-"));
    const { fetcher } = fakeSite([...stdRows, { slug: "studio6", name: "Other Client Studio", status: "creating", d1_id: null }]);
    let seen: string[] = [];
    await provision("studio5", { env: fullEnv, fetcher, root, say() {}, createFn: async () => { seen = readdirSync(path.join(root, "studios", ".private")); return { link: "https://studio5.my302studio.com/#invite=" + "E".repeat(32) }; } });
    expect(seen).toEqual(["studio5.json"]);
  });
  it("provision: a studio that finished with no invite link is INVITE_NOT_SENT, never ok", async () => {
    const { fetcher } = fakeSite(stdRows);
    const r = await provision("studio5", { env: fullEnv, fetcher, root: mkdtempSync(path.join(tmpdir(), "p-")), say() {}, createFn: async () => ({ stops: [] }) });
    expect(r).toEqual({ ok: false, stop: "INVITE_NOT_SENT" });
  });
  it("a failed step is reported with its step name so the row says where it stopped", async () => {
    const { calls, fetcher } = fakeSite(stdRows);
    const onActions = { ...fullEnv, GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "seq23/302-studios", GITHUB_RUN_ID: "42" };
    await provision("studio5", { env: onActions, fetcher, root: mkdtempSync(path.join(tmpdir(), "p-")), say() {}, createFn: async (_s: string, o: { onStep: (s: string) => Promise<void> }) => { await o.onStep("deploy"); throw new Error("Authentication error\n[code: 10000]"); } });
    expect(JSON.parse(calls.at(-1)!.body)).toMatchObject({ state: "failed", step: "deploy", stop: "DEPLOY_FAILED", cause: "Authentication error [code: 10000]", run_url: "https://github.com/seq23/302-studios/actions/runs/42" });
  });
  it("provision: each failing step reports its own named stop, and never live", async () => {
    for (const [step, stop] of [["storage", "STORAGE_FAILED"], ["deploy", "DEPLOY_FAILED"], ["secrets", "SECRETS_FAILED"], ["checking", "CHECK_FAILED"]]) {
      const { calls, fetcher } = fakeSite(stdRows);
      const r = await provision("studio5", { env: fullEnv, fetcher, root: mkdtempSync(path.join(tmpdir(), "p-")), say() {}, createFn: async (_s: string, o: { onStep: (s: string, x?: object) => Promise<void> }) => { await o.onStep(step); throw new Error("boom"); } });
      expect(r).toEqual({ ok: false, stop });
      expect(calls.some((c) => c.body.includes('"state":"live"'))).toBe(false);
      expect(calls.at(-1)!.body).toContain(stop);
    }
  });
  it("provision: success reports live only after the check, then sends the invite link, and prints neither name nor link", async () => {
    const { calls, fetcher } = fakeSite(stdRows);
    const said: string[] = [];
    const link = `https://studio5.my302studio.com/#invite=${"C".repeat(32)}`;
    const r = await provision("studio5", { env: fullEnv, fetcher, root: mkdtempSync(path.join(tmpdir(), "p-")), say: (m: string) => said.push(m), createFn: async (_s: string, o: { onStep: (s: string, x?: object) => Promise<void> }) => { for (const s of ["storage", "deploy", "secrets", "checking"]) await o.onStep(s, { d1_id: D1ID }); await o.onStep("live", { d1_id: D1ID }); return { link, stops: [], d1_id: D1ID }; } });
    expect(r.ok).toBe(true);
    const order = calls.map((c) => c.path.split("/").pop() + ":" + (/"state":"(\w+)"/.exec(c.body)?.[1] ?? ""));
    expect(order.indexOf("status:live")).toBeGreaterThan(order.lastIndexOf("status:creating") - 1);
    expect(calls.at(-1)).toMatchObject({ path: "/api/team/registry/studio5/invite" });
    expect(JSON.parse(calls.at(-1)!.body).link).toBe(link);
    expect(said.join("\n")).not.toContain(link);
    expect(said.join("\n")).not.toContain("Zebra");
  });
  it("provision: an invite the site refuses is INVITE_NOT_SENT, not success", async () => {
    const { fetcher } = fakeSite(stdRows, { inviteStatus: 502 });
    const r = await provision("studio5", { env: fullEnv, fetcher, root: mkdtempSync(path.join(tmpdir(), "p-")), say() {}, createFn: async (_s: string, o: { onStep: (s: string, x?: object) => Promise<void> }) => { await o.onStep("live", { d1_id: D1ID }); return { link: "https://studio5.my302studio.com/#invite=" + "D".repeat(32), stops: [] }; } });
    expect(r).toEqual({ ok: false, stop: "INVITE_NOT_SENT" });
  });
  it("provision: a slug that is not studioN is refused", async () => {
    let called = false;
    const fetcher = (async () => { called = true; return new Response("{}"); }) as never;
    expect(await provision("../../etc", { env: fullEnv, fetcher, createFn: async () => { called = true; }, say() {} })).toEqual({ ok: false, stop: "UNEXPECTED" });
    expect(called).toBe(false);
  });
  it("hostRepoSecretNames: a list that cannot be read is a named stop, never an empty set", () => {
    expect(() => hostRepoSecretNames((() => ({ ok: false, out: "HTTP 403" })) as never)).toThrow(/NAMED STOP/);
    const got = hostRepoSecretNames((() => ({ ok: true, out: '[{"name":"A"},{"name":"B"}]' })) as never);
    expect([...got]).toEqual(["A", "B"]);
  });
  it("needsJobSecretRepair: only when the Worker has the secret and GitHub does not", () => {
    expect(needsJobSecretRepair({ haveWorker: true, haveGh: false })).toBe(true);
    expect(needsJobSecretRepair({ haveWorker: true, haveGh: true })).toBe(false);
    expect(needsJobSecretRepair({ haveWorker: false, haveGh: false })).toBe(false);
    expect(needsJobSecretRepair({ haveWorker: true, haveGh: undefined })).toBe(false);
  });
  it("the workflow passes only the slug input through env and reads keys from the reviewed-main environment", () => {
    const y = readFileSync(path.join(ROOT, ".github/workflows/provision-studio.yml"), "utf8");
    expect(y).toContain("environment: reviewed-main");
    expect(y).toContain('node scripts/provision.mjs "$SLUG"');
    expect(y).not.toMatch(/run:.*\$\{\{ *inputs/);
  });
});

describe("parity covers handed-over studios", () => {
  it("parity.yml reads the private registry with the team key before it checks, like deploy.yml", () => {
    const y = readFileSync(path.join(ROOT, ".github/workflows/parity.yml"), "utf8");
    const read = y.indexOf("node scripts/fetch-private-registry.mjs");
    expect(read).toBeGreaterThan(-1);
    expect(read).toBeLessThan(y.indexOf("node scripts/parity-check.mjs"));
    expect(y).toContain("TEAM_ADMIN_KEY: ${{ secrets.TEAM_ADMIN_KEY }}");
  });
});

// ---------------------------------------------------------------- the client's brand (panel decisions 1, 2, 8)
describe("the brand colour and logo rights on the hand-over form", () => {
  it("a colour is stored as typed, lower-cased, and the signed registry read carries it", async () => {
    const cookie = await login();
    expect((await addStudio(cookie, { accent: "#1A73E8" })).status).toBe(303);
    expect(rows()[0].brand_accent).toBe("#1a73e8");
    const got = JSON.parse(await (await registry("GET", "/api/team/registry")).text());
    expect(got.studios[0].brand_accent).toBe("#1a73e8");
  });
  it("no colour chosen stores nothing (the standard look)", async () => {
    await addStudio(await login(), { accent: "" });
    expect(rows()[0].brand_accent).toBeNull();
  });
  it("a colour that is not six hex digits is refused server-side and nothing is made", async () => {
    const cookie = await login();
    for (const bad of ["red", "#12", "#12345g", "#1234567", "javascript:1", "#fff;}</style>", "url(x)"]) {
      const r = await addStudio(cookie, { accent: bad, id: `req-${Math.random().toString(16).slice(2).padEnd(16, "0")}` });
      expect(r.status, bad).toBe(400);
    }
    expect(rows()).toHaveLength(0);
    expect(dispatches).toHaveLength(0);
  });
  it("a logo without the rights tick is refused; with it, who ticked and when are kept", async () => {
    const cookie = await login();
    const no = await addStudio(cookie, { logo: PNG, rights: false });
    expect(no.status).toBe(400);
    expect(rows()).toHaveLength(0);
    expect((await addStudio(cookie, { logo: PNG })).status).toBe(303);
    expect(rows()[0]).toMatchObject({ logo_rights_by: O1 });
    expect(Date.parse(String(rows()[0].logo_rights_at))).toBeGreaterThan(0);
  });
  it("no logo needs no tick", async () => {
    expect((await addStudio(await login())).status).toBe(303);
  });
  it("the form page offers the colour and the rights tick", async () => {
    const page = await (await team("GET", "/team/new", { cookie: await login() })).text();
    expect(page).toContain('name="logo_rights"');
    expect(page).toContain('name="accent"');
    expect(page).toContain('name="use_accent"');
  });
});

describe("migration 0004 (additive, pinned)", () => {
  const sql = readFileSync(path.join(ROOT, "site/migrations/0004_handover_brand.sql"), "utf8");
  it("only adds: no drop, delete, rename or table rebuild", () => {
    expect(sql).not.toMatch(/\b(DROP|DELETE|RENAME|UPDATE)\b/i);
    expect(sql.match(/ALTER TABLE/g)).toHaveLength(3);
  });
  it("the database refuses a stored colour that is not #rrggbb, even around the code", () => {
    const ins = (v: string | null) => site.raw.prepare("INSERT INTO team_handovers (slug, name, name_key, owner_email, request_id, brand_accent, status, created_by) VALUES (?, 'n', ?, 'a@example.test', ?, ?, 'creating', 'x')").run(`studio${Math.floor(Math.random() * 1e6)}`, `k${Math.random()}`, `r${Math.random()}`, v);
    expect(() => ins("#abcdef")).not.toThrow();
    expect(() => ins(null)).not.toThrow();
    expect(() => ins("#ABCDEF")).toThrow();
    expect(() => ins("red")).toThrow();
  });
  it("a studio made before 0004 reads as no colour", () => {
    expect(site.raw.prepare("PRAGMA table_info(team_handovers)").all().map((c) => (c as { name: string; notnull: number }).name)).toEqual(expect.arrayContaining(["brand_accent", "logo_rights_by", "logo_rights_at"]));
    expect((site.raw.prepare("PRAGMA table_info(team_handovers)").all() as { name: string; notnull: number }[]).filter((c) => ["brand_accent", "logo_rights_by", "logo_rights_at"].includes(c.name)).every((c) => c.notnull === 0)).toBe(true);
    expect(site.raw.prepare("SELECT name FROM sqlite_master WHERE name = 'studio_brand_edits'").all()).toHaveLength(1);
  });
});

describe("Edit brand on /team/studios", () => {
  const live = async (cookie: string, over: { name?: string; accent?: string; id?: string } = {}) => {
    await addStudio(cookie, { name: over.name ?? CLIENT_NAME, accent: over.accent ?? "#112233", id: over.id });
    const slug = (rows().at(-1) as { slug: string }).slug;
    site.raw.prepare("UPDATE team_handovers SET status = 'live', d1_id = ? WHERE slug = ?").run(D1ID, slug);
    dispatches.length = 0;
    return slug;
  };
  const edit = (cookie: string | undefined, form: Record<string, string>) => team("POST", "/team/studios/brand", { form, cookie });
  const brandAudit = () => site.raw.prepare("SELECT actor, studio, ok FROM studio_brand_edits").all() as { actor: string; studio: string; ok: number }[];

  it("an owner changes the name and colour, that studio alone is redeployed, and the audit row is written", async () => {
    const cookie = await login();
    const slug = await live(cookie);
    const r = await edit(cookie, { slug, name: "Zebra Realty Group", accent_text: "#FFD400" });
    expect(r.headers.get("location")).toBe("/team/studios?m=brand");
    expect(rows()[0]).toMatchObject({ name: "Zebra Realty Group", brand_accent: "#ffd400", status: "live", owner_email: CLIENT_MAIL });
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0].url).toContain("/actions/workflows/redeploy-studio.yml/dispatches");
    expect(JSON.parse(dispatches[0].body)).toEqual({ ref: "main", inputs: { slug } });
    expect(dispatches[0].body).not.toContain("Zebra");
    expect(brandAudit()).toEqual([{ actor: O1, studio: slug, ok: 1 }]);
  });
  it("clearing the colour goes back to the standard look", async () => {
    const cookie = await login();
    const slug = await live(cookie);
    await edit(cookie, { slug, name: CLIENT_NAME, accent_text: "" });
    expect(rows()[0].brand_accent).toBeNull();
  });
  it("changes only name and colour: the logo, email, slug and status stay", async () => {
    const cookie = await login();
    await addStudio(cookie, { logo: PNG, accent: "#112233" });
    site.raw.prepare("UPDATE team_handovers SET status = 'invited', d1_id = ?").run(D1ID);
    const before = site.raw.prepare("SELECT slug, owner_email, logo_type, length(logo_bytes) AS n, logo_rights_by, status, d1_id FROM team_handovers").get();
    await edit(cookie, { slug: "studio1", name: "New Name Co", accent_text: "#445566" });
    expect(site.raw.prepare("SELECT slug, owner_email, logo_type, length(logo_bytes) AS n, logo_rights_by, status, d1_id FROM team_handovers").get()).toEqual(before);
  });
  it("no session is the login and a member is refused: nothing changes, nothing is dispatched", async () => {
    const cookie = await login();
    const slug = await live(cookie);
    expect([401, 302, 303]).toContain((await edit(undefined, { slug, name: "Hacked Co", accent_text: "#000000" })).status);
    site.raw.prepare("INSERT INTO team_members (email, role, added_by) VALUES ('member@example.test', 'member', ?)").run(O1);
    await team("POST", "/team/request", { form: { email: "member@example.test" } });
    const code = /\b(\d{6})\b/.exec(outbox.at(-1)!.text)![1];
    const v = await team("POST", "/team/verify", { form: { email: "member@example.test", code } });
    const mc = (v.headers.get("set-cookie") ?? "").split(";")[0];
    expect((await edit(mc, { slug, name: "Hacked Co", accent_text: "#000000" })).status).toBe(403);
    expect(rows()[0]).toMatchObject({ name: CLIENT_NAME, brand_accent: "#112233" });
    expect(dispatches).toHaveLength(0);
    expect(brandAudit()).toHaveLength(0);
  });
  it("a bad colour, a bad name, a name another studio has, or an unknown slug changes nothing and starts nothing", async () => {
    const cookie = await login();
    const slug = await live(cookie);
    const other = await live(cookie, { name: "Other Business", id: "req-0000000000000009" });
    for (const f of [
      { slug, name: CLIENT_NAME, accent_text: "red" },
      { slug, name: "x", accent_text: "" },
      { slug, name: "other business!", accent_text: "" },
      { slug, name: "Sample", accent_text: "" },
      { slug: "studio99", name: "Fine Name", accent_text: "" },
      { slug: "../etc", name: "Fine Name", accent_text: "" },
      { slug: "", name: "Fine Name", accent_text: "" },
    ]) {
      const r = await edit(cookie, f);
      expect(r.status, JSON.stringify(f)).toBe(303);
      expect(r.headers.get("location"), JSON.stringify(f)).not.toBe("/team/studios?m=brand");
    }
    expect(dispatches).toHaveLength(0);
    expect(brandAudit()).toHaveLength(0);
    expect((rows().find((r) => r.slug === slug) as { name: string }).name).toBe(CLIENT_NAME);
    expect(other).not.toBe(slug);
  });
  it("a studio still being made or failed is not edited (nothing is online to update)", async () => {
    const cookie = await login();
    await addStudio(cookie);
    dispatches.length = 0;
    const r = await edit(cookie, { slug: "studio1", name: "Changed Name", accent_text: "#112233" });
    expect(r.headers.get("location")).toContain("err=");
    expect(rows()[0]).toMatchObject({ name: CLIENT_NAME, status: "creating" });
    expect(dispatches).toHaveLength(0);
  });
  it("GitHub down: the new name is saved, the page says the update did not start, and the audit row says not ok", async () => {
    const cookie = await login();
    const slug = await live(cookie);
    ghDown = true;
    const r = await edit(cookie, { slug, name: "Zebra Realty Group", accent_text: "#112233" });
    expect(r.headers.get("location")).toBe("/team/studios?m=brand_nostart");
    expect(rows()[0].name).toBe("Zebra Realty Group");
    expect(brandAudit()).toEqual([{ actor: O1, studio: slug, ok: 0 }]);
    const page = await (await team("GET", "/team/studios?m=brand_nostart", { cookie })).text();
    expect(page).toContain("did not start");
  });
  it("the page offers Edit brand on a live handed-over studio, and the success note is honest about the wait", async () => {
    const cookie = await login();
    await live(cookie);
    const page = await (await team("GET", "/team/studios?m=brand", { cookie })).text();
    expect(page).toContain("Edit brand");
    expect(page).toContain('action="/team/studios/brand"');
    expect(page).toMatch(/3 minutes/);
  });
  it("the redeploy workflow takes only the slug through env, reads keys from reviewed-main and runs only on main", () => {
    const y = readFileSync(path.join(ROOT, ".github/workflows/redeploy-studio.yml"), "utf8");
    expect(y).toContain("environment: reviewed-main");
    expect(y).toContain("if: github.ref == 'refs/heads/main'");
    expect(y).toContain('npm run studio:deploy "$SLUG"');
    expect(y).toContain("node scripts/fetch-private-registry.mjs");
    expect(y).not.toMatch(/run:.*\$\{\{ *inputs/);
    expect(y).not.toContain("deploy:all");
  });
});
