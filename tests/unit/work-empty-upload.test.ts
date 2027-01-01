// An upload that never got a file is not something the studio is making: Work leaves it out (it showed
// "Upload: working, 0 of 0 files saved" for ever, studio6, 1 Jan 2027). Nothing is deleted.
import { describe, expect, it } from "vitest";
import type { Env } from "@worker/env";
import { harness } from "./helpers/studio-fix-env";

const WORK_ON = { UPGRADES: JSON.stringify({ workView: true }) } as Partial<Env>;

describe("the Work list and uploads with no files", () => {
  it("leaves out an upload with no file, keeps every upload that has one, and deletes nothing", async () => {
    const h = await harness(WORK_ON);
    await h.dumpWith("dmp_made", [{ id: "ast_made", name: "talk.mp4", mime: "video/mp4" }]);
    h.db.raw.exec(`INSERT INTO dumps (id, door, notes, status, created_at) VALUES ('dmp_empty', 'new', '', 'uploading', '2026-12-31T03:35:26.000Z');
      INSERT INTO dumps (id, door, notes, status, created_at) VALUES ('dmp_dropped', 'new', '', 'uploading', '2026-12-31T04:00:00.000Z');
      INSERT INTO assets (id, dump_id, file_name, mime_type, r2_key, upload_status) VALUES ('ast_gone', 'dmp_dropped', 'a.mp4', 'video/mp4', 'raw/dmp_dropped/a', 'aborted');
      INSERT INTO dumps (id, door, notes, status, created_at) VALUES ('dmp_half', 'new', '', 'uploading', '2026-12-31T05:00:00.000Z');
      INSERT INTO assets (id, dump_id, file_name, mime_type, r2_key, upload_status) VALUES ('ast_half', 'dmp_half', 'b.mp4', 'video/mp4', 'raw/dmp_half/b', 'uploading');`);
    const list = await h.call("GET", "/api/work");
    expect(list.status).toBe(200);
    expect(list.json.dumps.map((d: { id: string }) => d.id).sort()).toEqual(["dmp_half", "dmp_made"]);
    expect(h.one<{ n: number }>("SELECT COUNT(*) AS n FROM dumps").n).toBe(4);
  });
});

describe("what the upload screen may promise", () => {
  it("says an unsent upload will not start by itself while the niche research has failed", async () => {
    const h = await harness();
    h.db.raw.exec("INSERT INTO dumps (id, door, status) VALUES ('dmp_one', 'new', 'uploading')");
    const starts = async () => ((await h.call("GET", "/api/dumps/dmp_one")).json.dump as { starts_by_itself: boolean }).starts_by_itself;
    h.db.raw.exec("DELETE FROM niche_briefs");
    expect(await starts()).toBe(true);
    h.db.raw.exec("INSERT INTO niche_briefs (id, status, origin, error, created_at, updated_at) VALUES ('nbr_x', 'failed', 'research', 'no accounts found', '2026-12-31T00:00:00Z', '2026-12-31T00:00:00Z')");
    expect(await starts()).toBe(false);
  });
});
