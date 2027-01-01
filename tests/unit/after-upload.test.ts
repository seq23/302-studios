// After an upload (Will Terrell, 31 Dec 2026: "I wasn't sure where it went or when it would be
// finished"): the upload screen says it is saved, what is left and where it is; Work says the step it
// is on and when to come back.
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { COME_BACK, comingLine, workStages } from "@shared/work";

const view = vi.hoisted(() => ({ data: null as unknown }));
vi.mock("../../app/components/ui", () => {
  const through = ({ children }: { children?: unknown }) => children ?? null;
  return {
    useLoad: () => ({ data: view.data, error: null, reload: () => {} }),
    useToast: () => ({ ok: () => {}, bad: () => {} }),
    Card: through,
    Notice: through,
    PageHead: ({ lede }: { lede?: unknown }) => lede ?? null,
    Empty: () => null,
    HelpButton: () => null,
    Modal: () => null,
    Skeleton: () => null,
  };
});
vi.mock("../../app/state", () => ({ useApp: () => ({ me: { workView: true, demo: false } }) }));
vi.mock("../../app/components/DumpHistory", () => ({ DumpHistory: () => null }));
vi.mock("../../app/components/NicheBriefLine", () => ({ NicheBriefLine: () => null }));
vi.mock("../../app/components/LooksLikeLine", () => ({ LooksLikeLine: () => null }));

// @ts-expect-error a .tsx page, imported by a test only to render it
const { Dump } = await import("../../app/pages/Dump");
// @ts-expect-error a .tsx page, imported by a test only to render it
const { Work, stillMoving, pollEvery } = await import("../../app/pages/Work");

const render = (path: string) =>
  renderToString(
    createElement(
      MemoryRouter,
      { initialEntries: [path] },
      createElement(
        Routes,
        null,
        createElement(Route, { path: "/dump/:id", element: createElement(Dump) }),
        createElement(Route, { path: "/work", element: createElement(Work) }),
        createElement(Route, { path: "/work/:id", element: createElement(Work) }),
      ),
    ),
  ).replace(/<!-- -->/g, "");

const upload = (status: string, asset = "uploaded") => ({
  dump: { id: "dmp_1", door: "new", status, notes: "", clips_made: 0, progress: null, error_summary: null, waiting_line: null },
  assets: [{ id: "ast_1", file_name: "a.mp4", upload_status: asset, size_bytes: 10, mime_type: "video/mp4" }],
  sound: { camera: "keep" }, // the screen reads /api/settings through the same mocked loader
});

describe("the upload screen once the files are in", () => {
  it("saved and not yet sent: says so, names the one button left, links to this upload on Work", () => {
    view.data = upload("uploading");
    const html = render("/dump/dmp_1");
    expect(html).toContain("Upload complete and saved.");
    expect(html).toContain("tap “Make my posts” below");
    expect(html).toContain("starts by itself after about 6 hours");
    expect(html).toContain('href="/work/dmp_1"');
  });

  it("one file in and one still going: never says complete", () => {
    const one = upload("uploading");
    view.data = { ...one, assets: [...one.assets, { ...one.assets[0], id: "ast_2", upload_status: "uploading" }] };
    expect(render("/dump/dmp_1")).not.toContain("Upload complete");
  });

  it("niche research failed: saved, with no promise that it starts by itself", () => {
    const u = upload("uploading");
    view.data = { ...u, dump: { ...u.dump, starts_by_itself: false } };
    const html = render("/dump/dmp_1");
    expect(html).toContain("Upload complete and saved.");
    expect(html).not.toContain("starts by itself");
  });

  it("a file still not in: never says complete", () => {
    view.data = upload("uploading", "uploading");
    expect(render("/dump/dmp_1")).not.toContain("Upload complete");
  });

  it("sent: where to watch it and when to come back", () => {
    view.data = upload("cutting");
    const html = render("/dump/dmp_1");
    expect(html).toContain("Your upload is in");
    expect(html).toContain(COME_BACK);
    expect(html).toContain("Watch it on Work");
    expect(html).toContain('href="/work/dmp_1"');
  });
});

