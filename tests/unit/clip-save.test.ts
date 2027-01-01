// A studio on its own Backblaze bucket took every piece of a finished clip and joined them, then
// answered 403 to the size check, so the saved file read as failed (1 Jan 2027). The size is now read
// from the first byte. The one-piece save and the plain words stay for a host that does refuse.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { jobs } from "@worker/routes/jobs";
import { completeParts } from "@worker/routes/uploads";
import { hmacHex } from "@worker/lib/crypto";
import { signedRequestLine } from "@worker/lib/jobStorage";
import { plainFailure } from "@worker/jobs/cut";
import { packFailure, photoPackJob } from "@worker/jobs/photopack";
import { REAPED_ERROR } from "@worker/lib/reapedError";
import { S3Files, StudioFiles } from "@worker/services/s3files";
import { JOB_WHOLE_SAVE_MAX } from "@shared/constants";
import type { Env } from "@worker/env";
import { sqliteD1 } from "./helpers/sqlite-d1";
import { fakeS3 } from "./helpers/s3-fake";

const SECRET = "job-secret-for-tests";
const app = new Hono<{ Bindings: Env }>();
app.route("/api/jobs", jobs);

const cfg = { endpoint: "https://acct.r2.cloudflarestorage.com", bucket: "her-bucket", accessKeyId: "AKID", secretAccessKey: "SECRET" };
const KEY = "clips/dmp_a/1.mp4";
const FILE = new TextEncoder().encode("a finished clip");

let env: Env;
let db: ReturnType<typeof sqliteD1>;

function setup(opts: Parameters<typeof fakeS3>[0] = {}) {
  const s3 = fakeS3(opts);
  env = { DB: db.DB, FILES: new S3Files(cfg, s3.fetcher), JOB_SHARED_SECRET: SECRET } as unknown as Env;
  return s3;
}

async function call(method: string, path: string, body: Uint8Array | object, length?: number) {
  const ts = Math.floor(Date.now() / 1000);
  const text = body instanceof Uint8Array ? null : JSON.stringify(body);
  const headers: Record<string, string> = {
    "x-job-timestamp": String(ts),
    "x-job-signature": await hmacHex(SECRET, `${ts}.${text ?? signedRequestLine(method, path)}`),
    "x-job-nonce": "n_1",
    "content-length": String(length ?? (body as Uint8Array).byteLength ?? new TextEncoder().encode(text!).byteLength),
  };
  return app.request(`https://w.example${path}`, { method, headers, body: text ?? (body as Uint8Array) }, env);
}
const whole = (key: string, body: Uint8Array = FILE, length?: number) => call("PUT", `/api/jobs/job_cut1/output/whole?key=${encodeURIComponent(key)}&contentType=video%2Fmp4`, body, length);

beforeEach(async () => {
  db = sqliteD1();
  await db.DB.prepare("INSERT INTO jobs (id, type, status, ref_id, nonce) VALUES ('job_cut1', 'cut', 'running', 'dmp_a', 'n_1')").run();
});

/** Start and send one piece the way a job or her browser does; returns what completing needs. */
async function onePiece() {
  const started = (await (await call("POST", "/api/jobs/job_cut1/output/start", { key: KEY, contentType: "video/mp4" })).json()) as { uploadId: string };
  const part = (await (await call("PUT", `/api/jobs/job_cut1/output/parts/1?key=${encodeURIComponent(KEY)}&uploadId=${started.uploadId}`, FILE)).json()) as { partNumber: number; etag: string };
  return { uploadId: started.uploadId, parts: [part] };
}

