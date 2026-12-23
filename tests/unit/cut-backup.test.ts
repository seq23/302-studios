// Cutting stays on GitHub; Cloudflare Containers is the backup only (her ruling 22 Dec 2026: "no we need to keep
// them on gh and use cf as a back up"). These pin: GitHub first; the backup only when GitHub refuses, errors or
// never starts the run, only for video jobs, only with the studio's switch on; one runner per job.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env, Vars } from "@worker/env";
import { dispatchJob } from "@worker/services/github";
import { BACKUP_RUN_ID, backupFor } from "@worker/services/cutBackup";
import { reapStuckJobs, NEVER_STARTED_MIN } from "@worker/crons/reapJobs";
import { CutBox, BACKUP_TIMEOUT_MS } from "@worker/containers/cutBox";
import { jobs as jobsRoute } from "@worker/routes/jobs";
import { signJobMessage } from "@worker/lib/crypto";
// @ts-expect-error plain .mjs, no types
import { cutBackupBlock, envBlock } from "../../scripts/studio.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1";

let db: ReturnType<typeof sqliteD1>;
let boxCalls: { name: string; body: { type: string; env: Record<string, string> } }[];
let boxStatus = 202;
let github: number | "throw";

function env(over: Partial<Env> = {}): Env {
  return {
    DB: db.DB,
    FAKE_SERVICES: "0",
    GITHUB_DISPATCH_TOKEN: "gh-token",
    GITHUB_REPO: "example/repo",
    JOB_SHARED_SECRET: "job-secret-0123456789",
    PUBLIC_BASE_URL: "https://acme.example.test",
    STUDIO_SLUG: "acme",
    FILES: {} as R2Bucket,
    CUT_BACKUP: "containers",
    CUT_BOX: {
      getByName: (name: string) => ({
        fetch: async (_u: string, init: RequestInit) => {
          boxCalls.push({ name, body: JSON.parse(String(init.body)) });
          return new Response("{}", { status: boxStatus });
        },
      }),
    } as unknown as DurableObjectNamespace,
    ...over,
  } as Env;
}
const job = (id: string) => db.raw.prepare("SELECT status, run_id, safe_error FROM jobs WHERE id = ?").get(id) as { status: string; run_id: string | null; safe_error: string | null };

