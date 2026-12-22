// A client's brand colour must never make text unreadable: for any #rrggbb the derived theme variables keep every
// text pair at WCAG 4.5:1 (a button's edge at 3:1). The contrast maths here is written out again on purpose: the test
// does not trust the code it checks.
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs, no types
import { accentVars } from "../../scripts/lib/accent.mjs";
import { themeToCss } from "../../worker/routes/studio";

const L = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => {
  const [x, y] = [L(a), L(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const LIGHT = ["#fbfbfa", "#ffffff", "#f4f4f1", "#ebebe6"];
const DARK = ["#121417", "#1a1d21", "#22262b"];
const CHROME = ["#1e2227", "#2e343b"];

let seed = 20261222;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const randomHex = () => `#${[0, 0, 0].map(() => Math.floor(rnd() * 256).toString(16).padStart(2, "0")).join("")}`;
const HEXES = [...Array.from({ length: 500 }, randomHex), "#ffff00", "#ffffff", "#000000", "#fdf6e3", "#001f3f", "#808080", "#767676", "#777777"];

describe("accentVars keeps every text pair readable", () => {
  it("for 500 random colours plus yellow, white, black, near-white, navy and the greys at the edge", () => {
    for (const hex of HEXES) {
      const { light, dark } = accentVars(hex);
      const why = (what: string) => `${hex}: ${what}`;
      expect(light["--gold"], why("the fill is the client's colour")).toBe(hex);
      for (const fill of [light["--gold"], light["--gold-deep"]]) expect(ratio(light["--accent-ink"], fill), why(`button text on ${fill}`)).toBeGreaterThanOrEqual(4.5);
      for (const s of LIGHT) {
        expect(ratio(light["--gold-ink"], s), why(`gold-ink on ${s}`)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(light["--focus-color"], s), why(`focus on ${s}`)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(light["--gold-edge"], s), why(`button edge on ${s}`)).toBeGreaterThanOrEqual(3);
      }
      for (const s of CHROME) expect(ratio(light["--gold-on-dark"], s), why(`gold on dark chrome ${s}`)).toBeGreaterThanOrEqual(4.5);
      for (const s of DARK) {
        for (const k of ["--primary", "--gold-ink", "--focus-color"]) expect(ratio(dark[k], s), why(`dark ${k} on ${s}`)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(dark["--gold-edge"], s), why(`dark edge on ${s}`)).toBeGreaterThanOrEqual(3);
      }
      expect(ratio(dark["--primary-text"], dark["--primary"]), why("text on the dark primary button")).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("the tints are the colour at fixed alphas, and every variable is safe for the stylesheet", () => {
    const { light, dark } = accentVars("#1a73e8");
    expect(light["--gold-soft"]).toBe("rgba(26, 115, 232, 0.32)");
    expect(light["--gold-faint"]).toBe("rgba(26, 115, 232, 0.1)");
    expect(light["--gold-glow"]).toBe("rgba(26, 115, 232, 0.24)");
    expect(dark["--gold-faint"]).toBe("rgba(26, 115, 232, 0.12)");
    // themeToCss drops an unsafe name or value silently: every one must survive it.
    const css = themeToCss({ light, dark } as never);
    for (const [k, v] of [...Object.entries(light), ...Object.entries(dark)]) expect(css, k).toContain(`${k}: ${v};`);
  });

  it("anything but #rrggbb is refused, so it can never reach a stylesheet", () => {
    for (const bad of ["", "#fff", "#FFFFFF", "red", "#12345g", "#1a73e8;}", "rgb(1,2,3)", "#1a73e80", null, undefined, 7]) expect(() => accentVars(bad as never), String(bad)).toThrow();
  });
});
