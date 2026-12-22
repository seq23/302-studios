// A client's brand colour, turned into the theme variables a studio needs so every text pair stays readable
// (WCAG 2.1 contrast, 4.5:1 for text: https://www.w3.org/TR/WCAG21/#dfn-contrast-ratio). Pure: hex in, variables out.
// The colour is the client's choice; the readable ink, the darker and lighter shades are derived, never chosen.
export const ACCENT_RE = /^#[0-9a-f]{6}$/;
export const MIN_TEXT = 4.5;

// The surfaces text sits on, from studios/themes.json (slate) and app/styles/tokens.css.
export const LIGHT_SURFACES = ["#fbfbfa", "#ffffff", "#f4f4f1", "#ebebe6"]; // --paper, --ivory, --cream, --parchment
export const DARK_SURFACES = ["#121417", "#1a1d21", "#22262b"]; // --bg, --surface, --surface-2
export const ON_DARK_CHROME = ["#1e2227", "#2e343b"]; // --espresso, --espresso-2: the help button, step numbers, toasts
export const DARK_INK = "#000000"; // not the studio's #1b1d21: only black on white-or-black reaches 4.5:1 for every colour (4.58 at the crossover)
export const WHITE = "#ffffff";

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c) => `#${c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
const lin = (v) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
export const luminance = (hex) => {
  const [r, g, b] = rgb(hex).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** Mix `hex` toward `target` by t (0 = hex, 1 = target). */
const mix = (hex, target, t) => {
  const a = rgb(hex);
  const b = rgb(target);
  return toHex(a.map((v, i) => v + (b[i] - v) * t));
};
const minContrast = (c, surfaces) => Math.min(...surfaces.map((s) => contrast(c, s)));

/** The nearest shade of `hex` toward `target` that reaches `need`:1 on every surface (in 1% steps); `target` itself always does. */
function shadeFor(hex, target, surfaces, need = MIN_TEXT) {
  for (let i = 0; i <= 100; i++) {
    const c = mix(hex, target, i / 100);
    if (minContrast(c, surfaces) >= need) return c;
  }
  return target;
}
export const MIN_EDGE = 3; // WCAG 1.4.11: the edge of a button against the page

const alpha = (hex, a) => `rgba(${rgb(hex).join(", ")}, ${a})`;

/** The text on a fill of this colour: white, else the studio's dark ink, whichever reads (one always does: 4.58:1 or more, which is why the dark ink is pure black). */
export const inkOn = (hex) => (contrast(WHITE, hex) >= contrast(DARK_INK, hex) ? WHITE : DARK_INK);

/**
 * Theme variables for a studio whose client chose `hex` (#rrggbb, lowercase). Returns { light, dark } to lay over the slate theme.
 * Throws on anything but #rrggbb, so a bad value can never reach a stylesheet.
 */
export function accentVars(hex) {
  if (typeof hex !== "string" || !ACCENT_RE.test(hex)) throw new Error("accentVars: the colour must be #rrggbb");
  const ink = inkOn(hex);
  // Hover: darker, but never so dark that the button's own text stops reading on it.
  let deep = hex;
  for (let i = 18; i >= 0; i--) {
    const c = mix(hex, "#000000", i / 100);
    if (contrast(ink, c) >= MIN_TEXT) {
      deep = c;
      break;
    }
  }
  const goldInk = shadeFor(hex, "#000000", LIGHT_SURFACES);
  const darkInk = shadeFor(hex, "#ffffff", DARK_SURFACES);
  const onChrome = shadeFor(hex, "#ffffff", ON_DARK_CHROME);
  // The button's outline: the colour itself when the page shows it, else the nearest shade that does (a white or yellow button stays visible).
  const edgeLight = shadeFor(hex, "#000000", LIGHT_SURFACES, MIN_EDGE);
  const edgeDark = shadeFor(hex, "#ffffff", DARK_SURFACES, MIN_EDGE);
  return {
    light: {
      "--gold": hex,
      "--gold-deep": deep,
      "--gold-ink": goldInk,
      "--gold-on-dark": onChrome,
      "--gold-edge": edgeLight,
      "--gold-soft": alpha(hex, 0.32),
      "--gold-faint": alpha(hex, 0.1),
      "--gold-line": alpha(hex, 0.32),
      "--gold-glow": alpha(hex, 0.24),
      "--accent-ink": ink,
      "--focus-color": goldInk,
      "--login-bg": `radial-gradient(circle at 85% 10%, ${alpha(hex, 0.16)}, transparent 32%), linear-gradient(135deg, #ffffff, #f4f4f1)`,
      "--shadow-btn": `0 8px 18px ${alpha(hex, 0.2)}`,
    },
    dark: {
      "--primary": darkInk,
      "--primary-text": "#121417",
      "--gold-ink": darkInk,
      "--gold-on-dark": onChrome,
      "--gold-edge": edgeDark,
      "--gold-soft": alpha(hex, 0.3),
      "--gold-faint": alpha(hex, 0.12),
      "--focus-color": darkInk,
      "--login-bg": `radial-gradient(circle at 85% 10%, ${alpha(hex, 0.14)}, transparent 32%), linear-gradient(135deg, #1a1d21, #121417)`,
    },
  };
}
