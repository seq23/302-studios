// The PRETEND registry for tests: tests/fixtures/registry (seven fixture studios on *.fixture.example.test).
// 302 ships no real studios (they live in each client's own fork), so every test that needs "a studio"
// reads these, never studios/<slug>.json or wrangler.jsonc.
import path from "node:path";
import fs from "node:fs";
// @ts-expect-error plain .mjs without types
import { FIXTURE_REGISTRY_REL, loadRegistry, wranglerConfig } from "../../../scripts/studio.mjs";

export const REPO_ROOT = path.resolve(__dirname, "../../..");
export const FIXTURE_ROOT = path.join(REPO_ROOT, FIXTURE_REGISTRY_REL as string);

export function fixtureRegistry(): any {
  return loadRegistry(FIXTURE_ROOT);
}
export function fixtureStudioFiles(): string[] {
  return fs.readdirSync(path.join(FIXTURE_ROOT, "studios")).filter((f) => f.endsWith(".json") && f !== "themes.json").sort();
}
export function fixtureStudioRaw(slug: string): any {
  return JSON.parse(fs.readFileSync(path.join(FIXTURE_ROOT, "studios", `${slug}.json`), "utf8"));
}
export function fixtureWrangler(): any {
  return wranglerConfig(fixtureRegistry());
}
export function fixtureThemes(): any {
  return fixtureRegistry().themes;
}
/** What the host-keys validator pins for the fixture studios (tests/fixtures/registry/pins.json). */
export function fixturePins(): { allowed: Record<string, string[]>; hostFirst: string[] } {
  return JSON.parse(fs.readFileSync(path.join(FIXTURE_ROOT, "pins.json"), "utf8"));
}
