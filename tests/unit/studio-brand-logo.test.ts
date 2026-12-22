// The client's own logo in their studio, through the real Worker on an in-memory D1 and R2 (panel Decisions 6, 7, 10).
import { beforeEach, describe, expect, it } from "vitest";
import worker from "@worker/index";
import type { Env } from "@worker/env";
import { sqliteD1 } from "./helpers/sqlite-d1";
import { memoryR2 } from "./helpers/r2-memory";

const BASE = "https://studio.example";
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const INDEX = '<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Studio</title></head><body></body></html>';
const ASSETS = { fetch: async (r: Request) => new Response(new URL(r.url).pathname === "/app.js" ? "console.log(1)" : INDEX, { headers: { "content-type": new URL(r.url).pathname === "/app.js" ? "text/javascript" : "text/html" } }) };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const SVG = new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>');
let env: Env;
let files: ReturnType<typeof memoryR2>["FILES"];

function makeEnv(name = "Example Boutique"): Env {
  const d = sqliteD1();
  files = memoryR2().FILES;
  return { DB: d.DB, FILES: files, ASSETS, APP_NAME: name, OWNER_NAME: "", OWNER_EMAIL: "owner@studio.example", STUDIO_SLUG: "studio9", FAKE_SERVICES: "1", PUBLIC_BASE_URL: BASE, GITHUB_REPO: "", AUDIENCE_TIMEZONE: "America/Chicago", ENV_NAME: "dev", AUTH_MODE: "code", SESSION_SECRET: "s", SECRETS_KEY: "YcLVEjArFviauClfN6thsYumeyr3wqfUT9D2VnMNTm0=", JOB_SHARED_SECRET: "j" } as unknown as Env;
}
const get = (p: string) => worker.fetch(new Request(`${BASE}${p}`), env, ctx);
async function setLogo(key: string | null) {
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('studio_rules', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify({ logo_r2_key: key })).run();
}

describe("GET /api/studio/logo", () => {
  beforeEach(() => void (env = makeEnv()));

  it("no logo: 404, and /api/studio says logo:false", async () => {
    expect((await get("/api/studio/logo")).status).toBe(404);
    expect(((await (await get("/api/studio")).json()) as { logo: boolean }).logo).toBe(false);
  });

  it("a PNG is served as image/png with nosniff and a strict CSP, public (no sign-in)", async () => {
    await files.put("brand/logo/handover", PNG);
    await setLogo("brand/logo/handover");
    const r = await get("/api/studio/logo");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(PNG);
    expect(((await (await get("/api/studio")).json()) as { logo: boolean }).logo).toBe(true);
  });

  it("an SVG is served as an image (image/svg+xml), never as HTML", async () => {
    await files.put("brand/logo/handover", SVG, { httpMetadata: { contentType: "text/html" } });
    await setLogo("brand/logo/handover");
    const r = await get("/api/studio/logo");
    expect(r.headers.get("content-type")).toBe("image/svg+xml");
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("the type comes from the bytes: an object that is not a picture (stored as image/png) is 404, not served", async () => {
    await files.put("brand/logo/handover", new TextEncoder().encode("<html><script>alert(1)</script></html>"), { httpMetadata: { contentType: "image/png" } });
    await setLogo("brand/logo/handover");
    expect((await get("/api/studio/logo")).status).toBe(404);
    expect(((await (await get("/api/studio")).json()) as { logo: boolean }).logo).toBe(false);
  });

  it("a logo key whose object is missing (a failed copy) is 404 and logo:false: the name mark shows, nothing errors", async () => {
    await setLogo("brand/logo/handover");
    expect((await get("/api/studio/logo")).status).toBe(404);
    expect(((await (await get("/api/studio")).json()) as { logo: boolean }).logo).toBe(false);
  });

  it("storage down: /api/studio still answers with the name and logo:false", async () => {
    await setLogo("brand/logo/handover");
    (env as { FILES: unknown }).FILES = { get: async () => { throw new Error("r2 down"); } };
    const r = await get("/api/studio");
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ appName: "Example Boutique", logo: false });
  });
});

describe("the page title is the studio's name (Decision 10)", () => {
  it("GET / carries the name in <title> and the home-screen name, escaped; other files pass through", async () => {
    env = makeEnv(`Tom & Jerry's <b>"Shop"`);
    const html = await (await get("/")).text();
    expect(html).toContain("<title>Tom &amp; Jerry&#39;s &lt;b&gt;&quot;Shop&quot;</title>");
    expect(html).toContain('<meta name="apple-mobile-web-app-title" content="Tom &amp; Jerry&#39;s &lt;b&gt;&quot;Shop&quot;" />');
    expect(html).not.toContain("<title>Studio</title>");
    expect(html).not.toContain("<b>");
    expect(await (await get("/app.js")).text()).toBe("console.log(1)");
  });

  it("an app route (deep link) gets the name too", async () => {
    env = makeEnv();
    expect(await (await get("/clips")).text()).toContain("<title>Example Boutique</title>");
  });
});
