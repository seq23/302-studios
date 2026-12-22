// 22 Dec 2026 (owner): "i just want the cheapest most capable model to do the work but clients can sign in
// with their own claude or openai or gemini if they want". A client studio runs on 302's OpenRouter key
// (PLATFORM_OPENROUTER_API_KEY) and its cheapest capable model; a client's own Anthropic / OpenAI / Gemini API
// key, when pasted on Connect, is asked first, and when it fails 302's AI answers and the studio screen says so.
// Driven through the real key readers, the real LLM client and the real signed job routes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import type { Env } from "@worker/env";
import { hydrate } from "@worker/lib/practice";
import { getConnectionSecret, listConnections, saveConnection } from "@worker/lib/connections";
import { hostBase, platformKeyFor } from "@worker/lib/hostKeys";
import { getLlm } from "@worker/services/openrouter";
import { checkOwnKey, getOwnAi, ownBody, ownComplete, ownFailure, redact } from "@worker/services/ownAi";
import { jobs as jobRoutes } from "@worker/routes/jobs";
import { hmacHex } from "@worker/lib/crypto";
import { OWN_AI, PAID_PINNED } from "@shared/models";
import { sqliteD1 } from "./helpers/sqlite-d1";
import { memoryR2 } from "./helpers/r2-memory";
// @ts-expect-error plain .mjs module
import { secretPlan } from "../../scripts/studio.mjs";
import { fixtureRegistry } from "./helpers/registry";

const root = path.resolve(__dirname, "../..");
const BASE = "https://studio.example";
const KEY = "YcLVEjArFviauClfN6thsYumeyr3wqfUT9D2VnMNTm0=";
const PLATFORM = "sk-or-v1-platformplatformplatform";
const THEIRS = "sk-ant-api03-theirtheirtheirtheir";

function studio(over: Record<string, unknown> = {}): Env {
  return {
    DB: sqliteD1().DB,
    FILES: memoryR2().FILES,
    APP_NAME: "Studio",
    OWNER_NAME: "",
    OWNER_EMAIL: "owner@owner.example",
    STUDIO_SLUG: "sample2",
    STUDIO_KIND: "client",
    HOST_KEYS: "",
    PLATFORM_OPENROUTER_API_KEY: PLATFORM,
    FAKE_SERVICES: "0",
    PUBLIC_BASE_URL: BASE,
    GITHUB_REPO: "",
    AUDIENCE_TIMEZONE: "America/Chicago",
    ENV_NAME: "production",
    AUTH_MODE: "code",
    SESSION_SECRET: "s",
    SECRETS_KEY: KEY,
    JOB_SHARED_SECRET: "jsec",
    ...over,
  } as unknown as Env;
}

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
let sent: Sent[];
let respond: (s: Sent) => Response;
const orOk = (text = '{"ok":1}') => new Response(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: "stop" }] }), { status: 200 });
beforeEach(() => {
  sent = [];
  respond = () => orOk();
  vi.stubGlobal("fetch", async (u: string | URL | Request, init?: RequestInit) => {
    const s: Sent = { url: String(u instanceof Request ? u.url : u), headers: Object.fromEntries(new Headers(init?.headers as HeadersInit).entries()), body: init?.body ? JSON.parse(String(init.body)) : {} };
    sent.push(s);
    return respond(s);
  });
});
afterEach(() => vi.unstubAllGlobals());

const ask = (llm: Awaited<ReturnType<typeof getLlm>>) => llm.complete({ system: "s", user: "u", json: true });
const connOf = async (env: Env, service: string) => (await listConnections(env)).find((c) => c.service === service);

