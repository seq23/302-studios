// 302 Studios has no campaign Clipping (plan ruling 21 Dec 2026); clips from the client's own videos stay.
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs, no types
import { loadRegistry, noCampaignClipping, wranglerConfig } from "../../scripts/studio.mjs";
import { parseClipping } from "../../shared/clipping";
import { FIXTURE_ROOT, REPO_ROOT } from "./helpers/registry";

function registryWith(extra: Record<string, unknown>) {
  const root = mkdtempSync(path.join(tmpdir(), "reg-"));
  mkdirSync(path.join(root, "studios"));
  const src = path.join(FIXTURE_ROOT, "studios");
  copyFileSync(path.join(src, "themes.json"), path.join(root, "studios", "themes.json"));
  const entry = JSON.parse(readFileSync(path.join(REPO_ROOT, "studios", "demo.json"), "utf8"));
  writeFileSync(path.join(root, "studios", "demo.json"), JSON.stringify({ ...entry, ...extra }));
  return root;
}

describe("no campaign Clipping in 302", () => {
  it("refuses a studio that turns the Clipping tab on, or links a clips studio", () => {
    expect(() => loadRegistry(registryWith({ clipping: { on: true } }))).toThrow(/no campaign Clipping/);
    expect(() => loadRegistry(registryWith({ clipsStudio: "other" }))).toThrow(/no clips studio/);
    expect(() => noCampaignClipping([{ slug: "a", clipping: { on: true } }])).toThrow(/no campaign Clipping/);
  });
  it("every generated studio has Clipping off, and an off block is allowed", () => {
    expect(() => loadRegistry(registryWith({ clipping: { on: false } }))).not.toThrow();
    expect(() => loadRegistry(REPO_ROOT)).not.toThrow();
    const cfg = JSON.parse(wranglerConfig(loadRegistry(REPO_ROOT)).replace(/^\s*\/\/.*$/gm, ""));
    const envs = Object.values(cfg.env ?? {}) as { vars?: { CLIPPING?: string } }[];
    expect(envs.length).toBeGreaterThan(0);
    for (const e of envs) expect(parseClipping(e.vars?.CLIPPING).on).toBe(false);
  });
});