describe("storage that takes the pieces and will not join them", () => {
  it("logs what the storage answered, and the same file saves in one piece", async () => {
    const s3 = setup({ failJoin: true });
    const warn = vi.spyOn(console, "log");
    const warned = vi.spyOn(console, "warn");
    const started = (await (await call("POST", "/api/jobs/job_cut1/output/start", { key: KEY, contentType: "video/mp4" })).json()) as { uploadId: string };
    const part = await (await call("PUT", `/api/jobs/job_cut1/output/parts/1?key=${encodeURIComponent(KEY)}&uploadId=${started.uploadId}`, FILE)).json();
    const joined = await call("POST", "/api/jobs/job_cut1/output/complete", { key: KEY, uploadId: started.uploadId, parts: [part] });
    expect(joined.status).toBe(502);
    expect([...warn.mock.calls, ...warned.mock.calls].flat().join(" ")).toContain("s3 complete 200 InvalidPart");
    warn.mockRestore();
    warned.mockRestore();

    const saved = await whole(KEY);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ ok: true, size: FILE.byteLength });
    expect(s3.objects.get(KEY)?.bytes).toEqual(FILE);
    expect(s3.objects.get(KEY)?.type).toBe("video/mp4");
  });

  it("answers 502 when the storage refuses the whole file too, never 'saved'", async () => {
    const s3 = setup({ failPut: true });
    expect((await whole(KEY)).status).toBe(502);
    expect(s3.objects.has(KEY)).toBe(false);
  });

  it("writes only where this job may write, and only up to the one-piece limit", async () => {
    const s3 = setup();
    expect((await whole("clips/dmp_b/1.mp4")).status).toBe(403);
    expect((await whole("raw/dmp_a/ast_1")).status).toBe(403);
    expect((await whole(KEY, FILE, JOB_WHOLE_SAVE_MAX + 1)).status).toBe(413);
    expect(s3.objects.size).toBe(0);
  });
});

describe("a big finished file saved in one piece", () => {
  // How each write reached storage: as a stream passed through, or held whole in the Worker first.
  function ownBucket() {
    const s3 = fakeS3();
    const writes: string[] = [];
    const spy = (async (u: RequestInfo | URL, i?: RequestInit) => {
      if (i?.method === "PUT" && i.body instanceof ReadableStream) writes.push("stream");
      else if (u instanceof Request && u.method === "PUT") writes.push("held");
      return s3.fetcher(u, i);
    }) as typeof fetch;
    // The shape a studio on its own bucket has (worker/lib/practice.ts).
    const files = new StudioFiles({ write: new S3Files(cfg, spy) as unknown as R2Bucket, own: true, host: {} as R2Bucket, readOnly: [] });
    env = { DB: db.DB, FILES: files, JOB_SHARED_SECRET: SECRET } as unknown as Env;
    return { s3, writes };
  }

  it.each([60, 65])("streams a %i MB file into the studio's own bucket, byte for byte", async (mb) => {
    const { s3, writes } = ownBucket();
    const big = new Uint8Array(mb * 1024 * 1024).fill(7);
    big[big.length - 1] = 9;
    const saved = await whole(KEY, big);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ ok: true, size: big.byteLength });
    const stored = s3.objects.get(KEY)!;
    expect(stored.bytes.length).toBe(big.length);
    expect(Buffer.from(stored.bytes).equals(Buffer.from(big))).toBe(true);
    expect(stored.type).toBe("video/mp4");
    expect(writes).toEqual(["stream"]);
  }, 30_000);

  it("hands a built-in storage binding the stream itself", async () => {
    const got: unknown[] = [];
    env = { DB: db.DB, FILES: { put: async (_k: string, body: unknown) => (got.push(body), { size: FILE.byteLength }) }, JOB_SHARED_SECRET: SECRET } as unknown as Env;
    expect((await whole(KEY)).status).toBe(200);
    expect(got[0]).toBeInstanceOf(ReadableStream);
  });
});

