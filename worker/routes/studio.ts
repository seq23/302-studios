// The studio's identity, from its registry entry (studios/<slug>.json → wrangler vars APP_NAME,
// OWNER_NAME, STUDIO_SLUG, STUDIO_THEME). One codebase, a theme per studio, never a code fork:
//   GET /api/studio        name, owner's first name, wordmark and whether it has a logo (public: the login screen needs it)
//   GET /api/studio/logo   the studio's own logo picture (public), 404 when there is none
//   GET /studio-theme.css  the studio's palette and type as CSS custom properties over
//                          app/styles/tokens.css (index.html links it before the app's own CSS)
import { Hono } from "hono";
import type { Env, Vars } from "../env";
import { studioSlug } from "../env";
import { parseJson } from "../lib/db";
import { logoObject } from "../lib/brandLogo";

export interface StudioTheme {
  /** A Google Fonts stylesheet URL for the theme's families. */
  fonts?: string;
  /** Token overrides for light mode: "--name": "value". */
  light?: Record<string, string>;
  /** Token overrides for dark mode. */
  dark?: Record<string, string>;
  /** The wordmark: a name set in the display face, an optional small tag line under it, and a mark glyph. */
  wordmark?: { name: string; tag?: string; mark?: string };
  /** Browser chrome colour (meta theme-color). */
  chrome?: string;
  /** The tab icon, a path under /assets/brand/ (the sample studio's own logo). */
  favicon?: string;
}

const NAME = /^--[a-z0-9-]+$/;
// A value may never close the declaration or the block, or open markup.
const SAFE_VALUE = /^[^;{}<>\\]+$/;
const FONTS_URL = /^https:\/\/fonts\.googleapis\.com\/css2\?[^"'()\s<>]+$/;

export function readTheme(env: Pick<Env, "STUDIO_THEME">): StudioTheme {
  return parseJson<StudioTheme>(env.STUDIO_THEME, {});
}

function block(vars: Record<string, string> | undefined): string {
  return Object.entries(vars ?? {})
    .filter(([k, v]) => NAME.test(k) && typeof v === "string" && SAFE_VALUE.test(v))
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");
}

/** The theme as CSS. Pure; unsafe names, values and font URLs are dropped, never echoed. */
export function themeToCss(theme: StudioTheme): string {
  const out: string[] = [];
  if (theme.fonts && FONTS_URL.test(theme.fonts)) out.push(`@import url("${theme.fonts}");`);
  const light = block(theme.light);
  const dark = block(theme.dark);
  // :not(#_) lifts each rule one id-level above app/styles/tokens.css, so the studio's theme wins
  // whatever order the two stylesheets load in, and its dark blocks still beat its light one.
  if (light) out.push(`:root:not(#_) {\n${light}\n}`);
  if (dark) {
    out.push(`@media (prefers-color-scheme: dark) {\n  :root:not(#_):not([data-theme="light"]) {\n${dark.replace(/^/gm, "  ")}\n  }\n}`);
    out.push(`:root:not(#_)[data-theme="dark"] {\n${dark}\n}`);
  }
  return out.join("\n") + "\n";
}

export const studio = new Hono<{ Bindings: Env; Variables: Vars }>();

studio.get("/", async (c) => {
  const t = readTheme(c.env);
  return c.json({
    slug: studioSlug(c.env),
    appName: c.env.APP_NAME,
    ownerName: c.env.OWNER_NAME ?? "",
    wordmark: t.wordmark ?? { name: c.env.APP_NAME },
    logo: (await logoObject(c.env)) !== null,
    chrome: t.chrome ?? null,
    favicon: t.favicon && /^\/assets\/brand\/[a-z0-9-]+\.svg$/.test(t.favicon) ? t.favicon : null,
  });
});

/**
 * The studio's own logo, public (the sign-in screen shows it before anyone is signed in). Served as a picture only:
 * the type comes from the bytes, `nosniff` stops a browser guessing, and a strict CSP means an SVG opened on its own
 * can run nothing and load nothing. No logo, or one that is not a picture: 404, and the screens fall back to the name.
 */
studio.get("/logo", async (c) => {
  const logo = await logoObject(c.env);
  if (!logo) return c.text("Not found", 404);
  const obj = await c.env.FILES.get(logo.key);
  if (!obj) return c.text("Not found", 404);
  return new Response(obj.body, {
    headers: {
      "Content-Type": logo.type,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      "Cache-Control": "public, max-age=300",
    },
  });
});

export const themeCss = new Hono<{ Bindings: Env; Variables: Vars }>();

themeCss.get("/", (c) => {
  c.header("Content-Type", "text/css; charset=utf-8");
  c.header("Cache-Control", "public, max-age=300");
  return c.body(themeToCss(readTheme(c.env)));
});
