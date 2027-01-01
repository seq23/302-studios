// A finished upload that is held never sits silent (1 Jan 2027). The real case: a new studio's only
// video, fully uploaded, waited on a niche brief the free search had failed; Work showed no reason,
// the Uploads light stayed green and nothing tried again.
import { describe, expect, it } from "vitest";
import { briefState, retryHeldBrief } from "@worker/lib/nicheBrief";
import { runCron } from "@worker/crons/index";
import { sendIdleDumps } from "@worker/routes/dumps";
import type { Env } from "@worker/env";
import { workStages } from "@shared/work";
import { harness } from "./helpers/studio-fix-env";

type H = Awaited<ReturnType<typeof harness>>;
// The Work tab is a per-studio upgrade (studios/<slug>.json).
const ON = { UPGRADES: JSON.stringify({ workView: true }) } as Partial<Env>;
const WHY = "The free web search brought back nothing, so your niche could not be researched yet.";
const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();

async function upload(h: H, id: string, o: { waiting?: string | null; archivedBy?: string | null; second?: string } = {}) {
  h.db.raw.prepare("INSERT INTO dumps (id, door, notes, status, created_at, waiting_setup_at, archived_at, archived_by) VALUES (?, 'new', '', 'uploading', ?, ?, ?, ?)").run(id, ago(8), o.waiting ?? null, o.archivedBy ? ago(1) : null, o.archivedBy ?? null);
  for (const [i, status] of ["uploaded", o.second].filter(Boolean).entries()) {
    h.db.raw.prepare("INSERT INTO assets (id, dump_id, file_name, mime_type, r2_key, upload_status, created_at) VALUES (?, ?, 'a.mov', 'video/quicktime', ?, ?, ?)").run(`ast_${id}_${i}`, id, `raw/${id}/${i}`, status!, ago(8));
    await h.r2.FILES.put(`raw/${id}/${i}`, new Uint8Array(10));
  }
}
function failedBrief(h: H, hoursAgo: number, n = 1) {
  for (let i = 0; i < n; i++) h.db.raw.prepare("INSERT INTO niche_briefs (id, status, error, created_at, updated_at) VALUES (?, 'failed', ?, ?, ?)").run(`nbr_${i}_${hoursAgo}`, WHY, ago(hoursAgo + n - i), ago(hoursAgo));
}
const runs = (h: H) => h.one<{ n: number }>("SELECT COUNT(*) AS n FROM niche_briefs").n;
const holdOf = async (h: H, id: string) => {
  const list = await h.call("GET", "/api/work");
  const one = await h.call("GET", `/api/work/${id}`);
  expect([list.status, one.status], JSON.stringify(list.json)).toEqual([200, 200]);
  const inList = (list.json.dumps as { id: string; hold: unknown }[]).find((d) => d.id === id)!.hold;
  expect((one.json.dump as { hold: unknown }).hold).toEqual(inList);
  return inList as { kind: string; message: string } | null;
};

describe("a failed brief that holds a finished upload is tried again by itself", () => {
  it("the hourly cron tries again; a brief that answers then sends the upload", async () => {
    const h = await harness(ON, { brief: false });
    await upload(h, "dmp_held", { waiting: ago(6) });
    failedBrief(h, 2);
    await runCron(h.env as Env, "0 * * * *");
    expect(runs(h)).toBe(2);
    expect(h.one<{ n: number }>("SELECT COUNT(*) AS n FROM jobs WHERE type = 'niche' AND ref_id LIKE 'brief/%'").n).toBe(1);
  });

  it("waits an hour, then doubles, never more than a day apart", async () => {
    for (const [tries, hours, again] of [[1, 0.9, false], [1, 1.1, true], [3, 3.9, false], [3, 4.1, true], [9, 23, false], [9, 25, true]] as const) {
      const h = await harness(ON, { brief: false });
      await upload(h, "dmp_held", { waiting: ago(48) });
      failedBrief(h, hours, tries);
      expect(await retryHeldBrief(h.env as Env), `${tries} runs, ${hours}h`).toBe(again);
      expect(runs(h)).toBe(tries + (again ? 1 : 0));
    }
  });

  it("never with nothing held, nothing she put away, or a brief that is already ready", async () => {
    const h = await harness(ON, { brief: false });
    failedBrief(h, 30);
    await upload(h, "dmp_unsent");
    await upload(h, "dmp_away", { waiting: ago(30), archivedBy: "her" });
    expect(await retryHeldBrief(h.env as Env)).toBe(false);
    const ready = await harness();
    await upload(ready, "dmp_held", { waiting: ago(30) });
    const before = runs(ready);
    expect(await retryHeldBrief(ready.env as Env)).toBe(false);
    expect(runs(ready)).toBe(before);
  });
});

describe("Work says why a finished upload has not started", () => {
  it("held by a failed brief: the reason and that it tries again; the upload step reads done", async () => {
    const h = await harness(ON, { brief: false });
    await upload(h, "dmp_held", { waiting: ago(6) });
    failedBrief(h, 2);
    const brief = await briefState(h.env as Env);
    expect(brief).toMatchObject({ state: "failed" });
    // The card says it in one short line; the job's longer reason stays on the niche brief line (review of #104).
    expect(await holdOf(h, "dmp_held")).toEqual({ kind: "failed", message: "Your video is safe. We could not finish the research your posts need. We will keep trying, or tap Try again." });
    const d = (await h.call("GET", "/api/work/dmp_held")).json.dump as { stages: { key: string; state: string; note: string }[] };
    expect(d.stages[0]).toMatchObject({ key: "upload", state: "done", note: "1 file saved" });
  });

  it("held while the brief runs: the waiting line; never sent: Make my posts, with no six hour promise once the brief failed", async () => {
    const h = await harness(ON, { brief: false });
    await upload(h, "dmp_held", { waiting: ago(0.1) });
    await upload(h, "dmp_unsent");
    expect((await holdOf(h, "dmp_held"))!.kind).toBe("waiting");
    expect((await holdOf(h, "dmp_unsent"))!.message).toMatch(/Tap Make my posts\. If you leave it, it starts by itself after about 6 hours\./);
    failedBrief(h, 0.1);
    expect((await holdOf(h, "dmp_unsent"))!.message).toMatch(/Tap Make my posts\.$/);
  });

  it("says nothing while a file is still uploading", async () => {
    const h = await harness(ON);
    await upload(h, "dmp_half", { second: "uploading" });
    expect(await holdOf(h, "dmp_half")).toBeNull();
    const stages = workStages({ status: "uploading", files: 2, files_uploaded: 1 } as never);
    expect(stages[0]).toMatchObject({ state: "working", note: "1 of 2 files saved" });
  });
});

describe("the Uploads light", () => {
  it("is not green while a finished upload has been held over an hour", async () => {
    const h = await harness(ON, { brief: false });
    await upload(h, "dmp_held", { waiting: ago(0.5) });
    const light = () => h.one<{ light: string; fix_guide: string | null; note: string }>("SELECT light, fix_guide, note FROM health WHERE name = 'Uploads'");
    await sendIdleDumps(h.env as Env);
    expect(light().light).toBe("green");
    h.db.raw.prepare("UPDATE dumps SET waiting_setup_at = ?").run(ago(2));
    await sendIdleDumps(h.env as Env);
    expect(light()).toMatchObject({ light: "yellow", fix_guide: "niche-brief", note: "1 finished upload has not started. Open Work to see why." });
  });
});
