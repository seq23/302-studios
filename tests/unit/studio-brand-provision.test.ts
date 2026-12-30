// Provisioning copies the hand-over logo into the client's own studio (panel Decision 5), over real SQL (node:sqlite on the
// studio migrations). A fake site answers the signed logo route; a fake bucket records puts. Nothing reaches a network.
import { beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error plain .mjs, no types
import { copyBrandLogo, currentLogoKey, LOGO_KEY, sniffImageType, WRITE_SQL } from "../../scripts/lib/brand-logo.mjs";
// @ts-expect-error plain .mjs, no types
import { provision } from "../../scripts/provision.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1";

const KEY = "k".repeat(40);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
let raw: ReturnType<typeof sqliteD1>["raw"];
let puts: { key: string; type: string; bytes: Uint8Array }[];
let said: string[];

const tools = (over: { put?: (k: string, b: Uint8Array, t: string) => Promise<void>; sql?: (q: string) => Promise<string> } = {}) => ({
  put: over.put ?? (async (key: string, bytes: Uint8Array, type: string) => void puts.push({ key, type, bytes })),
  sql:
    over.sql ??
    (async (q: string) => {
      if (/^\s*SELECT/i.test(q)) return JSON.stringify([{ results: raw.prepare(q).all(), success: true }]);
      raw.exec(q);
      return "[]";
    }),
});
const site = (status: number, body: Uint8Array | null = PNG) => (async () => new Response(status === 200 ? body : "{}", { status })) as never;
const rules = () => JSON.parse((raw.prepare("SELECT value FROM settings WHERE key='studio_rules'").get() as { value: string }).value);
const setRules = (o: object) => raw.prepare("INSERT INTO settings (key, value) VALUES ('studio_rules', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(o));
const run = (over = {}, f = site(200)) => copyBrandLogo("studio9", { key: KEY, fetcher: f, say: (m: string) => void said.push(m), ...tools(over) });

beforeEach(() => {
  raw = sqliteD1().raw;
  raw.exec("DELETE FROM settings WHERE key='studio_rules'");
  puts = [];
  said = [];
});

describe("copyBrandLogo", () => {
  it("copies the logo to brand/logo/handover and points the rules at it (rules the studio already has are kept)", async () => {
    setRules({ cta_phrases: ["Book now"], bar: 80 });
    expect(await run()).toEqual({ copied: true, why: null });
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ key: LOGO_KEY, type: "image/png" });
    expect(rules()).toEqual({ cta_phrases: ["Book now"], bar: 80, logo_r2_key: LOGO_KEY });
  });

  it("a studio with no saved rules gets a row holding just the logo key", async () => {
    await run();
    expect(rules()).toEqual({ logo_r2_key: LOGO_KEY });
  });

  it("a second provision never overwrites: a logo the client already has is untouched and nothing is uploaded", async () => {
    setRules({ logo_r2_key: "brand/logo/upl_theirs" });
    expect(await run()).toEqual({ copied: false, why: "already_set" });
    expect(puts).toEqual([]);
    expect(rules().logo_r2_key).toBe("brand/logo/upl_theirs");
    await run();
    expect(rules().logo_r2_key).toBe("brand/logo/upl_theirs");
  });

  it("run twice on a fresh studio: copied once, then left alone", async () => {
    await run();
    expect(await run()).toEqual({ copied: false, why: "already_set" });
    expect(puts).toHaveLength(1);
  });

  it("no logo handed over (404): nothing is uploaded or changed, and it is not an error", async () => {
    expect(await run({}, site(404))).toEqual({ copied: false, why: "no_logo" });
    expect(puts).toEqual([]);
    expect(raw.prepare("SELECT 1 FROM settings WHERE key='studio_rules'").get()).toBeUndefined();
  });

  it("outages never throw and never half-write: the site down, the bucket down, the rules unreadable", async () => {
    expect((await run({}, site(500))).copied).toBe(false);
    expect((await run({}, (async () => { throw new Error("net down"); }) as never)).copied).toBe(false);
    expect((await run({ put: async () => { throw new Error("r2 down"); } })).copied).toBe(false);
    expect(raw.prepare("SELECT 1 FROM settings WHERE key='studio_rules'").get()).toBeUndefined(); // put failed: the key is not pointed at an object that is not there
    expect((await run({ sql: async () => { throw new Error("d1 down"); } })).copied).toBe(false);
    // rules that cannot be read are "unknown": skipped for that reason, never taken for "no logo yet" and never for "already set"
    expect(await run({ sql: async () => "garbled output" })).toEqual({ copied: false, why: "could not read the studio's rules" });
    expect(puts).toEqual([]);
    expect(said.every((m) => !m.includes("Boutique"))).toBe(true);
  });

  it("the write itself never replaces a key that is already there, even if the read before it was stale (a race)", async () => {
    setRules({ logo_r2_key: "brand/logo/theirs" });
    raw.exec(WRITE_SQL);
    expect(rules().logo_r2_key).toBe("brand/logo/theirs");
    setRules({ logo_r2_key: "" });
    raw.exec(WRITE_SQL);
    expect(rules().logo_r2_key).toBe(LOGO_KEY);
  });

  it("bytes that are not a picture are refused, whatever the site said", async () => {
    expect((await run({}, site(200, new TextEncoder().encode("<html><script>1</script></html>")))).copied).toBe(false);
    expect(puts).toEqual([]);
  });

  it("sniffs by bytes: png, jpeg, webp, svg; an empty or HTML body is nothing", () => {
    expect(sniffImageType(PNG)).toBe("image/png");
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImageType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImageType(new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="x"/>'))).toBe("image/svg+xml");
    expect(sniffImageType(new Uint8Array())).toBeNull();
    expect(sniffImageType(new TextEncoder().encode("<html>"))).toBeNull();
  });

  it("currentLogoKey: null and empty read as none, a key as the key, garbage as unknown", () => {
    expect(currentLogoKey('[{"results":[{"k":null}]}]')).toBe("");
    expect(currentLogoKey('[{"results":[{"k":""}]}]')).toBe("");
    expect(currentLogoKey('[{"results":[{"k":"brand/logo/a"}]}]')).toBe("brand/logo/a");
    expect(currentLogoKey('[{"results":[],"success":true}]')).toBe(""); // no rules saved yet
    expect(currentLogoKey("garbled")).toBeUndefined();
    expect(currentLogoKey("")).toBeUndefined();
  });
});

describe("provision() with a logo", () => {
  const env = Object.fromEntries(["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "PLATFORM_OPENROUTER_API_KEY", "GITHUB_DISPATCH_TOKEN", "DEVELOPER_EMAIL", "GH_TOKEN"].map((k) => [k, "x"])) as Record<string, string>;
  env.TEAM_ADMIN_KEY = KEY;
  const link = "https://studio9.my302studio.com/#invite=" + "E".repeat(32);
  const fakeSite = (logo: () => Response) =>
    (async (url: string) => {
      const p = new URL(url).pathname;
      if (p === "/api/team/registry") return new Response(JSON.stringify({ studios: [{ slug: "studio9", name: "Example Boutique", status: "creating", d1_id: null, brand_accent: "#e91e63" }] }));
      if (p.endsWith("/logo")) return logo();
      return new Response("{}");
    }) as never;
  const go = (f: never, lt?: object) => provision("studio9", { env, fetcher: f, root: mkdtempSync(path.join(tmpdir(), "p-")), say: (m: string) => void said.push(m), createFn: async () => ({ link }), ...(lt ? { logoTools: lt } : {}) });

  it("copies the logo before the invite goes out, and the studio is ok", async () => {
    expect(await go(fakeSite(() => new Response(PNG)), tools())).toEqual({ ok: true, stop: null });
    expect(puts).toHaveLength(1);
    expect(rules().logo_r2_key).toBe(LOGO_KEY);
  });

  it("a logo that fails to copy does NOT fail the studio: still ok, invite still sent, the reason is logged", async () => {
    const r = await go(fakeSite(() => new Response(PNG)), tools({ put: async () => { throw new Error("r2 down"); } }));
    expect(r).toEqual({ ok: true, stop: null });
    expect(said.some((m) => m.includes("logo not copied"))).toBe(true);
  });

  it("a repair run with the invite held never calls the invite route; a normal run calls it once", async () => {
    const posts: string[] = [];
    const site = fakeSite(() => new Response(PNG)) as unknown as (u: string, i?: RequestInit) => Promise<Response>;
    const spy = (async (u: string, i?: RequestInit) => (new URL(String(u)).pathname.endsWith("/invite") && posts.push(String(u)), site(u, i))) as never;
    const run = (extra: object) => provision("studio9", { env: { ...env, ...extra }, fetcher: spy, root: mkdtempSync(path.join(tmpdir(), "p-")), say: (m: string) => void said.push(m), createFn: async () => ({ link }) });
    expect(await run({ SEND_INVITE: "false" })).toEqual({ ok: true, stop: null });
    expect(posts).toHaveLength(0);
    expect(said.some((m) => m.includes("invite held"))).toBe(true);
    expect(await run({ SEND_INVITE: "true" })).toEqual({ ok: true, stop: null });
    expect(posts).toHaveLength(1);
  });

  it("no storage tools at all: still ok", async () => {
    expect(await go(fakeSite(() => new Response(PNG)))).toEqual({ ok: true, stop: null });
  });
});
