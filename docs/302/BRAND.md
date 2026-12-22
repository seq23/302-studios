# Branding: two layers

Source: 302 Digital Brand Guide v2.0 and Colors and Fonts v2.0, shared by Will Terrell on 21 Dec 2026.

## Layer 1: 302 Digital (the company)

This layer is used on my302studio.com (the public home, privacy and terms pages, and the 302 team pages), on login
emails, and on a small "by 302 Digital" line in each studio's footer.

- **Mark:** {0}, a white zero inside amber curly braces on a navy square. Never redraw, recolor, stretch or add
  effects to it. Keep clear space of ¼ of its width on every side.
  - Files: `public/assets/brand/302/302-avatar-1024.svg` and `.png`.
  - Favicons: `favicon-32.png` and `apple-touch-icon-180.png`, both cut from the PNG.
  - The SVG draws the zero as live Inter text. Anywhere Inter may not load, use the PNG.
- **Retired:** `302-logo-NEW-FINAL.*` and `302-logo-for-pptx.png`, which are still in Will's Drive folder. Never use
  them.
- **Colors:**

  | Color | Hex |
  |---|---|
  | Navy | #0A0E1A |
  | Amber | #F59E0B |
  | Off-white | #FAFAF9 |
  | Gray | #6B7280 |

  Amber is never used as text on a light background, because it fails contrast. On light pages, amber may only fill
  or outline something, with navy text.
- **Type:** Inter 700 for headings and Inter 400 for body text. If Inter is missing, fall back to Helvetica Neue,
  then Arial.
- **Voice:** we write as "302 Digital" or "we". We use plain words and cite only real results. We never say who 302
  won't work with.

## Layer 2: each client's own brand (inside their studio)

Each client wants their studio to look like their own brand. A studio's look is config, never a code fork: it is
one theme entry in `studios/themes.json`, served as `/studio-theme.css`.

Adding a client's brand:

1. On handover (team pages, plan step 6), the 302 team gives the client's logo, plus their brand colors or their
   website link.
2. Claude runs the brand skill on what was given. It drafts the theme: accent, dark surface, page ground, focus
   color and two fonts. It checks contrast at 390 px in light and dark, and it never copies the 302 Digital colors.
3. The theme goes in as one `themes.json` entry, and the studio's registry entry names that theme. The client sees
   it at their first login.
4. If no brand is given, the studio uses `slate`, the neutral default for client studios.
