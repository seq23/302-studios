// The "What you dumped" page, as she sees it. Only clip cutting names what the studio saw in a file
// (worker/jobs/cut.ts), so a full video for YouTube must not sit under "Not sorted yet" for ever.
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

const view = vi.hoisted(() => ({ files: [] as Record<string, unknown>[], status: "ready" }));
vi.mock("../../app/components/ui", () => ({
  useLoad: () => ({ data: { dump: { id: "dmp_1", created_at: "2026-12-01T12:00:00Z", status: view.status, ready_at: null, clip_counts: null }, files: view.files, unused: 0 } }),
  PageHead: () => null,
  Empty: () => null,
  HelpButton: () => null,
  Modal: () => null,
  Skeleton: () => null,
}));

// @ts-expect-error a .tsx page, imported by a test only to render it
const { DumpFiles } = await import("../../app/pages/DumpFiles");

const file = (extra: Record<string, unknown>) => ({ id: "ast_1", kind: "video", filename: "kitchen.mp4", size_bytes: 1000, duration_s: 60, role_label: null, used_by: [], clears_on: null, cleared: false, ...extra });
const page = (extra: Record<string, unknown>, status = "ready") => {
  view.files = [file(extra)];
  view.status = status;
  return renderToString(createElement(MemoryRouter, null, createElement(DumpFiles))).replace(/<!-- -->/g, "");
};

describe("What you dumped", () => {
  it("a full video is never shown as waiting to be sorted", () => {
    const html = page({ full_video: true });
    expect(html).toContain("Original deleted once the studio has made its finished copy.");
    expect(html).not.toContain("Not sorted yet");
  });
  it("a full video whose job failed never claims a finished copy was made", () => {
    const html = page({ full_video: true }, "failed");
    expect(html).not.toContain("once the studio has made its finished copy");
    expect(html).toContain("The finished copy was not made.");
    expect(page({ full_video: true, clears_on: "2027-01-14T12:00:00Z" }, "failed")).toContain("Original kept until");
  });
  it("a clip upload still says so until the cut has looked at it, then says what it saw", () => {
    expect(page({})).toContain("Not sorted yet");
    const seen = page({ role_label: "the hook" });
    expect(seen).toContain("The studio saw: <strong>the hook</strong>");
    expect(seen).not.toContain("Not sorted yet");
  });
});