describe("storage that takes the file and refuses the size check", () => {
  it("a job's joined file counts as saved, at its true size", async () => {
    const s3 = setup({ refuseHead: true });
    const { uploadId, parts } = await onePiece();
    const joined = await call("POST", "/api/jobs/job_cut1/output/complete", { key: KEY, uploadId, parts });
    expect(joined.status).toBe(200);
    expect(await joined.json()).toEqual({ ok: true, size: FILE.byteLength });
    expect(s3.objects.get(KEY)?.bytes).toEqual(FILE);
  });

  it("her own browser upload finishes too, and so does the one-piece save", async () => {
    setup({ refuseHead: true });
    const { uploadId, parts } = await onePiece();
    expect(await completeParts(env.FILES, KEY, uploadId, parts)).toBe(FILE.byteLength);
    expect(await (await whole(KEY)).json()).toEqual({ ok: true, size: FILE.byteLength });
    // A host that ignores the one-byte ask and sends the whole file still gives the true size.
    const s3 = setup({ refuseHead: true, ignoreRange: true });
    s3.objects.set(KEY, { bytes: FILE, type: "video/mp4", etag: '"e"' });
    expect((await env.FILES.head(KEY))?.size).toBe(FILE.byteLength);
  });

  it("stays refused when the read is refused too, and never guesses a size", async () => {
    setup({ refuseHead: true, refuseRead: true });
    const { uploadId, parts } = await onePiece();
    expect((await call("POST", "/api/jobs/job_cut1/output/complete", { key: KEY, uploadId, parts })).status).toBe(502);
    await expect(env.FILES.head(KEY)).rejects.toThrow("s3 head 403");
    const s3 = setup({ refuseHead: true, noTotal: true });
    s3.objects.set(KEY, { bytes: FILE, type: "video/mp4", etag: '"e"' });
    await expect(env.FILES.head(KEY)).rejects.toThrow("s3 head 403");
  });

  it("a file that is not there is still not there", async () => {
    setup({ refuseHead: true });
    expect(await env.FILES.head(KEY)).toBeNull();
  });
});

describe("storage that says the pieces joined and holds no file", () => {
  it.each([
    ["it answers the size check", {}],
    ["it refuses the size check", { refuseHead: true }],
  ])("is never counted as saved (%s)", async (_name, opts) => {
    const s3 = setup({ ...opts, loseJoin: true });
    // A job's finished clip.
    const job = await onePiece();
    const joined = await call("POST", "/api/jobs/job_cut1/output/complete", { key: KEY, ...job });
    expect(joined.status).toBe(502);
    expect(s3.objects.has(KEY)).toBe(false);
    // Her own browser upload (the route answers 502 on null).
    const browser = await onePiece();
    expect(await completeParts(env.FILES, KEY, browser.uploadId, browser.parts)).toBeNull();
    // Refused for this reason, not by tripping over the missing file later.
    const last = await onePiece();
    await expect(env.FILES.resumeMultipartUpload(KEY, last.uploadId).complete(last.parts)).rejects.toThrow("s3 complete-head 404");
  });
});

describe("what the owner reads when storage refuses", () => {
  it("names storage, not our server, and does not tell her to dump again", () => {
    const line = plainFailure("SaveFailed at common.py:700");
    expect(line).toMatch(/storage would not accept/);
    expect(line).toMatch(/Your videos are safe/);
    expect(line).not.toMatch(/server|again in a few minutes/i);
    expect(plainFailure("WorkerUnreachable at common.py:662")).toMatch(/server didn't answer/);
  });

  it("says the same for a photo pack", async () => {
    env = { DB: db.DB } as unknown as Env;
    await db.DB.prepare("INSERT INTO photo_packs (id, status, created_at) VALUES ('pck_1', 'making', '2027-01-01T00:00:00Z')").run();
    await photoPackJob.onFailure(env, "job_p", "pck_1", "SaveFailed at common.py:700");
    const row = await db.DB.prepare("SELECT status, error FROM photo_packs WHERE id = 'pck_1'").first<{ status: string; error: string }>();
    expect(row?.status).toBe("failed");
    expect(row?.error).toMatch(/Storage would not accept the finished files/);
  });

  it("never shows a photo pack owner the runner's error name or line number", () => {
    for (const raw of ["WorkerUnreachable at common.py:662", "DownloadFailed at common.py:90", "RuntimeError at photopack.py:81", "Error: a photo pack file is not in storage"]) {
      const line = packFailure(raw);
      expect(line).not.toMatch(/\.py|WorkerUnreachable|DownloadFailed|Error/);
      expect(line).toMatch(/Your photos are safe/);
    }
    expect(packFailure("WorkerUnreachable at common.py:662")).toMatch(/server didn't answer/);
    expect(packFailure("DownloadFailed at common.py:90")).toMatch(/couldn't open your photos/);
    // A line already written for her is not replaced.
    expect(packFailure(REAPED_ERROR)).toBe(REAPED_ERROR);
  });
});