describe("302's key reaches a client studio, and only a client studio", () => {
  it("a client studio's AI key is 302's platform key, shown as connected for it", async () => {
    const env = await hydrate(studio());
    expect(await getConnectionSecret(env, "openrouter")).toBe(PLATFORM);
    expect(await connOf(env, "openrouter")).toMatchObject({ status: "ok", meta: { host: true } });
    expect((await hydrate(studio())).PRACTICE ?? []).not.toContain("openrouter");
  });

  it("a client studio with no platform secret is in practice mode, never a half-working key", async () => {
    const env = await hydrate(studio({ PLATFORM_OPENROUTER_API_KEY: undefined }));
    expect(await getConnectionSecret(env, "openrouter")).toBeNull();
    expect(env.PRACTICE).toContain("openrouter");
  });

  it("the demo never gets it, even when the secret is on its Worker", async () => {
    const raw = studio({ DEMO_MODE: "1" });
    expect(platformKeyFor(raw)).toBeNull();
    expect(hostBase(raw).OPENROUTER_API_KEY).toBeUndefined();
    expect(await getConnectionSecret(await hydrate(raw), "openrouter")).toBeNull();
  });

  it("a host-accounts studio keeps its own host key, never the platform one", async () => {
    const raw = studio({ STUDIO_KIND: "host-accounts", HOST_KEYS: "OPENROUTER_API_KEY", OPENROUTER_API_KEY: "sk-or-host" });
    expect(platformKeyFor(raw)).toBeNull();
    expect(await getConnectionSecret(await hydrate(raw), "openrouter")).toBe("sk-or-host");
  });

  it("studio creation binds it for a client and never for the demo", () => {
    const client = fixtureRegistry().studios.find((s: { kind: string }) => s.kind === "client");
    expect(secretPlan(client).PLATFORM_OPENROUTER_API_KEY).toBe("file:PLATFORM_OPENROUTER_API_KEY");
    const demo = JSON.parse(readFileSync(path.join(root, "studios/demo.json"), "utf8"));
    expect(secretPlan(demo)).toEqual({});
  });
});

describe("the cheapest capable model, chosen only in shared/models.json", () => {
  it("302's key asks the paid model first; the free chain answers when it fails", async () => {
    const llm = await getLlm(await hydrate(studio()));
    respond = (s) => (s.body.model === PAID_PINNED.words[0] ? new Response("{}", { status: 400 }) : orOk('{"free":1}'));
    const r = await ask(llm);
    expect(sent[0].body.model).toBe(PAID_PINNED.words[0]);
    expect(r).toMatchObject({ ok: true, text: '{"free":1}' });
    expect(sent.length).toBeGreaterThan(1);
  });

  it("a client's own pasted OpenRouter key never asks a paid model (it could bill her)", async () => {
    const env = await hydrate(studio());
    await saveConnection(env, "openrouter", "sk-or-v1-clientsown", "ok", {});
    const llm = await getLlm(await hydrate(env));
    await ask(llm);
    expect(sent.map((s) => s.body.model)).not.toContain(PAID_PINNED.words[0]);
    expect(sent[0].headers.authorization).toBe("Bearer sk-or-v1-clientsown");
  });

  it("the demo asks no paid model and no own provider", async () => {
    const env = await hydrate(studio({ DEMO_MODE: "1", OPENROUTER_API_KEY: "sk-or-demo-free" }));
    await saveConnection(env, "anthropic", THEIRS, "ok", {});
    expect(await getOwnAi(env)).toBeNull();
    await ask(await getLlm(env));
    expect(sent.map((s) => s.url).every((u) => u.startsWith("https://openrouter.ai/"))).toBe(true);
    expect(sent.map((s) => s.body.model)).not.toContain(PAID_PINNED.words[0]);
  });

  it("no model id from models.json is typed anywhere else in the shipped code", () => {
    const ids = [...PAID_PINNED.words, ...PAID_PINNED.frames, ...Object.values(OWN_AI).map((p) => p.model)];
    const files: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = path.join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx|py|mjs)$/.test(n)) files.push(p);
      }
    };
    for (const d of ["worker", "app", "jobs", "shared"]) walk(path.join(root, d));
    const hits = files.filter((f) => !f.includes("/tests/") && ids.some((id) => readFileSync(f, "utf8").includes(id)));
    expect(hits.map((f) => path.relative(root, f))).toEqual([]);
  });
});