const stagesOf = (status: "queued" | "cutting") =>
  workStages({ status, error_summary: null, files: 1, files_uploaded: 1, progress: null, clips_made: 0, words_pending: 0, under_bar: 0, held_by_check: 0 });

describe("Work says the step an upload is on and when to come back", () => {
  it("queued, cutting, a named stop, and done", () => {
    expect(comingLine(stagesOf("queued"), "queued", null)).toBe(`Starting now. ${COME_BACK}`);
    expect(comingLine(stagesOf("cutting"), "cutting", null)).toContain("Now: Transcript (");
    expect(comingLine(stagesOf("cutting"), "cutting", null)).toContain(COME_BACK);
    expect(comingLine(stagesOf("queued"), "queued", "No AI model answered yet.")).toBe("No AI model answered yet.");
    expect(comingLine([], "ready", null)).toBeNull();
    expect(comingLine([], "uploading", null)).toBeNull();
  });

  it("on the card and on the upload's own page", () => {
    const dump = { id: "dmp_1", created_at: "2026-12-30T21:00:00Z", notes: "", status: "cutting", clips_made: 0, fraction: 0.25, stages: stagesOf("cutting"), hold: null, waiting_note: null };
    view.data = { dumps: [dump] };
    expect(render("/work")).toContain(COME_BACK);
    view.data = { dump, clips: [], passed_over: [], left_out: "", decided_by: { engine: {}, calls: {} } };
    expect(render("/work/dmp_1")).toContain(COME_BACK);
  });
});

describe("the send tap and the open page (review of #104)", () => {
  it("the page keeps refreshing for anything held, whatever the reason", () => {
    for (const kind of ["unsent", "failed", "waiting"]) expect(stillMoving({ status: "uploading", stages: [], hold: { kind, message: "" } })).toBe(true);
    expect(stillMoving({ status: "cutting", stages: [], hold: null })).toBe(true);
    expect(stillMoving({ status: "queued", stages: [], hold: null })).toBe(true);
    expect(stillMoving({ status: "ready", stages: [], hold: null })).toBe(false);
  });

  it("asks every 5 seconds while something is being made, once a minute while all that is left is held, then stops", () => {
    const d = (status: string, held = false) => ({ status, stages: [], hold: held ? { kind: "waiting", message: "" } : null });
    expect(pollEvery([d("uploading", true)])).toBe(60_000);
    expect(pollEvery([d("uploading", true), d("cutting")])).toBe(5000);
    expect(pollEvery([d("ready")], true)).toBe(5000); // a clip is being re-made
    expect(pollEvery([d("ready")])).toBeNull();
    expect(pollEvery([])).toBeNull();
  });

  it("an upload with no clips yet does not open with two zeros", () => {
    const dump = { id: "dmp_1", created_at: "2026-12-30T21:00:00Z", notes: "", status: "uploading", clips_made: 0, fraction: 0.25, stages: [], hold: null, waiting_note: null };
    const page = (passed: unknown[]) => {
      view.data = { dump, clips: [], passed_over: passed, left_out: "", decided_by: { engine: {}, calls: {} } };
      return render("/work/dmp_1");
    };
    expect(page([])).not.toContain("under your bar or turned down");
    expect(page([{ id: "c1", reason: "x", title: "t", source: [], score_reasons: [] }])).toContain("1 clip under your bar or turned down");
  });

  it("a saved-and-waiting reply is a normal note; a real problem stays red", async () => {
    const { failureToast } = await vi.importActual<{ failureToast: (e: unknown, f: string) => { bad: boolean; text: string } }>("../../app/components/ui");
    // importActual, not import(): a plain import would pull the browser file into the worker typecheck.
    const { ApiFailure } = await vi.importActual<{ ApiFailure: new (status: number, body: { error: string; waiting?: boolean }) => Error }>("../../app/lib/api");
    expect(failureToast(new ApiFailure(409, { error: "Saved and waiting.", waiting: true }), "x")).toMatchObject({ text: "Saved and waiting.", bad: false });
    expect(failureToast(new ApiFailure(409, { error: "Add at least one video first." }), "x").bad).toBe(true);
    expect(failureToast(new Error(""), "That didn’t work.")).toMatchObject({ text: "That didn’t work.", bad: true });
  });
});
