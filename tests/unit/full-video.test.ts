// The full-video door (owner, 26 Sep 2026): "A full video for YouTube". The rules (chapters,
// description, tags, the storage rule, space, one a week) and the whole life on fakes against the
// real schema: Dump → its own job (never the cutter) → one Review item with three thumbnails →
// her edits and privacy → the Calendar (YouTube only, one a week, within the cap) → Buffer with
// her privacy → posted → "Finish in YouTube Studio" → the file removed 7 days later. Also: Buffer
// refuses → "Upload it yourself" and the link she pastes; unapproved → warned, then removed.
// Validator `full-video-uncut` reads the test named "a full-video dump never goes through the cutter".
import { readyBriefSql } from "./helpers/niche-brief";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env, Vars } from "@worker/env";
import { fakeServices } from "@worker/env";
import { sqliteD1 } from "./helpers/sqlite-d1";
import { memoryR2 } from "./helpers/r2-memory";
import {
  cleanTags,
  composeDescription,
  draftChapters,
  pendingRefusal,
  spaceLine,
  stamp,
  starterDraft,
  storageAction,
  studioLink,
  bufferCanTake,
  R2_FREE_BYTES,
  TAGS_MAX_CHARS,
  type Segment,
} from "@worker/domain/fullVideo";
import { fillWeek } from "@worker/domain/sync";
import { postMetadata, fakePostMetadata, resetFakeBuffer } from "@worker/services/buffer";
import { fullVideoJob, fullClipId, fullVideoKey, thumbKey } from "@worker/jobs/fullvideo";
import { cutJob, finishPendingCuts } from "@worker/jobs/cut";
import { startDumpCut } from "@worker/lib/editorJobs";
import { dispatchJob } from "@worker/services/github";
import { jobStorageScope } from "@worker/lib/jobStorage";
import { fullVideoCards, fullVideoRetention } from "@worker/lib/fullVideo";
import { planAhead } from "@worker/routes/posts";
import { bufferSync } from "@worker/crons/buffer-sync";
import { saveConnection } from "@worker/lib/connections";
import { setSetting } from "@worker/lib/db";
import { dumps } from "@worker/routes/dumps";
import { clips as clipsRoute } from "@worker/routes/clips";
import { media } from "@worker/routes/media";
import { jobs as jobsRoute } from "@worker/routes/jobs";
import { hmacHex } from "@worker/lib/crypto";
import { ownerCookie } from "./helpers/owner-session";

// ---------------------------------------------------------------- the rules

const segs = (n: number, every = 20): Segment[] => Array.from({ length: n }, (_, i) => ({ start: i * every, end: i * every + every - 2, text: `Step ${i + 1}: we set the plates and fold the napkins for brunch.` }));

describe("chapters, description and tags YouTube accepts", () => {
  it("stamps read the way YouTube reads them", () => {
    expect(stamp(0)).toBe("0:00");
    expect(stamp(65)).toBe("1:05");
    expect(stamp(3723)).toBe("1:02:03");
  });
  it("chapters: the first at 0:00, at least three, each at least 10 seconds, none for a short video", () => {
    const ch = draftChapters(segs(40), 800);
    expect(ch[0].t).toBe(0);
    expect(ch.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < ch.length; i++) expect(ch[i].t - ch[i - 1].t).toBeGreaterThanOrEqual(10);
    expect(ch.every((c) => c.title.length > 0 && c.title.length <= 60)).toBe(true);
    expect(draftChapters(segs(4), 80)).toEqual([]);
    // the same words over and over (a looped intro, found on the staging proof, 26 Sep 2026): every name still differs
    const looped = Array.from({ length: 12 }, (_, i) => ({ start: i * 17, end: i * 17 + 15, text: "Here is the one thing I always do. Then the plates go down." }));
    const names = draftChapters(looped, 200).map((c) => c.title);
    expect(names.length).toBeGreaterThanOrEqual(3);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
    expect(draftChapters([], 900)).toEqual([]);
  });
  it("the description carries the chapters and at most three hashtags", () => {
    const d = composeDescription("A brunch table for twelve.", [{ t: 0, title: "Linens" }, { t: 60, title: "Plates" }, { t: 130, title: "Candles" }], ["brunch", "table scape", "hosting", "extra"]);
    expect(d).toBe("A brunch table for twelve.\n\nChapters\n0:00 Linens\n1:00 Plates\n2:10 Candles\n\n#brunch #tablescape #hosting");
    expect(composeDescription("x", [{ t: 0, title: "a" }], [])).toBe("x"); // fewer than 3 chapters: YouTube ignores them, so none
  });
  it("tags: cleaned, no duplicates, 500 characters at most", () => {
    expect(cleanTags(["#Brunch", "brunch", " table  scape ", ""])).toEqual(["Brunch", "table scape"]);
    const many = cleanTags(Array.from({ length: 100 }, (_, i) => `tag number ${i} that is long`));
    expect(many.join(",").length).toBeLessThanOrEqual(TAGS_MAX_CHARS);
    expect(cleanTags("a, b, c")).toEqual(["a", "b", "c"]);
  });
  it("a starter draft from her own words when the AI is busy; never empty", () => {
    const s = starterDraft(segs(5), "kitchen_tour.mov");
    expect(s.title.length).toBeGreaterThan(5);
    expect(s.body.length).toBeGreaterThan(10);
    expect(starterDraft([], "kitchen_tour.mov").title).toBe("kitchen tour");
  });
  it("Buffer posts YouTube Shorts only (proven on staging): vertical and 3 minutes or less, else she uploads it", () => {
    expect(bufferCanTake({ width: 1080, height: 1920, duration_s: 180 })).toBe(true);
    expect(bufferCanTake({ width: 1080, height: 1920, duration_s: 181 })).toBe(false);
    expect(bufferCanTake({ width: 1280, height: 720, duration_s: 60 })).toBe(false);
    expect(bufferCanTake({ width: 1080, height: 1080, duration_s: 60 })).toBe(false);
  });
  it("Studio: the video's own edit page when we know its id", () => {
    expect(studioLink("https://www.youtube.com/watch?v=abcdefghijk")).toBe("https://studio.youtube.com/video/abcdefghijk/edit");
    expect(studioLink(null)).toBe("https://studio.youtube.com/");
  });
});

