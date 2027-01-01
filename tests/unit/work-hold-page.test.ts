// Work, as she sees it, for a finished upload that has not started: the reason sits on the upload's
// card and on its own page, with the one tap that moves it.
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const view = vi.hoisted(() => ({ data: null as unknown }));
vi.mock("../../app/components/ui", () => {
  const through = ({ children }: { children?: unknown }) => children ?? null;
  return {
    useLoad: () => ({ data: view.data, error: null, reload: () => {} }),
    useToast: () => ({ ok: () => {}, bad: () => {} }),
    Notice: through,
    PageHead: () => null,
    Empty: () => null,
    HelpButton: () => null,
    Modal: () => null,
    Skeleton: () => null,
  };
});

// @ts-expect-error a .tsx page, imported by a test only to render it
const { Work } = await import("../../app/pages/Work");

const dump = (hold: { kind: string; message: string } | null) => ({ id: "dmp_1", created_at: "2026-12-30T21:00:00Z", notes: "", status: "uploading", clips_made: 0, fraction: 0.25, stages: [], hold });
const page = (path: string) =>
  renderToString(
    createElement(MemoryRouter, { initialEntries: [path] }, createElement(Routes, null, createElement(Route, { path: "/work", element: createElement(Work) }), createElement(Route, { path: "/work/:id", element: createElement(Work) }))),
  ).replace(/<!-- -->/g, "");
const both = (hold: { kind: string; message: string } | null) => {
  view.data = { dumps: [dump(hold)] };
  const list = page("/work");
  view.data = { dump: dump(hold), clips: [], passed_over: [], left_out: "", decided_by: { engine: {}, calls: {} } };
  return [list, page("/work/dmp_1")];
};

describe("Work, a finished upload that has not started", () => {
  it.each([
    ["unsent", "Make my posts"],
    ["failed", "Try again"],
  ])("%s: the reason and the button, on the card and on the upload's page", (kind, button) => {
    for (const html of both({ kind, message: "Your upload is saved but has not started." })) {
      expect(html).toContain("Your upload is saved but has not started.");
      expect(html).toContain(`>${button}</button>`);
    }
  });

  it("waiting: the reason, no button to press", () => {
    for (const html of both({ kind: "waiting", message: "Learning your niche first." })) {
      expect(html).toContain("Learning your niche first.");
      expect(html).not.toContain("Make my posts");
      expect(html).not.toContain("Try again");
    }
  });

  it("nothing held: nothing said", () => {
    for (const html of both(null)) expect(html).not.toContain("data-hold");
  });
});
