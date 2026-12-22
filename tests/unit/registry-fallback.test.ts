// The checks read the PRETEND registry (tests/fixtures/registry) only while no real studios/<slug>.json
// exists, and the real one the day one does (scripts/studio.mjs registryRootOf). A real registry whose
// generated wrangler.jsonc is missing is a stop, never a quiet fall back to the pretend one.
import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error plain .mjs without types
import { FIXTURE_REGISTRY_REL, effectiveWranglerText, hasRealStudios, loadEffectiveRegistry, registryRootOf } from "../../scripts/studio.mjs";
import { fixtureRegistry } from "./helpers/registry";

const tmpRoot = () => mkdtempSync(path.join(tmpdir(), "registry-fallback-"));

describe("which registry the checks read", () => {
  it("no studios folder, or only themes.json: the pretend registry", () => {
    const r = tmpRoot();
    expect(hasRealStudios(r)).toBe(false);
    expect(registryRootOf(r)).toBe(path.join(r, FIXTURE_REGISTRY_REL));
    mkdirSync(path.join(r, "studios"));
    writeFileSync(path.join(r, "studios", "themes.json"), "{}");
    expect(hasRealStudios(r)).toBe(false);
    expect(registryRootOf(r)).toBe(path.join(r, FIXTURE_REGISTRY_REL));
  });

  it("one real studios/<slug>.json: the real root, never the pretend one", () => {
    const r = tmpRoot();
    mkdirSync(path.join(r, "studios"));
    writeFileSync(path.join(r, "studios", "acme.json"), "{}");
    expect(hasRealStudios(r)).toBe(true);
    expect(registryRootOf(r)).toBe(r);
  });

  it("a real registry without its generated wrangler.jsonc stops (no quiet fall back to the pretend one)", () => {
    const r = tmpRoot();
    mkdirSync(path.join(r, "studios"));
    writeFileSync(path.join(r, "studios", "acme.json"), "{}");
    expect(() => effectiveWranglerText(r)).toThrow(/wrangler\.jsonc/);
  });

  it("the repo itself (no studios registered) reads the pretend registry, marked as such", () => {
    const e = loadEffectiveRegistry();
    expect(e.fixture).toBe(true);
    expect(e.studios.map((s: { slug: string }) => s.slug)).toEqual(fixtureRegistry().studios.map((s: { slug: string }) => s.slug));
  });
});
