// A full video whose job failed never gets its finished copy, so its upload is not deleted that way.
// On 302's storage the daily sweep still clears it on the shared dates (14 days after upload), so the
// page must show that date; on her own storage nothing clears it. worker/lib/dumpFiles.ts originalsRule.
import { describe, expect, it } from "vitest";
import { originalsRule } from "../../worker/lib/dumpFiles";
import { HOST_STORAGE } from "../../worker/domain/tidy";

const uploaded = "2026-12-20T12:00:00Z";
const db = { prepare: () => ({ bind: () => ({ first: async () => ({ open_job: 0, sent3: null, uploaded_at: uploaded }) }) }) };
const env = (extra: Record<string, unknown>) => ({ DB: db, FAKE_SERVICES: "1", ...extra }) as never;
const dump = (status: string) => ({ id: "dmp_1", kind: "full_video", status, ready_at: null, originals_kept: 0 });

describe("originals of a failed full video", () => {
  it("on 302's storage it shows the day the sweep clears the upload", async () => {
    const r = await originalsRule(env({ HOST_STORAGE_GB: "40" }), dump("failed"));
    expect(r.fullVideo).toBe(true);
    expect(r.kept).toBe(false);
    const want = new Date(Date.parse(uploaded) + HOST_STORAGE.rawAfterUploadDays * 86400_000);
    expect(r.clear).not.toBeNull();
    expect(Date.parse(r.clear as string)).toBeGreaterThanOrEqual(Date.parse(want.toISOString().slice(0, 10)));
  });
  it("a full video that did not fail keeps the copy rule, with no date", async () => {
    const r = await originalsRule(env({ HOST_STORAGE_GB: "40" }), dump("ready"));
    expect(r).toEqual({ kept: false, clear: null, fullVideo: true });
  });
  it("on her own storage nothing clears a failed full video's upload", async () => {
    const r = await originalsRule(env({ FILES_PLACE: "own" }), dump("failed"));
    expect(r.clear).toBeNull();
  });
});
