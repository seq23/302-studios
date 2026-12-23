// scripts/form-proof.mjs run end to end: the real team site handler and the real studio Worker, over the real
// migrations. A proof that passes on a broken form would be worthless, so each failure is shown too.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "@worker/index";
import type { Env } from "@worker/env";
import { handleTeam } from "../../site/src/team/app";
import { outbox, type TeamEnv } from "../../site/src/team/mail";
import { STUDIOS } from "../../site/src/team/studios";
// @ts-expect-error plain .mjs, no types
import { report, runProofs } from "../../scripts/form-proof.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1";
import { memoryR2 } from "./helpers/r2-memory";

const O1 = "owner-one@example.test";
const HARNESS = "test-harness-key-for-tests-0123456789abcdef";
const KEY = "team-admin-key-for-tests-0123456789abcdef";
const SECRET = "team-session-secret-for-tests-0123456789";
const BASE = "https://localhost";
const INBOX = "dev@example.test"; // stands in for the deploy-time DEVELOPER_EMAIL

type Out = { available: boolean; why?: string; proofs: { pr: string; pass: boolean; steps: { what: string; ok: boolean; saw: string }[] }[] };

let site: ReturnType<typeof sqliteD1>;
let studioDb: ReturnType<typeof sqliteD1>;
let studioEnv: Env;
let dispatched = 0;
let studioDown = false;

const siteEnv = (): TeamEnv => ({ DB: site.DB, TEAM_SEED: O1, TEAM_SESSION_SECRET: SECRET, FAKE_SERVICES: "1", TEAM_ADMIN_KEY: KEY, TEST_HARNESS_KEY: HARNESS, PROVISION_DISPATCH_TOKEN: "test-token", DEVELOPER_EMAIL: INBOX }) as TeamEnv;

async function net(url: string, init: RequestInit = {}): Promise<Response> {
  const u = new URL(url);
  if (u.hostname === "localhost") return handleTeam(new Request(url, init), siteEnv(), { plan: "# Plan", costs: "# Costs" }, net);
  if (u.hostname === "studio2.my302studio.com") {
    if (studioDown) throw new Error("down");
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    return worker.fetch!(new Request(url, init) as Parameters<NonNullable<typeof worker.fetch>>[0], studioEnv, ctx);
  }
  if (u.hostname === "api.github.com") {
    dispatched++;
    return new Response(null, { status: 204 });
  }
  return new Response("{}", { status: 401 }); // Buffer, refusing the fake key
}

const run = (only?: string[], key: string | undefined = HARNESS) => runProofs({ base: BASE, key, only, fetch: net, sleep: async () => {} }) as Promise<Out>;
const failed = (o: Out) => o.proofs.flatMap((p) => p.steps.filter((s) => !s.ok).map((s) => `#${p.pr} ${s.what}: ${s.saw}`));

beforeEach(async () => {
  outbox.length = 0;
  dispatched = 0;
  studioDown = false;
  vi.stubGlobal("fetch", net);
  site = sqliteD1("../../../site/migrations");
  studioDb = sqliteD1();
  studioEnv = { DB: studioDb.DB, FILES: memoryR2().FILES, TEAM_ADMIN_KEY: KEY, SESSION_SECRET: SECRET, APP_NAME: "TEST Studio Hand-over", OWNER_EMAIL: INBOX, DEVELOPER_EMAIL: INBOX, STUDIO_SLUG: "studio2", STUDIO_KIND: "client", ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), ASSETS: { fetch: async () => new Response("ok") } } as unknown as Env;
  STUDIOS.splice(0, STUDIOS.length, { slug: "demo", name: "Sample", url: "https://demo.my302studio.com", demo: true });
  site.raw.prepare("INSERT INTO team_handovers (slug, name, name_key, owner_email, request_id, status, d1_id, created_by) VALUES ('studio2', 'TEST Studio Hand-over', 'test studio hand-over', ?, 'request-studio2-000000', 'invited', 'd1', ?)").run(INBOX, O1);
  await net(`${BASE}/team/request`, { method: "POST", headers: { origin: BASE, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ email: O1 }).toString() });
  outbox.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe("scripts/form-proof.mjs", () => {
  it("passes all five proofs on working forms, leaves no TEST member, and mails only TEST addresses", async () => {
    const out = await run();
    expect(failed(out)).toEqual([]);
    expect(out.proofs.map((p) => [p.pr, p.pass])).toEqual([["6", true], ["18", true], ["20", true], ["68", true], ["73", true]]);
    expect(site.raw.prepare("SELECT email FROM team_members WHERE removed_at IS NULL").all()).toEqual([{ email: O1 }]);
    expect(site.raw.prepare("SELECT brand_accent, tester_free_until FROM team_handovers WHERE slug = 'studio2'").get()).toEqual({ brand_accent: null, tester_free_until: null });
    expect(studioDb.raw.prepare("SELECT service, status, secret_enc FROM connections").all()).toEqual([{ service: "buffer", status: "disconnected", secret_enc: null }]);
    expect(outbox.length).toBeGreaterThan(0);
    expect(outbox.filter((m) => !/^dev\+test-[a-z]+@example\.test$/.test(m.to) || !m.subject.startsWith("TEST: "))).toEqual([]);
    expect(dispatched).toBeGreaterThan(0);
    const said = report(out) as string;
    expect(said).toContain("PR #6: PASS");
    expect(said).not.toMatch(/__Host-team|team=|ss_session|\b\d{6}\b/);
  });
  it("runs again after itself: the same TEST studio, not a second one", async () => {
    await run(["73"]);
    const again = await run(["6", "73"]);
    expect(failed(again)).toEqual([]);
    expect(site.raw.prepare("SELECT COUNT(*) AS n FROM team_handovers WHERE name = 'TEST Form Proof'").get()).toEqual({ n: 1 });
  });
  it("proves nothing without the key, with the wrong key or with no harness, and submits nothing", async () => {
    for (const key of ["", "wrong-key-0123456789abcdef0123456789"]) {
      const out = await run(undefined, key);
      expect(out.available).toBe(false);
      expect(report(out)).toContain("NOT PROVEN");
    }
    expect(outbox).toEqual([]);
  });
  it("fails a proof when its form is broken", async () => {
    studioDown = true;
    const out = await run(["18", "20"]);
    expect(out.proofs.map((p) => p.pass)).toEqual([false, false]);
  });
  it("leaves a saved Buffer key alone, working or not", async () => {
    studioDb.raw.prepare("INSERT INTO connections (service, status, secret_enc, meta, updated_at) VALUES ('buffer', 'error', 'sealed-real-key', '{}', ?)").run(new Date().toISOString());
    const out = await run(["20"]);
    expect(out.proofs[0]!.pass).toBe(false);
    expect(studioDb.raw.prepare("SELECT status, secret_enc FROM connections WHERE service = 'buffer'").get()).toEqual({ status: "error", secret_enc: "sealed-real-key" });
  });
  it("leaves a paused studio alone and says so", async () => {
    await run(["6"]); // unrelated first: a session exists
    const { setStudioState } = await import("@worker/lib/studioState");
    await setStudioState(studioDb.DB, { paused: true });
    const out = await run(["18"]);
    expect(out.proofs[0]!.pass).toBe(false);
    expect(failed(out).join()).toContain("open before we start");
    expect((await net("https://studio2.my302studio.com/api/me")).status).toBe(423);
  });
});
