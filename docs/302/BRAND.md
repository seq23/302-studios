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

Each client's studio shows the client's own name, logo and brand colour (owner, 21 Dec 2026: "each customer will want
their own branding"). It is data, never a code fork, and none of it is in this public repo: it lives in the team
database and in the client's own studio.

Adding a client's brand (panel: `~/Work/tasks/302-client-brand-panel.md`):

1. On the hand-over form (`/team/new`) the 302 team gives the business name, optionally the logo (with a tick that the
   client allows 302 to use it) and optionally a brand colour (`#rrggbb`).
2. Provisioning copies the logo into the studio's own storage and the colour becomes the studio's accent
   (`scripts/lib/accent.mjs` picks readable ink, light and dark; it is checked by a contrast property test). The name is
   the studio's name everywhere, including the browser tab.
3. Later, 302 changes the name or colour from `/team/studios` ("Edit brand"); that studio alone is redeployed
   (about 3 minutes).
4. No colour means the neutral default (`slate`); no logo means the plain square mark beside the name.

Not built (so never promised): fonts, a favicon from the logo, the logo or colour in the weekly email, replacing the
logo from the team page, a client-facing Brand screen, custom domains, custom CSS (refused).
