import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs, no types
import { loadRegistry, themeFor } from "../../scripts/studio.mjs";
// @ts-expect-error plain .mjs, no types
import { accentVars } from "../../scripts/lib/accent.mjs";
// @ts-expect-error plain .mjs, no types
import { buildStudioEntry } from "../../scripts/lib/private-registry.mjs";

const reg = loadRegistry();
const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);

describe("a client's brand colour reaches the studio theme (panel Decision 4)", () => {
  it("studio1 and the demo studio's themes are byte-identical to before this feature (hashes taken from origin/main)", () => {
    const by = Object.fromEntries(reg.studios.map((s: { slug: string }) => [s.slug, s]));
    expect(sha(themeFor(by.studio1, reg.themes))).toBe("6eb28d707537286e");
    expect(sha(themeFor(by.demo, reg.themes))).toBe("630870dc60b3caeb");
  });

  it("with no colour the slate theme is unchanged; with one, only the accent variables move", () => {
    const plain = themeFor({ slug: "studio9", appName: "Example Boutique", theme: "slate" }, reg.themes);
    const branded = themeFor({ slug: "studio9", appName: "Example Boutique", theme: "slate", brandAccent: "#e91e63" }, reg.themes);
    expect(plain).toEqual(themeFor({ slug: "studio9", appName: "Example Boutique", theme: "slate", brandAccent: undefined }, reg.themes));
    const a = accentVars("#e91e63");
    expect(branded.light).toEqual({ ...plain.light, ...a.light });
    expect(branded.dark).toEqual({ ...plain.dark, ...a.dark });
    expect(branded.light["--gold"]).toBe("#e91e63");
    // Every var the accent does not own is the slate's own, untouched.
    for (const k of Object.keys(plain.light)) if (!(k in a.light)) expect(branded.light[k]).toBe(plain.light[k]);
    expect(branded.wordmark).toEqual(plain.wordmark);
  });

  it("a bad colour never reaches a theme or a registry entry", () => {
    expect(() => themeFor({ slug: "studio9", appName: "X Co", theme: "slate", brandAccent: "red; }" }, reg.themes)).toThrow();
    for (const bad of ["red", "#FFF", "#12345g", "#1234567", "javascript:1", "#E91E63"]) {
      expect(() => buildStudioEntry({ slug: "studio9", name: "Example Boutique", brand_accent: bad })).toThrow(/brand colour/);
    }
  });

  it("the entry carries brandAccent only when a colour was chosen", () => {
    expect(buildStudioEntry({ slug: "studio9", name: "Example Boutique", brand_accent: null })).not.toHaveProperty("brandAccent");
    expect(buildStudioEntry({ slug: "studio9", name: "Example Boutique" })).not.toHaveProperty("brandAccent");
    expect(buildStudioEntry({ slug: "studio9", name: "Example Boutique", brand_accent: "#e91e63" }).brandAccent).toBe("#e91e63");
  });
});