describe("storage: posted 7 days, unapproved 14 days (warned 3 days before), one waiting per week", () => {
  const day = 86400_000;
  const t0 = new Date("2026-10-01T12:00:00Z");
  const at = (d: number) => new Date(t0.getTime() + d * day);
  const base = { status: "draft", created_at: t0.toISOString(), posted_at: null, file_deleted_at: null };
  it("unapproved: kept, warned from day 11, removed on day 14", () => {
    expect(storageAction(base, at(10))).toEqual({ do: "keep" });
    expect(storageAction(base, at(11))).toEqual({ do: "warn", deleteOn: at(14).toISOString() });
    expect(storageAction(base, at(14))).toEqual({ do: "delete", why: "unapproved" });
  });
  it("approved and waiting to post: kept however long", () => {
    expect(storageAction({ ...base, status: "approved" }, at(60))).toEqual({ do: "keep" });
  });
  it("posted: removed 7 days after it posted, not before", () => {
    const posted = { ...base, status: "approved", posted_at: at(20).toISOString() };
    expect(storageAction(posted, at(26))).toEqual({ do: "keep" });
    expect(storageAction(posted, at(27))).toEqual({ do: "delete", why: "posted" });
    expect(storageAction({ ...posted, file_deleted_at: at(27).toISOString() }, at(40))).toEqual({ do: "keep" });
  });
  it("one waiting full video per Calendar week; the space line before Dump", () => {
    expect(pendingRefusal(3, 4)).toBeNull();
    expect(pendingRefusal(4, 4)).toBe("You already have 4 full videos waiting, one for each of the next 4 weeks. Post or delete one first, so they don't fill your storage.");
    expect(spaceLine(1.5 * 1024 ** 3, 4 * 1024 ** 3)).toEqual({ line: "This video: 1.5 GB · free space left: 6 GB of 10 GB", fits: true });
    // a 1.25 GB share (LegacyA, LegacyB) reads 1.25 GB, never a rounded 1.3 GB
    expect(spaceLine(300 * 1024 ** 2, 0.15 * 1024 ** 3, 1.25 * 1024 ** 3)).toEqual({ line: "This video: 300 MB · free space left: 1.1 GB of 1.25 GB", fits: true });
    expect(spaceLine(2 * 1024 ** 3, R2_FREE_BYTES - 1024 ** 3).fits).toBe(false);
  });
});

describe("the Calendar: YouTube only, one full video a week, within the cap", () => {
  const monday = "2026-10-05T05:00:00.000Z";
  const next = "2026-10-12T05:00:00.000Z";
  const slots = { tiktok: [{ day: 2, hour: 10, minute: 0 }], instagram: [{ day: 2, hour: 11, minute: 0 }], youtube: [{ day: 2, hour: 12, minute: 0 }, { day: 4, hour: 12, minute: 0 }, { day: 5, hour: 12, minute: 0 }] };
  const clip = (id: string, full = false) => ({ id, asset_id: `a_${id}`, score: 1, door: "new" as const, platforms: full ? (["youtube"] as const).slice() : ["tiktok", "instagram", "youtube"], full });
  it("two full videos: one this week, the other waits; clips still fill the other slots", () => {
    const out = fillWeek({ clips: [clip("f1", true), clip("f2", true), clip("c1")] as never, existing: [], weekStart: monday, weekEnd: next, timeZone: "America/Chicago", caps: { tiktok: 10, instagram: 10, youtube: 10 }, slots, now: "2026-10-01T00:00:00Z" });
    const full = out.filter((p) => p.clip_id.startsWith("f"));
    expect(full).toHaveLength(1);
    expect(full[0].platform).toBe("youtube");
    expect(out.some((p) => p.clip_id === "c1" && p.platform === "tiktok")).toBe(true);
  });
  it("a full video already on the Calendar this week blocks another", () => {
    const out = fillWeek({ clips: [clip("f2", true)] as never, existing: [{ id: "p", clip_id: "f1", platform: "youtube", scheduled_at: "2026-10-06T17:00:00.000Z", status: "planned" }], weekStart: monday, weekEnd: next, timeZone: "America/Chicago", caps: { tiktok: 10, instagram: 10, youtube: 10 }, slots, now: "2026-10-01T00:00:00Z", fullClipIds: new Set(["f1", "f2"]) });
    expect(out).toEqual([]);
  });
  it("her privacy goes to YouTube (Buffer's YoutubePrivacy); notify subscribers only when public", () => {
    expect(postMetadata("youtube", "T", false, "unlisted")).toMatchObject({ youtube: { privacy: "unlisted", notifySubscribers: false } });
    expect(postMetadata("youtube", "T", false, "private")).toMatchObject({ youtube: { privacy: "private" } });
    expect(postMetadata("youtube", "T")).toMatchObject({ youtube: { privacy: "public", notifySubscribers: true } });
  });
});

// ---------------------------------------------------------------- the whole life, on fakes

const BASE_URL = "http://w.example";
const app = new Hono<{ Bindings: Env; Variables: Vars }>();
app.use("*", async (c, next) => {
  c.set("fake", fakeServices(c.env));
  c.set("user", { id: "usr_owner", email: "owner@example.com", role: "owner" } as Vars["user"]);
  await next();
});
app.route("/api/dumps", dumps);
app.route("/api/clips", clipsRoute);
app.route("/media", media);
app.route("/api/jobs", jobsRoute);