describe("a client's own Claude, OpenAI or Gemini API key", () => {
  it.each(["anthropic", "openai", "gemini"] as const)("%s: asked first at its own address, with its own header and its cheapest model", async (provider) => {
    const env = await hydrate(studio());
    await saveConnection(env, provider, "own-key-123456", "ok", {});
    respond = (s) =>
      s.url === OWN_AI[provider].url
        ? new Response(JSON.stringify(provider === "anthropic" ? { content: [{ type: "text", text: '{"mine":1}' }], stop_reason: "end_turn" } : { choices: [{ message: { content: '{"mine":1}' }, finish_reason: "stop" }] }), { status: 200 })
        : orOk();
    const r = await ask(await getLlm(await hydrate(env)));
    expect(r).toMatchObject({ ok: true, text: '{"mine":1}' });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(OWN_AI[provider].url);
    expect(sent[0].body.model).toBe(OWN_AI[provider].model);
    if (provider === "anthropic") expect(sent[0].headers["x-api-key"]).toBe("own-key-123456");
    else expect(sent[0].headers.authorization).toBe("Bearer own-key-123456");
  });

  it("the request body is each provider's current shape", () => {
    const m = { system: "s", user: "u", json: true, maxTokens: 500 };
    expect(ownBody("anthropic", m)).toMatchObject({ max_tokens: 500, messages: [{ role: "user", content: "u" }] });
    expect(ownBody("openai", m)).toMatchObject({ max_completion_tokens: 500, reasoning_effort: "none" });
    expect(ownBody("gemini", m)).toMatchObject({ max_tokens: 500 });
    for (const p of ["anthropic", "openai", "gemini"] as const) expect(JSON.stringify(ownBody(p, m))).toContain("only one JSON object");
  });

  it("a wrong or out-of-credit key falls back to 302's AI and the studio screen says so, without the key", async () => {
    const env = await hydrate(studio());
    await saveConnection(env, "anthropic", THEIRS, "ok", {});
    respond = (s) => (s.url === OWN_AI.anthropic.url ? new Response(JSON.stringify({ error: { message: `credit balance too low for ${THEIRS}` } }), { status: 402 }) : orOk('{"fallback":1}'));
    const r = await ask(await getLlm(await hydrate(env)));
    expect(r).toMatchObject({ ok: true, text: '{"fallback":1}' });
    expect(sent[0].url).toBe(OWN_AI.anthropic.url);
    expect(sent.at(-1)!.url).toContain("openrouter.ai");
    const card = await connOf(env, "anthropic");
    expect(card?.status).toBe("error");
    expect(card?.last_error).toMatch(/out of credit/i);
    expect(card?.last_error).toMatch(/302's AI is answering instead/);
    expect(JSON.stringify(await listConnections(env))).not.toContain(THEIRS);
    expect(JSON.stringify(r)).not.toContain(THEIRS);
  });

  it("a key that works again clears the red card", async () => {
    const env = await hydrate(studio());
    await saveConnection(env, "openai", "own-key-123456", "error", {}, "old failure");
    respond = (s) => (s.url === OWN_AI.openai.url ? new Response(JSON.stringify({ choices: [{ message: { content: '{"a":1}' }, finish_reason: "stop" }] })) : orOk());
    await ask(await getLlm(await hydrate(env)));
    expect(await connOf(env, "openai")).toMatchObject({ status: "ok" });
  });

  it("a key never appears in an error sentence, a redaction or a network failure", async () => {
    expect(redact(`bad ${THEIRS} and sk-abcdefgh12345678`, THEIRS)).not.toMatch(/sk-/);
    expect(ownFailure("openai", 401, JSON.stringify({ error: { message: `Incorrect API key provided: ${THEIRS}` } }), THEIRS)).not.toContain(THEIRS);
    vi.stubGlobal("fetch", async () => {
      throw new Error(`connect failed for ${THEIRS}`);
    });
    const r = await ownComplete("anthropic", THEIRS, { system: "s", user: "u" });
    expect(r.ok).toBe(false);
    expect(r.error).not.toContain(THEIRS);
  });

  it("Connect's check says a refused key is refused, and a good one is good", async () => {
    const env = studio();
    respond = () => new Response("", { status: 401 });
    expect((await checkOwnKey("gemini")(env, "x-key-123456")).ok).toBe(false);
    respond = () => new Response("{}", { status: 200 });
    expect((await checkOwnKey("gemini")(env, "x-key-123456")).ok).toBe(true);
    expect(sent.at(-1)!.headers["x-goog-api-key"]).toBe("x-key-123456");
  });

  it("the studio screen never gets the key back, however the connection is read", async () => {
    const env = await hydrate(studio());
    await saveConnection(env, "gemini", "AIzaSyTheirOwnKeyValue123456", "ok", {});
    expect(JSON.stringify(await listConnections(env))).not.toContain("AIzaSyTheirOwnKeyValue123456");
  });
});

describe("an OpenRouter outage", () => {
  it("says the AI is down and returns no text, never a made-up result", async () => {
    const llm = await getLlm(await hydrate(studio()));
    respond = () => new Response("upstream error", { status: 503 });
    const r = await ask(llm);
    expect(r.ok).toBe(false);
    expect(r.text).toBe("");
    expect(r.error).toMatch(/AI is down/i);
  });
});

describe("the signed job routes", () => {
  const app = new Hono<{ Bindings: Env }>();
  app.route("/api/jobs", jobRoutes);
  async function call(raw: Env, route: "spec" | "own-ai", body?: Record<string, unknown>) {
    await raw.DB.prepare("INSERT OR IGNORE INTO jobs (id, type, status, ref_id, nonce) VALUES ('job_a1', 'research', 'running', NULL, 'n_1')").run();
    const env = { ...(await hydrate(raw)), JOB_SHARED_SECRET: "jsec" } as Env;
    const ts = Math.floor(Date.now() / 1000);
    const text = body ? JSON.stringify(body) : "";
    const line = route === "spec" ? `${ts}.spec:job_a1` : `${ts}.${text}`;
    const headers = { "x-job-timestamp": String(ts), "x-job-signature": await hmacHex("jsec", line), "x-job-nonce": "n_1" };
    return app.request(`${BASE}/api/jobs/job_a1/${route}`, route === "spec" ? { headers } : { method: "POST", body: text, headers }, env);
  }

  it("the spec carries the paid model flag and the studio's own key only for a client with one", async () => {
    const raw = studio();
    const plain = (await (await call(raw, "spec")).json()) as { ai_models?: { paid?: boolean }; own_ai?: unknown };
    expect(plain.ai_models?.paid).toBe(true);
    expect(plain.own_ai).toBeUndefined();
    await saveConnection(raw, "openai", "own-key-123456", "ok", {});
    const withKey = (await (await call(raw, "spec")).json()) as { own_ai?: { provider: string; key: string } };
    expect(withKey.own_ai).toEqual({ provider: "openai", key: "own-key-123456", failed: false });
  });

  it("the demo's spec has no own key and no paid models, even with a key stored", async () => {
    const raw = studio({ DEMO_MODE: "1", OPENROUTER_API_KEY: "sk-or-demo-free" });
    await saveConnection(raw, "openai", "own-key-123456", "ok", {});
    const spec = (await (await call(raw, "spec")).json()) as { ai_models?: { paid?: boolean }; own_ai?: unknown };
    expect(spec.own_ai).toBeUndefined();
    expect(spec.ai_models?.paid).toBeFalsy();
  });

  it("a job's own-ai report turns the card red with a key-free sentence; a forged provider or a key the studio lacks is refused", async () => {
    const raw = studio();
    await saveConnection(raw, "gemini", "AIzaSyTheirOwnKeyValue123456", "ok", {});
    expect((await call(raw, "own-ai", { provider: "../../etc", ok: false })).status).toBe(400);
    expect((await call(raw, "own-ai", { provider: "anthropic", ok: false, message: "x" })).status).toBe(409);
    const res = await call(raw, "own-ai", { provider: "gemini", ok: false, message: "Google refused AIzaSyTheirOwnKeyValue123456 " + "x".repeat(900) });
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("AIza");
    const card = await connOf(raw, "gemini");
    expect(card?.status).toBe("error");
    expect(card?.last_error).not.toContain("AIza");
    expect(card!.last_error!.length).toBeLessThan(400);
    expect(card?.last_error).toMatch(/302's AI is answering instead/);
  });
});