beforeEach(() => {
  db = sqliteD1();
  boxCalls = [];
  boxStatus = 202;
  github = 204;
  vi.stubGlobal("fetch", async () => {
    if (github === "throw") throw new Error("network down");
    return new Response(null, { status: github });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("GitHub first, the backup only when GitHub cannot take it", () => {
  it("GitHub takes it: the backup is never touched", async () => {
    const r = await dispatchJob(env(), "cut", "d1");
    expect(r.dispatched).toBe(true);
    expect(boxCalls).toEqual([]);
    expect(job(r.jobId).run_id).toBeNull();
  });
  it("GitHub refuses, errors or has no token: the backup cutter gets the same signed job", async () => {
    for (const g of [500, "throw"] as const) {
      github = g;
      const r = await dispatchJob(env(), "cut", "d1");
      expect(r).toMatchObject({ dispatched: true, error: null });
      expect(job(r.jobId).status).toBe("dispatched");
      expect(job(r.jobId).run_id).toMatch(new RegExp(`^${BACKUP_RUN_ID}:`));
    }
    const r = await dispatchJob(env({ GITHUB_DISPATCH_TOKEN: undefined }), "longedit", "d1");
    expect(r.dispatched).toBe(true);
    expect(boxCalls.map((b) => b.body.type)).toEqual(["cut", "cut", "longedit"]);
    const e = boxCalls[2].body.env;
    expect(e).toMatchObject({ JOB_ID: r.jobId, WORKER_URL: "https://acme.example.test", JOB_STUDIO: "acme", RUN_ID: BACKUP_RUN_ID, JOB_SHARED_SECRET: "job-secret-0123456789" });
    expect(boxCalls[2].name).toBe(r.jobId);
  });
  it("switch off, a job that is not video, or a backup that refuses: the job fails as before", async () => {
    github = 500;
    const off = await dispatchJob(env({ CUT_BACKUP: "" }), "cut", "d1");
    expect(off.dispatched).toBe(false);
    const research = await dispatchJob(env(), "research", null);
    expect(research.dispatched).toBe(false);
    boxStatus = 500;
    const refused = await dispatchJob(env(), "cut", "d1");
    expect(refused.dispatched).toBe(false);
    expect(job(refused.jobId)).toMatchObject({ status: "failed", safe_error: "GitHub answered 500" });
    expect(backupFor(env({ CUT_BOX: undefined }), "cut")).toBe(false);
  });
});

describe("a run GitHub never started", () => {
  it("goes to the backup once; if the backup never starts it either, it is failed as before", async () => {
    const old = new Date(Date.now() - (NEVER_STARTED_MIN + 5) * 60_000).toISOString();
    db.raw.prepare("INSERT INTO jobs (id, type, status, ref_id, nonce, created_at) VALUES ('j1', 'cut', 'dispatched', NULL, 'n1', ?)").run(old);
    expect(await reapStuckJobs(env())).toBe(0);
    expect(boxCalls).toHaveLength(1);
    expect(job("j1").status).toBe("dispatched");
    expect(await reapStuckJobs(env())).toBe(0); // its own clock has not run out
    expect(boxCalls).toHaveLength(1);
    expect(await reapStuckJobs(env(), Date.now() + (NEVER_STARTED_MIN + 1) * 60_000)).toBe(1);
    expect(job("j1").status).toBe("failed");
    expect(boxCalls).toHaveLength(1);
  });
  it("without the switch, a never-started run is failed at once, as before", async () => {
    const old = new Date(Date.now() - (NEVER_STARTED_MIN + 5) * 60_000).toISOString();
    db.raw.prepare("INSERT INTO jobs (id, type, status, ref_id, nonce, created_at) VALUES ('j2', 'cut', 'dispatched', NULL, 'n2', ?)").run(old);
    expect(await reapStuckJobs(env({ CUT_BACKUP: "" }))).toBe(1);
    expect(boxCalls).toEqual([]);
  });
});

describe("one runner per job", () => {
  it("a second runner reading the spec of a job another runner has is refused", async () => {
    db.raw.prepare("INSERT INTO jobs (id, type, status, ref_id, nonce) VALUES ('j3', 'cut', 'dispatched', 'd404', 'n3')").run();
    const app = new Hono<{ Bindings: Env; Variables: Vars }>();
    app.route("/api/jobs", jobsRoute);
    const spec = async (runId: string) => {
      const { timestamp, signature } = await signJobMessage("job-secret-0123456789", "spec:j3");
      return app.request("https://acme/api/jobs/j3/spec", { headers: { "x-job-timestamp": String(timestamp), "x-job-signature": signature, "x-job-nonce": "n3", "x-job-run-id": runId } }, env());
    };
    const first = await spec("cf-backup");
    expect(first.status).not.toBe(409);
    expect(job("j3")).toMatchObject({ status: "running", run_id: "cf-backup" });
    expect((await spec("123456")).status).toBe(409);
    expect((await spec("cf-backup")).status).not.toBe(409);
    const report = async (runId: string) => {
      const body = JSON.stringify({ ok: false, safe_error: "the second runner stopped" });
      const { timestamp, signature } = await signJobMessage("job-secret-0123456789", body);
      return app.request("https://acme/api/jobs/j3/callback", { method: "POST", body, headers: { "x-job-timestamp": String(timestamp), "x-job-signature": signature, "x-job-nonce": "n3", "x-job-run-id": runId } }, env());
    };
    // The refused runner's report changes nothing; the holder's report is still taken.
    expect((await report("123456")).status).toBe(409);
    expect(job("j3")).toMatchObject({ status: "running", safe_error: null });
    expect((await report("cf-backup")).status).toBe(200);
    expect(job("j3")).toMatchObject({ status: "failed" });
  });
});

describe("the container", () => {
  it("runs only a known video job script with the full signed env, and stays up longer than GitHub's longest job", async () => {
    const started: unknown[] = [];
    const box = { running: false, start: (o: unknown) => started.push(o), setInactivityTimeout: vi.fn(async () => {}) };
    const cb = new CutBox({ container: box } as unknown as DurableObjectState, {} as Env);
    const full = { JOB_ID: "j", JOB_NONCE: "n", JOB_TS: "1", JOB_SIG: "s", WORKER_URL: "https://a", JOB_STUDIO: "a", RUN_ID: "cf-backup", JOB_SHARED_SECRET: "x" };
    const post = (b: unknown) => cb.fetch(new Request("https://cut-box/run", { method: "POST", body: JSON.stringify(b) }));
    expect((await post({ type: "research", env: full })).status).toBe(400);
    expect((await post({ type: "cut", env: { ...full, JOB_SIG: undefined } })).status).toBe(400);
    expect((await post({ type: "cut", env: { ...full, EXTRA: "nope" } })).status).toBe(202);
    expect(started).toEqual([expect.objectContaining({ entrypoint: ["python3", "jobs/cut.py"], enableInternet: true })]);
    expect((started[0] as { env: Record<string, string> }).env).not.toHaveProperty("EXTRA");
    expect(box.setInactivityTimeout).toHaveBeenCalledWith(BACKUP_TIMEOUT_MS);
    expect(BACKUP_TIMEOUT_MS).toBeGreaterThan(180 * 60_000);
  });
  it("is in a studio's config only with cutBackup on", () => {
    expect(cutBackupBlock({ cutBackup: false })).toEqual({});
    const on = cutBackupBlock({ cutBackup: true });
    expect(on.containers[0]).toMatchObject({ class_name: "CutBox", image: "./cut.Dockerfile" });
    expect(on.durable_objects.bindings[0]).toEqual({ name: "CUT_BOX", class_name: "CutBox" });
  });
});
