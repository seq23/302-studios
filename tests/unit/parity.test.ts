// Studio parity (owner, 23 Oct 2026): every studio runs the same commit. scripts/parity-check.mjs.
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script
import { checkParity, parityStudios } from "../../scripts/parity-check.mjs";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const studios = [{ slug: "a", url: "https://a.example" }, { slug: "b", url: "https://b.example" }];
const ok = (slug: string, build = "abc1234def") => ({ ok: true, studio: slug, login: "code", build });

describe("studio parity", () => {
  it("passes when every studio answers as itself on the deployed commit", () => {
    expect(checkParity(studios, { a: ok("a"), b: ok("b") }, "abc1234def")).toEqual([]);
  });
  it("the sample studio (demo: true) must answer login open, and any other studio answering open still fails", () => {
    const mixed = [...studios, { slug: "demo", url: "https://demo.example", demo: true }];
    expect(checkParity(mixed, { a: ok("a"), b: ok("b"), demo: { ...ok("demo"), login: "open" } }, "abc1234def")).toEqual([]);
    expect(checkParity(mixed, { a: ok("a"), b: ok("b"), demo: ok("demo") }, "abc1234def").join("\n")).toMatch(/demo: login is "code", not the open login/);
  });
  it("negative proof: old code, no answer, wrong studio, open login, zero studios, no expected commit each fail", () => {
    const text = checkParity(studios, { a: ok("a", "old0000"), b: null }, "abc1234def").join("\n");
    expect(text).toMatch(/a: runs old0000, main deployed abc1234/);
    expect(text).toMatch(/b: https:\/\/b\.example\/healthz did not answer/);
    expect(checkParity(studios, { a: { ...ok("a"), studio: "b" }, b: { ...ok("b"), login: "open" } }, "abc1234def").join("\n")).toMatch(/a: answers as studio "b"[\s\S]*b: login is "open"/);
    expect(checkParity([], {}, "abc1234def")).toEqual(["no studios in the registry (Rule 0)"]);
    expect(checkParity(studios, { a: ok("a"), b: ok("b") }, "").join("\n")).toMatch(/no expected commit/);
  });
  it("a handed-over studio (studios/.private, made through the team form) is checked too, not only the public list", () => {
    const root = mkdtempSync(path.join(tmpdir(), "parity-"));
    cpSync(path.resolve(__dirname, "../../studios"), path.join(root, "studios"), { recursive: true });
    mkdirSync(path.join(root, "studios", ".private"), { recursive: true });
    writeFileSync(path.join(root, "studios", ".private", "studio9.json"), JSON.stringify({
      slug: "studio9", worker: "studio9-302", hostname: "studio9.my302studio.com", appName: "TEST Client",
      d1: { name: "studio9-302-db", id: "11111111-2222-3333-4444-555555555555" }, r2: { bucket: "studio9-302-media" },
    }));
    const slugs = parityStudios(root).made.map((s: { slug: string }) => s.slug);
    expect(slugs).toContain("studio9");
    expect(slugs).toContain("studio1");
  });
});
