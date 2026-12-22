// A 302 client connects only Buffer and their channels (plan gap 21 Dec 2026), plus her own AI key if she wants
// (her words 22 Dec 2026). Pinned on the Worker: Setup lists and saves only Buffer, Connect takes no other key,
// the practice labels never name a service she cannot connect; a host studio is unchanged.
import { describe, expect, it } from "vitest";
import { CLIENT_CONNECTS, mayConnect } from "@shared/connectOnly";
import { SETUP_STEPS } from "@shared/setup";
import { unusedServices } from "@worker/lib/practice";

const client = { STUDIO_KIND: "client", PHOTO_POSTS: "" };
const host = { STUDIO_KIND: "host-accounts", PHOTO_POSTS: "" };

describe("a client connects only Buffer and her channels", () => {
  it("Setup leaves out every service but Buffer for a client, nothing for a host studio", () => {
    const unused = unusedServices(client);
    expect(SETUP_STEPS.filter((s) => !unused.has(s.id)).map((s) => s.id)).toEqual(["buffer"]);
    expect(unusedServices(host).size).toBe(0);
  });
  it("Connect takes only Buffer, YouTube and her own Claude, OpenAI or Gemini key", () => {
    for (const s of ["buffer", "youtube", "anthropic", "openai", "gemini"]) expect(mayConnect(client, s)).toBe(true);
    for (const s of ["openrouter", "firecrawl", "hunter", "elevenlabs", "resend", "github", "submagic"]) expect(mayConnect(client, s)).toBe(false);
    for (const s of ["openrouter", "firecrawl", "elevenlabs"]) expect(mayConnect(host, s)).toBe(true);
    expect([...CLIENT_CONNECTS].sort()).toEqual(["anthropic", "buffer", "gemini", "openai", "youtube"]);
  });
});

import { Hono } from "hono";
import type { Env, Vars } from "@worker/env";
import { setup as setupRoute } from "@worker/routes/setup";
import { connections as connectionsRoute } from "@worker/routes/connections";
import { sqliteD1 } from "./helpers/sqlite-d1";
import { ownerCookie } from "./helpers/owner-session";

describe("the Worker refuses what a client cannot connect", () => {
  it("Setup and Connect answer 404 for every service but Buffer, YouTube and her own AI", async () => {
    const app = new Hono<{ Bindings: Env; Variables: Vars }>();
    app.route("/api/setup", setupRoute);
    app.route("/api/connections", connectionsRoute);
    const env = { DB: sqliteD1().DB, FAKE_SERVICES: "1", STUDIO_KIND: "client", PHOTO_POSTS: "", OWNER_EMAIL: "owner@example.test", SESSION_SECRET: "session-secret-for-tests", SECRETS_KEY: "YcLVEjArFviauClfN6thsYumeyr3wqfUT9D2VnMNTm0=", PUBLIC_BASE_URL: "https://acme.example.test" } as unknown as Env;
    const call = async (method: string, p: string, body?: unknown) =>
      app.request(`https://acme.example.test${p}`, { method, headers: { "content-type": "application/json", cookie: await ownerCookie(env) }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    const view = (await (await call("GET", "/api/setup")).json()) as { steps: { id: string }[] };
    expect(view.steps.map((s) => s.id)).toEqual(["buffer"]);
    expect((view as unknown as { job_secret: unknown }).job_secret).toBeNull();
    expect((await call("POST", "/api/setup/openrouter/save", { fields: { key: "sk-or-x" } })).status).toBe(404);
    expect((await call("POST", "/api/setup/firecrawl/test", { fields: { key: "fc-x" } })).status).toBe(404);
    expect((await call("POST", "/api/connections/openrouter/key", { key: "sk-or-x" })).status).toBe(404);
    expect((await call("POST", "/api/connections/elevenlabs/key", { key: "x" })).status).toBe(404);
    expect((await call("POST", "/api/connections/buffer/key", { key: "x" })).status).not.toBe(404);
  });
});
