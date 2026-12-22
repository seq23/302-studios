# 302 Studios: the approved plan

Approved 21 Dec 2026. Follow it in order. Costs and accounts: [`COSTS-AND-SIGNUPS.md`](COSTS-AND-SIGNUPS.md).

## Where it stands (21 Dec 2026)

- Live: https://my302studio.com (home, privacy, terms). This repo exists; no studio is deployed.
- Waiting: engine fixes land in the original first (step 1).

## Build order

1. **Finish the engine fixes in `creator-studios`** (email, AI backups, clipping, storage, long videos, view
   counts), prove them live, then bring them here. Copying earlier would copy the bugs.
2. **Independent review** by a creator, an agency owner, a video engineer, a designer and a lawyer. Their
   must-fixes join this list.
3. **Private repo** with no other studio's data, keys or history. Tested engine fixes flow one way, from the
   original to here.
4. **Fix the gaps below**, add 302's logo and colors, and rewrite every screen, email and help page for
   any client. Remove what the README, CLAUDE.md and RUNBOOK still say about the original's own studios
   **before** anyone at 302 gets access to this repo.
5. **Prove studio1 end to end:** invite, login, a 10-minute and a 45-minute video, clips, a digest, pause,
   download, delete. Then open studio2 to studio10.
6. **302 team pages on my302studio.com**, behind a login: hand over a studio (name, email, logo, invite), see
   each studio's usage and status, and read the costs and sign-ups page, built from
   `COSTS-AND-SIGNUPS.md`. Never on a public page or in the public site's files.
   Hand-over form (22 Dec 2026): built at `/team/new`; the keys it needs are RUNBOOK "Named stops" item 9. Not yet applied to the studio's theme: the logo is kept and shown, gap 9 does the branding.

## The gaps

1. **Video cutting** moves off GitHub to Cloudflare Containers.
2. **Client footage** goes only to AI that can't train on it. Free AI is for demos.
3. **Legal pages, terms and support contact** written for a paid product, for any client.
4. **Running it as a business:** list of studios, usage and limits per client, a warning to 302 at $20 a month,
   pause for non-payment, full download, and clean delete within 30 days of a client leaving.
5. **Less setup:** 302 supplies email, AI, storage and cutting. A client connects Buffer and their channels.
6. **Logins:** a 302 team login, and clients are told who can see their files.
7. **No campaign Clipping in 302** (owner, 21 Dec 2026: "clipping is aobut clipping other people's content and making moneny off of it; the studio itself creates clips fo the user's content"). 302 clients get clips cut from their own uploads, which the studio already does. The Clipping tab, its campaign jobs and auto-posting are switched off in every 302 studio's config; the code stays, retired, never deleted.
8. **YouTube sign-in** runs on the owner's existing Google web client "Sheila Studio production web" (project
   `sheilastudio-staging-p0`), whose redirect `https://my302studio.com/api/oauth/google/callback` was added
   22 Dec 2026 (owner: "Add my302studio.com to the Google app"). Every 302 client studio holds its ID and secret
   as the host secrets `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (0600 files in the host's secrets folder, set by
   `npm run studio:secrets <slug>`); the sample studio holds no secret. A client may still paste its own Google app
   on Setup, which replaces this one for that studio. Buffer or downloading the full video stay the fallback.
   Every 302 studio signs in through ONE return address, `https://my302studio.com/api/oauth/google/callback`,
   which the site hands to the right studio (`site/src/oauthRelay.ts`), so the Google app lists that one address
   and a new studio never needs a change in Google's console.
9. **Each client's own branding** (owner, 21 Dec 2026: "each customer will want their own branding"). 302 Digital's
   brand is on my302studio.com and login emails; inside a studio the client's own logo and colors are one theme in
   `studios/themes.json`, drafted by Claude with the brand skill from what 302 hands over. Steps: `BRAND.md`.
10. **302's AI account settings:** the OpenRouter key Will sent (21 Dec 2026, in the vault as
   `OPENROUTER_API_KEY_302`, $10 cap) must have "providers that may train on inputs" turned off in OpenRouter's
   privacy settings before any client footage or text reaches it. Only Will can set it; it goes in his email.

## Standing decisions

- Studio emails are weekly (Mondays) unless something really needs the client.
- Long videos can stay long; clips are a choice.
- 302 bills its clients directly; a studio only tracks active or paused.
- A written agreement on ownership, revenue and support is signed before any client pays.