let env: Env;
let db: ReturnType<typeof sqliteD1>;
let r2: ReturnType<typeof memoryR2>;
const one = <T>(sql: string, ...args: (string | number | null)[]) => db.raw.prepare(sql).get(...args) as T;
const all = <T>(sql: string, ...args: (string | number | null)[]) => db.raw.prepare(sql).all(...args) as T[];
const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(`${BASE_URL}${path}`, { method, headers: { "content-type": "application/json", cookie: await ownerCookie(env) }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
};

async function dumpWith(files: number, size = 5_000): Promise<string> {
  const r = await call("POST", "/api/dumps", { door: "youtube", notes: "" });
  const id = r.json.id as string;
  for (let i = 0; i < files; i++) {
    db.raw.prepare("INSERT INTO assets (id, dump_id, file_name, mime_type, size_bytes, r2_key, upload_status) VALUES (?, ?, 'kitchen_tour.mov', 'video/quicktime', ?, ?, 'uploaded')").run(`ast_${id}_${i}`, id, size, `raw/${id}/ast_${i}`);
    await r2.FILES.put(`raw/${id}/ast_${i}`, new Uint8Array(size).fill(1), { httpMetadata: { contentType: "video/quicktime" } });
  }
  return id;
}
const jobsOf = (ref: string) => all<{ id: string; type: string }>("SELECT id, type FROM jobs WHERE ref_id = ?", ref);
async function runFull(dumpId: string) {
  const job = jobsOf(dumpId).find((j) => j.type === "fullvideo")!;
  await fullVideoJob.applyResult(env, job.id, dumpId, await fullVideoJob.fakeRun!(env, job.id, dumpId, {}));
}
type View = { id: string; status: string; media_url: string; platforms: string[]; full_video: { title: string; description: string; chapters: { t: number }[]; tags: string[]; thumbnails: { url: string }[]; thumb_pick: number; privacy: string; handoff: boolean; post: { status: string; url: string | null } | null } | null };
/** Make the drafted video vertical and short (a full video Buffer can post), as the job would have measured it. */
function makeVertical(clipId: string, seconds = 150) {
  const d = JSON.parse(one<{ youtube: string }>("SELECT youtube FROM clips WHERE id = ?", clipId).youtube);
  Object.assign(d, { width: 1080, height: 1920, duration_s: seconds, handoff: false });
  db.raw.prepare("UPDATE clips SET youtube = ?, end_s = ? WHERE id = ?").run(JSON.stringify(d), seconds, clipId);
}
async function reviewItem(dumpId: string, tab = "new"): Promise<View> {
  const list = await call("GET", `/api/clips?tab=${tab}&hidden=1`);
  return (list.json.groups as { dump: { id: string; door: string }; clips: View[] }[]).find((g) => g.dump.id === dumpId)!.clips[0];
}

beforeEach(async () => {
  db = sqliteD1();
  r2 = memoryR2();
  resetFakeBuffer();
  env = {
    DB: db.DB,
    FILES: r2.FILES,
    OWNER_EMAIL: "owner@example.com",
    SESSION_SECRET: "session-secret-for-tests",
    SECRETS_KEY: "YcLVEjArFviauClfN6thsYumeyr3wqfUT9D2VnMNTm0=",
    APP_NAME: "Sample Studio",
    // her own storage's free 10 GB (the host's shared share: tests/unit/host-storage.test.ts)
    FILES_PLACE: "own",
    FAKE_SERVICES: "1",
    AUTH_MODE: "code",
    PUBLIC_BASE_URL: BASE_URL,
    GITHUB_REPO: "example/studio-jobs",
  } as unknown as Env;
  db.raw.exec(`INSERT INTO brand_profile (sections, locked, locked_at, source) VALUES ('{"who":"x","ctas":"Subscribe"}', 1, '2026-09-25T00:00:00Z', 'edited');
    INSERT INTO research_briefs (body, status, approved_at) VALUES ('{"hooks":[],"shot_list":[]}', 'approved', '2026-09-25T00:00:00Z');`);
  db.raw.exec(readyBriefSql); // past its first upload (worker/lib/nicheBrief.ts)
});

describe("Dump → its own job → one Review item", () => {
  it("a full-video dump never goes through the cutter (validator)", async () => {
    const id = await dumpWith(1);
    expect(one<{ door: string; kind: string }>("SELECT door, kind FROM dumps WHERE id = ?", id)).toEqual({ door: "new", kind: "full_video" });
    const sent = await call("POST", `/api/dumps/${id}/dump`);
    expect(sent.status).toBe(200);
    expect(jobsOf(id).map((j) => j.type)).toEqual(["fullvideo"]);
    // every other road to the cutter refuses it too
    await expect(cutJob.buildSpec(env, "job_x", id)).rejects.toThrow("a full video is never cut");
    expect(await startDumpCut(env, id, BASE_URL)).toMatchObject({ dispatched: false });
    expect(jobsOf(id).map((j) => j.type)).toEqual(["fullvideo"]);
    // the job may write only its own full/<dump>/ folder
    const scope = jobStorageScope("fullvideo", "job_1", id);
    expect(scope.write).toEqual(["jobs/job_1/", `full/${id}/`]);
    expect(scope.read).toEqual(["jobs/job_1/", `raw/${id}/`]);
  });

  it("one video only; the space line; one waiting per week", async () => {
    const two = await dumpWith(2);
    const r = await call("POST", `/api/dumps/${two}/dump`);
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("A full video for YouTube is one video. Remove the others, or dump them as new videos.");
    const id = await dumpWith(1, 3_000);
    const s = await call("GET", `/api/dumps/${id}/space`);
    expect(s.json).toMatchObject({ upload_bytes: 3_000, fits: true, line: "This video: 1 MB · free space left: 10 GB of 10 GB" });
    for (let i = 0; i < 4; i++) db.raw.prepare("INSERT INTO clips (id, asset_id, dump_id, start_s, end_s, recipe, r2_key, status, full_video, platforms) VALUES (?, ?, ?, 0, 600, 'story', 'k', 'approved', 1, '[\"youtube\"]')").run(`clp_wait${i}aaaa`, `ast_${id}_0`, id);
    const refused = await call("POST", `/api/dumps/${id}/dump`);
    expect(refused.status).toBe(409);
    expect(refused.json.error).toMatch(/^You already have 4 full videos waiting/);
  });

  it("the job's result: one item, YouTube only, title, description with chapters, tags, three thumbnails; the upload is removed", async () => {
    // Keep my originals is on and she kept this dump: the upload still goes, which is what the privacy page says.
    await setSetting(env.DB, "keep_originals", true);
    const id = await dumpWith(1);
    db.raw.prepare("UPDATE dumps SET originals_kept = 1 WHERE id = ?").run(id);
    await call("POST", `/api/dumps/${id}/dump`);
    await runFull(id);
    const row = one<{ id: string; full_video: number; platforms: string; r2_key: string; status: string }>("SELECT id, full_video, platforms, r2_key, status FROM clips WHERE dump_id = ?", id);
    expect(row).toMatchObject({ id: fullClipId(id), full_video: 1, platforms: '["youtube"]', r2_key: fullVideoKey(id, fullClipId(id)), status: "draft" });
    expect(await r2.FILES.head(`raw/${id}/ast_0`)).toBeNull(); // stored once
    expect(one<{ status: string; clips_made: number }>("SELECT status, clips_made FROM dumps WHERE id = ?", id)).toEqual({ status: "ready", clips_made: 1 });
    const v = await reviewItem(id);
    expect(v.platforms).toEqual(["youtube"]);
    expect(v.full_video!.chapters.length).toBeGreaterThanOrEqual(3);
    expect(v.full_video!.description.length).toBeGreaterThan(10);
    expect(v.full_video!.thumbnails).toHaveLength(3);
    expect(v.full_video!.privacy).toBe("public");
    for (const t of v.full_video!.thumbnails) expect((await app.request(`${BASE_URL}${t.url}`, {}, env)).headers.get("content-type")).toBe("image/jpeg");
    const list = await call("GET", "/api/clips?tab=new&hidden=1");
    expect((list.json.groups as { dump: { id: string; door: string } }[]).find((g) => g.dump.id === id)!.dump.door).toBe("youtube");
  });

  // A studio on one digest a week still hears at once that its video is ready, never on Monday.
  it("the ready email goes at once in a digest studio", async () => {
    env.UPGRADES = JSON.stringify({ emailDigest: true });
    const id = await dumpWith(1);
    await call("POST", `/api/dumps/${id}/dump`);
    await runFull(id);
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM emails_sent WHERE kind = 'clips_ready'").n).toBe(1);
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM digest_items WHERE kind = 'clips_ready'").n).toBe(0);
  });

  it("Review: her edits, thumbnail and privacy; the cut-only actions refuse in plain words", async () => {
    const id = await dumpWith(1);
    await call("POST", `/api/dumps/${id}/dump`);
    await runFull(id);
    const cid = fullClipId(id);
    const e = await call("PATCH", `/api/clips/${cid}/youtube`, { title: "  Brunch for twelve  ", description: "My table.", tags: "brunch, hosting", thumb_pick: 2, privacy: "unlisted" });
    expect(e.status).toBe(200);
    const v = (e.json as unknown as View).full_video!;
    expect(v).toMatchObject({ title: "Brunch for twelve", tags: ["brunch", "hosting"], thumb_pick: 2, privacy: "unlisted" });
    expect(one<{ hook_text: string; caption: string }>("SELECT hook_text, caption FROM clips WHERE id = ?", cid)).toMatchObject({ hook_text: "Brunch for twelve", caption: expect.stringMatching(/^My table\.\n\nChapters\n0:00 /) });
    expect((await call("PATCH", `/api/clips/${cid}/youtube`, { privacy: "friends" })).status).toBe(422);
    expect((await call("PATCH", `/api/clips/${cid}/youtube`, { thumb_pick: 3 })).status).toBe(422);
    for (const path of ["look", "music", "another", "voice-over", "voice-over/draft"]) {
      const r = await call("POST", `/api/clips/${cid}/${path}`, { look: "cinematic", music: "none", script: "hello there friends" });
      expect(r.status, path).toBe(409);
      expect(r.json.error).toMatch(/^This is your full video for YouTube: it goes up whole/);
    }
  });
});

describe("Calendar → Buffer → posted → Finish in YouTube Studio → the file goes after 7 days", () => {
  it("landscape or over 3 minutes: never sent to Buffer; Upload it yourself on its day; the link she pastes marks it posted", async () => {
    const id = await dumpWith(1);
    await call("POST", `/api/dumps/${id}/dump`);
    await runFull(id); // the fake job's video is 1920x1080, 10 minutes
    const cid = fullClipId(id);
    expect((await reviewItem(id)).full_video!.handoff).toBe(true);
    expect(await fullVideoCards(env)).toEqual([]); // nothing asked of her before she approves
    await call("POST", `/api/clips/${cid}/approve`);
    await planAhead(env, { respectHeld: true });
    db.raw.prepare("UPDATE posts SET scheduled_at = ? WHERE clip_id = ?").run(new Date(Date.now() + 3600_000).toISOString(), cid);
    await saveConnection(env, "buffer", "good-key-000000", "ok", {});
    await bufferSync(env, { force: true });
    expect(one<{ status: string; buffer_post_id: string | null; retries: number }>("SELECT status, buffer_post_id, retries FROM posts WHERE clip_id = ?", cid)).toEqual({ status: "planned", buffer_post_id: null, retries: 0 });
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM emails_sent WHERE kind = 'posting_problem'").n).toBe(0);
    const tok = one<{ media_token: string }>("SELECT media_token FROM clips WHERE id = ?", cid).media_token;
    expect(await fullVideoCards(env)).toEqual([expect.objectContaining({ kind: "upload_yourself", download_url: `/media/${tok}?download=1`, studio_url: "https://www.youtube.com/upload" })]);
    const dl = await app.request(`${BASE_URL}/media/${tok}?download=1`, {}, env);
    expect(dl.headers.get("content-disposition")).toBe('attachment; filename="studio-youtube.mp4"');
    const ok = await call("POST", `/api/clips/${cid}/youtube/posted`, { url: "https://youtu.be/abcdefghijk" });
    expect(ok.json).toMatchObject({ ok: true, url: "https://www.youtube.com/watch?v=abcdefghijk" });
    expect(one<{ status: string }>("SELECT status FROM posts WHERE clip_id = ?", cid).status).toBe("posted");
  });

  it("vertical and 3 minutes or less: the whole way through Buffer, with her privacy", async () => {
    await setSetting(env.DB, "features", { voice: false, deeper_research: false, weekly_recap: true, help_ask: false });
    const id = await dumpWith(1);
    await call("POST", `/api/dumps/${id}/dump`);
    await runFull(id);
    const cid = fullClipId(id);
    makeVertical(cid);
    await call("PATCH", `/api/clips/${cid}/youtube`, { privacy: "private" });
    expect((await call("POST", `/api/clips/${cid}/approve`)).status).toBe(200);
    await planAhead(env, { respectHeld: true });
    const posts = all<{ id: string; platform: string }>("SELECT id, platform FROM posts WHERE clip_id = ?", cid);
    expect(posts.map((p) => p.platform)).toEqual(["youtube"]);
    // due soon, so the hourly lane loads it into Buffer
    db.raw.prepare("UPDATE posts SET scheduled_at = ? WHERE clip_id = ?").run(new Date(Date.now() + 3600_000).toISOString(), cid);
    await saveConnection(env, "buffer", "good-key-000000", "ok", {});
    await bufferSync(env, { force: true });
    const p = one<{ status: string; buffer_post_id: string }>("SELECT status, buffer_post_id FROM posts WHERE clip_id = ?", cid);
    expect(p.status).toBe("in_buffer");
    expect(fakePostMetadata(p.buffer_post_id)).toMatchObject({ youtube: { privacy: "private", title: expect.any(String) } });

    // posted: Home asks her to finish it in YouTube Studio (thumbnail + tags)
    const postedAt = new Date(Date.now() - 8 * 86400_000).toISOString();
    db.raw.prepare("UPDATE posts SET status = 'posted', url = 'https://www.youtube.com/watch?v=abcdefghijk', posted_at = ? WHERE clip_id = ?").run(postedAt, cid);
    const cards = await fullVideoCards(env);
    expect(cards).toEqual([expect.objectContaining({ kind: "finish_in_studio", clip_id: cid, studio_url: "https://studio.youtube.com/video/abcdefghijk/edit", thumbnail_url: expect.stringMatching(/\?thumb=1&download=1$/) })]);
    expect((await call("POST", `/api/clips/${cid}/youtube/studio-done`)).status).toBe(200);
    expect(await fullVideoCards(env)).toEqual([]);

    // 8 days after it posted: the file goes, the thumbnail and words stay
    expect(await fullVideoRetention(env)).toEqual({ deleted: 1 });
    expect(await r2.FILES.head(fullVideoKey(id, cid))).toBeNull();
    expect(one<{ status: string; file_deleted_at: string | null }>("SELECT status, file_deleted_at FROM clips WHERE id = ?", cid)).toMatchObject({ status: "approved", file_deleted_at: expect.any(String) });
    const v = await reviewItem(id, "approved");
    expect(v.full_video!.thumbnails).toHaveLength(3);
    const tok = v.media_url.split("/media/")[1].split("?")[0];
    expect((await app.request(`${BASE_URL}/media/${tok}`, {}, env)).status).toBe(410);
    expect((await app.request(`${BASE_URL}/media/${tok}?thumb=1`, {}, env)).status).toBe(200);
  });

  it("a vertical one Buffer still refuses: Upload it yourself; the link she pastes marks it posted", async () => {
    const id = await dumpWith(1);
    await call("POST", `/api/dumps/${id}/dump`);
    await runFull(id);
    const cid = fullClipId(id);
    makeVertical(cid);
    await call("POST", `/api/clips/${cid}/approve`);
    await planAhead(env, { respectHeld: true });
    // the fake Buffer refuses a media link with "reject" in it, like a too-long video
    db.raw.prepare("UPDATE clips SET media_token = 'rejectrejectrejectrejectrejectreject' WHERE id = ?").run(cid);
    db.raw.prepare("UPDATE posts SET scheduled_at = ?, retries = 2 WHERE clip_id = ?").run(new Date(Date.now() + 3600_000).toISOString(), cid);
    await saveConnection(env, "buffer", "good-key-000000", "ok", {});
    await bufferSync(env, { force: true });
    expect(one<{ status: string }>("SELECT status FROM posts WHERE clip_id = ?", cid).status).toBe("failed");
    expect((await reviewItem(id, "approved")).full_video!.handoff).toBe(true);
    expect(await fullVideoCards(env)).toEqual([expect.objectContaining({ kind: "upload_yourself", download_url: "/media/rejectrejectrejectrejectrejectreject?download=1", studio_url: "https://www.youtube.com/upload" })]);
    expect((await call("POST", `/api/clips/${cid}/youtube/posted`, { url: "not a link" })).status).toBe(422);
    const ok = await call("POST", `/api/clips/${cid}/youtube/posted`, { url: "https://youtu.be/abcdefghijk" });
    expect(ok.json).toMatchObject({ ok: true, url: "https://www.youtube.com/watch?v=abcdefghijk" });
    expect(one<{ status: string; url: string }>("SELECT status, url FROM posts WHERE clip_id = ?", cid)).toEqual({ status: "posted", url: "https://www.youtube.com/watch?v=abcdefghijk" });
  });

  it("never approved: warned on Home 3 days before, removed after 14 days", async () => {
    const id = await dumpWith(1);
    await call("POST", `/api/dumps/${id}/dump`);
    await runFull(id);
    const cid = fullClipId(id);
    db.raw.prepare("UPDATE clips SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 12 * 86400_000).toISOString(), cid);
    expect(await fullVideoCards(env)).toEqual([expect.objectContaining({ kind: "removal_soon", clip_id: cid, delete_on: expect.any(String) })]);
    expect(await fullVideoRetention(env)).toEqual({ deleted: 0 });
    db.raw.prepare("UPDATE clips SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 15 * 86400_000).toISOString(), cid);
    expect(await fullVideoRetention(env)).toEqual({ deleted: 1 });
    expect(one<{ status: string }>("SELECT status FROM clips WHERE id = ?", cid).status).toBe("deleted");
  });
});

describe("the video ready email", () => {
  /** A finished full video on a studio whose sender refuses until told otherwise. */
  async function finished() {
    const id = await dumpWith(1);
    await call("POST", `/api/dumps/${id}/dump`);
    const job = jobsOf(id).find((j) => j.type === "fullvideo")!;
    const result = await fullVideoJob.fakeRun!(env, job.id, id, {});
    const mail = { refuse: true };
    env.FAKE_SERVICES = "";
    env.STUDIO_EMAIL_ADDRESS = "studio@example.com";
    env.EMAIL = { send: async () => { if (mail.refuse) throw new Error("refused"); return {}; } } as never;
    await fullVideoJob.applyResult(env, job.id, id, result);
    return { id, mail, again: () => fullVideoJob.applyResult(env, job.id, id, result) };
  }
  const accepted = (id: string) => all<{ subject: string }>("SELECT subject FROM emails_sent WHERE kind = 'clips_ready' AND ref_id = ? AND provider_id IS NOT NULL", id).map((m) => m.subject);
  const later = () => new Date(Date.now() + 3_600_000);

  it("is tried again after a refusal, with the video's own words, and never goes twice", async () => {
    const { id, mail } = await finished();
    expect(one<{ status: string }>("SELECT status FROM dumps WHERE id = ?", id).status).toBe("ready");
    expect(accepted(id)).toEqual([]);
    mail.refuse = false;
    expect(await finishPendingCuts(env, later())).toBe(1);
    expect(accepted(id)).toEqual(["Your YouTube video is ready to review"]);
    expect(await finishPendingCuts(env, later())).toBe(0);
    expect(accepted(id)).toHaveLength(1);
  });

  it("one refused address never costs the other its email, nor sends it twice", async () => {
    await setSetting(env.DB, "notify_emails", ["bad@example.com", "good@example.com"]);
    const { id, mail } = await finished();
    const sent: string[] = [];
    env.EMAIL = { send: async (m: { to: string }) => { if (m.to === "bad@example.com") throw new Error("refused"); sent.push(m.to); return {}; } } as never;
    mail.refuse = false;
    for (let i = 0; i < 3; i++) await finishPendingCuts(env, later());
    expect(sent).toEqual(["good@example.com"]);
    expect(one<{ n: number }>("SELECT follow_on_pending AS n FROM dumps WHERE id = ?", id).n).toBe(2);
  });

  it("the same result delivered twice keeps the video ready and sends one email", async () => {
    const { id, mail, again } = await finished();
    mail.refuse = false;
    await again();
    await again();
    expect(one<{ status: string }>("SELECT status FROM dumps WHERE id = ?", id).status).toBe("ready");
    expect(accepted(id)).toHaveLength(1);
  });

  it("two deliveries at the same moment save one video and send one email", async () => {
    const id = await dumpWith(1);
    await call("POST", `/api/dumps/${id}/dump`);
    const job = jobsOf(id).find((j) => j.type === "fullvideo")!;
    const result = await fullVideoJob.fakeRun!(env, job.id, id, {});
    env.FAKE_SERVICES = "";
    env.STUDIO_EMAIL_ADDRESS = "studio@example.com";
    const sent: string[] = [];
    env.EMAIL = { send: async (m: { to: string }) => { sent.push(m.to); return {}; } } as never;
    // Hold both on the first stored file check, past the "already saved" look, so they really overlap.
    const head = env.FILES.head.bind(env.FILES);
    let waiting = 0;
    let open!: () => void;
    const both = new Promise<void>((r) => (open = r));
    env.FILES.head = (async (key: string) => {
      if (++waiting === 2) open();
      await both;
      return head(key);
    }) as never;
    await Promise.all([fullVideoJob.applyResult(env, job.id, id, result), fullVideoJob.applyResult(env, job.id, id, result)]);
    expect(waiting).toBeGreaterThanOrEqual(2);
    expect(sent).toHaveLength(1);
    expect(all("SELECT id FROM events WHERE kind = 'fullvideo.ready' AND ref_id = ?", id)).toHaveLength(1);
    expect(one<{ status: string }>("SELECT status FROM dumps WHERE id = ?", id).status).toBe("ready");
  });

  it("is not sent once the video was already reviewed", async () => {
    const { id, mail } = await finished();
    db.raw.prepare("UPDATE clips SET status = 'approved' WHERE dump_id = ?").run(id);
    mail.refuse = false;
    expect(await finishPendingCuts(env, later())).toBe(1);
    expect(accepted(id)).toEqual([]);
  });
});

describe("after the save nothing is lost: the upload, the edit and her approval", () => {
  const SECRET = "job-secret-for-tests";
  /** The runner's own road: the signed callback. */
  async function deliver(jobId: string, result: unknown) {
    const { nonce } = one<{ nonce: string }>("SELECT nonce FROM jobs WHERE id = ?", jobId);
    const body = JSON.stringify({ ok: true, result });
    const ts = Math.floor(Date.now() / 1000);
    const headers = { "x-job-timestamp": String(ts), "x-job-signature": await hmacHex(SECRET, `${ts}.${body}`), "x-job-nonce": nonce };
    return (await app.request(`${BASE_URL}/api/jobs/${jobId}/callback`, { method: "POST", headers, body }, env)).status;
  }
  async function start() {
    env.JOB_SHARED_SECRET = SECRET;
    env.UPGRADES = '{"longEdit":true}' as never;
    const id = await dumpWith(1);
    await call("POST", `/api/dumps/${id}/dump`);
    const job = jobsOf(id).find((j) => j.type === "fullvideo")!.id;
    return { id, job, result: await fullVideoJob.fakeRun!(env, job, id, {}) };
  }
  const approve = async (id: string) => expect((await call("POST", `/api/clips/${fullClipId(id)}/approve`)).status).toBe(200);
  const lane = () => finishPendingCuts(env, new Date(Date.now() + 3_600_000));
  const state = async (id: string) => ({
    dump: one<{ status: string }>("SELECT status FROM dumps WHERE id = ?", id).status,
    owed: one<{ n: number }>("SELECT follow_on_pending AS n FROM dumps WHERE id = ?", id).n,
    clip: one<{ status: string }>("SELECT status FROM clips WHERE dump_id = ?", id)?.status,
    edit: one<{ s: string | null }>("SELECT json_extract(youtube, '$.edit.status') AS s FROM clips WHERE dump_id = ?", id)?.s,
    upload: !!(await r2.FILES.head(`raw/${id}/ast_0`)),
    marked: !!one<{ at: string | null }>("SELECT raw_deleted_at AS at FROM assets WHERE dump_id = ?", id).at,
    parts: all<{ ref_id: string }>("SELECT ref_id FROM jobs WHERE type = 'longedit' AND ref_id LIKE ? ORDER BY ref_id", `${id}/%`).map((x) => x.ref_id.split("/")[1]),
    emails: one<{ n: number }>("SELECT COUNT(*) AS n FROM emails_sent WHERE kind = 'clips_ready' AND ref_id = ?", id).n,
  });
  const whole = { dump: "ready", owed: 0, clip: "draft", edit: "rendering", upload: false, marked: true, parts: ["p0"], emails: 1 };
  /** A Worker cut off right after the save: nothing of the follow-on ran. */
  async function cutOffAfterSave(id: string, job: string, result: unknown) {
    const prep = env.DB.prepare.bind(env.DB);
    env.DB.prepare = ((sql: string) => {
      if (/SELECT id, kind, status, ready_at, follow_on_pending/.test(sql)) throw new Error("cut off");
      return prep(sql);
    }) as never;
    await fullVideoJob.applyResult(env, job, id, result);
    env.DB.prepare = prep as never;
    expect(await state(id)).toMatchObject({ dump: "ready", owed: 2, edit: "rendering", upload: true, marked: false, parts: [], emails: 0 });
  }
  /** Hold the first `n` storage looks together, so two deliveries are both past "already saved". */
  function hold(n: number) {
    const head = env.FILES.head.bind(env.FILES);
    let waiting = 0;
    let open!: () => void;
    const all = new Promise<void>((r) => (open = r));
    env.FILES.head = (async (k: string) => {
      if (waiting < n) {
        if (++waiting === n) open();
        await all;
      }
      return head(k);
    }) as never;
  }

  it("one delivery does all of it, once; more deliveries change nothing", async () => {
    const { id, job, result } = await start();
    expect(await deliver(job, result)).toBe(200);
    expect(await state(id)).toEqual(whole);
    await fullVideoJob.applyResult(env, job, id, result);
    await lane();
    expect(await state(id)).toEqual(whole);
  });

  it("storage refuses to delete the upload: the video stays ready, its edit starts, and the hourly lane removes the upload", async () => {
    const { id, job, result } = await start();
    const del = env.FILES.delete.bind(env.FILES);
    env.FILES.delete = (async () => { throw new Error("storage 503"); }) as never;
    expect(await deliver(job, result)).toBe(200);
    expect(await state(id)).toEqual({ ...whole, owed: 2, upload: true, marked: false });
    env.FILES.delete = del as never;
    await lane();
    expect(await state(id)).toEqual(whole);
  });

  it("the whole copy is missing or unreadable: the upload, her only other copy, is kept", async () => {
    const { id, job, result } = await start();
    await cutOffAfterSave(id, job, result);
    const head = env.FILES.head.bind(env.FILES);
    env.FILES.head = (async () => { throw new Error("storage 503"); }) as never;
    await lane();
    env.FILES.head = head as never;
    expect(await state(id)).toMatchObject({ dump: "ready", owed: 2, upload: true, marked: false });
    await env.FILES.delete(fullVideoKey(id, fullClipId(id)));
    await lane();
    expect(await state(id)).toMatchObject({ dump: "ready", owed: 0, upload: true, marked: false });
  });

  it("cut off right after the save: the next delivery, or the hourly lane alone, finishes everything", async () => {
    for (const by of ["delivery", "lane"]) {
      const { id, job, result } = await start();
      await cutOffAfterSave(id, job, result);
      if (by === "delivery") expect(await deliver(job, result)).toBe(200);
      else await lane();
      expect(await state(id), by).toEqual(whole);
    }
  });

  it("cut off, then she approves: her video stays approved and whole, the upload goes, no edit starts", async () => {
    for (const by of ["delivery", "lane"]) {
      const { id, job, result } = await start();
      await cutOffAfterSave(id, job, result);
      await approve(id);
      if (by === "delivery") expect(await deliver(job, result)).toBe(200);
      else await lane();
      expect(await state(id), by).toMatchObject({ dump: "reviewed", owed: 0, clip: "approved", edit: "failed", upload: false, parts: [] });
      expect((await reviewItem(id, "approved")).full_video).toMatchObject({ title: expect.any(String) });
    }
  });

  it("she approved it and a thumbnail is gone: the same result again still finishes, never an error", async () => {
    const { id, job, result } = await start();
    await cutOffAfterSave(id, job, result);
    await approve(id);
    await env.FILES.delete(thumbKey(id, fullClipId(id), 1));
    await fullVideoJob.applyResult(env, job, id, result);
    expect(await state(id)).toMatchObject({ dump: "reviewed", owed: 0, clip: "approved", upload: false, parts: [] });
  });

  it("cut off before the edit's job was written: the next delivery starts it, and never twice", async () => {
    const { id, job, result } = await start();
    const prep = env.DB.prepare.bind(env.DB);
    env.DB.prepare = ((sql: string) => {
      if (/INSERT INTO jobs/.test(sql)) throw new Error("cut off");
      return prep(sql);
    }) as never;
    await fullVideoJob.applyResult(env, job, id, result);
    env.DB.prepare = prep as never;
    expect(await state(id)).toMatchObject({ owed: 2, edit: "rendering", parts: [] });
    expect(await deliver(job, result)).toBe(200);
    expect(await state(id)).toEqual(whole);
  });

  it("two deliveries at once: one video, one email, each part started once", async () => {
    const { id, job, result } = await start();
    hold(2);
    await Promise.all([fullVideoJob.applyResult(env, job, id, result), deliver(job, result)]);
    await lane();
    expect(await state(id)).toEqual(whole);
  });

  it("she approves between two overlapping deliveries: the late one changes nothing", async () => {
    const { id, job, result } = await start();
    const head = env.FILES.head.bind(env.FILES);
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let held = false;
    env.FILES.head = (async (k: string) => {
      if (!held) {
        held = true;
        await gate;
      }
      return head(k);
    }) as never;
    const late = deliver(job, result);
    while (!held) await new Promise((r) => setTimeout(r, 2));
    await fullVideoJob.applyResult(env, job, id, result);
    await approve(id);
    await planAhead(env, { respectHeld: true });
    const before = { ...(await state(id)), posts: all("SELECT id, status FROM posts WHERE clip_id = ?", fullClipId(id)) };
    expect(before).toMatchObject({ dump: "reviewed", clip: "approved", parts: ["p0"] });
    expect(before.posts).toHaveLength(1);
    open();
    expect(await late).toBe(200);
    expect({ ...(await state(id)), posts: all("SELECT id, status FROM posts WHERE clip_id = ?", fullClipId(id)) }).toEqual(before);
  });

  it("a late failure report never turns a saved video into 'dump it again'; an unsaved one still says so", async () => {
    const { id, job, result } = await start();
    await deliver(job, result);
    await fullVideoJob.onFailure(env, job, id, "timed out");
    expect((await state(id)).dump).toBe("ready");
    const other = await start();
    await fullVideoJob.onFailure(env, other.job, other.id, "timed out");
    expect((await state(other.id)).dump).toBe("failed");
  });

  it("the edit's job does not start: Review says so, and her whole video is the one she has", async () => {
    const { id, job, result } = await start();
    env.FAKE_SERVICES = "";
    env.GITHUB_DISPATCH_TOKEN = "test-token";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 401 })));
    await fullVideoJob.applyResult(env, job, id, result);
    vi.unstubAllGlobals();
    env.FAKE_SERVICES = "1";
    expect(await state(id)).toMatchObject({ dump: "ready", clip: "draft", edit: "failed" });
    expect(one<{ pick: string; note: string }>("SELECT json_extract(youtube, '$.edit.pick') AS pick, json_extract(youtube, '$.edit.note') AS note FROM clips WHERE dump_id = ?", id)).toEqual({ pick: "whole", note: "The edited version didn't finish, so your whole video is the one in Review." });
  });
});

describe("a job the job computer refuses to start", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("gives her a plain sentence and keeps the raw answer on the job", async () => {
    env.FAKE_SERVICES = "";
    env.GITHUB_DISPATCH_TOKEN = "test-token";
    env.JOB_SHARED_SECRET = "test-shared-secret";
    for (const [answer, raw] of [[async () => new Response("no", { status: 401 }), /GitHub answered 401/], [async () => { throw new Error("socket closed"); }, /./]] as const) {
      vi.stubGlobal("fetch", answer);
      const r = await dispatchJob(env, "photopack", "pck_1");
      expect(r.dispatched).toBe(false);
      expect(r.error).toMatch(/did not start\. Nothing was lost/);
      expect(r.error).not.toMatch(/GitHub|401|socket/);
      expect(one<{ status: string; safe_error: string }>("SELECT status, safe_error FROM jobs WHERE id = ?", r.jobId)).toMatchObject({ status: "failed", safe_error: expect.stringMatching(raw) });
    }
  });
});
