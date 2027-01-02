# Operations notes

Gotchas moved here from assistant memory on 31 Oct 2026. The rules are in `CLAUDE.md`; the studio
list and setup are in `README.md`.

## Free AI capacity
- Model calls run on free capacity only, in ONE order for every studio and every job (clip finding,
  clip making, cutting, long edits; root fix B, 21 Dec 2026): the studio's own Gemini key when it has
  one, then the **named** OpenRouter free models in `shared/models.json` (never `openrouter/free`: it
  served a 1.7B model that ran out of tokens thinking and answered nothing), then **Workers AI**
  through the Worker's AI binding, then an open text model on the GitHub runner's CPU
  (`TEXT_LOCAL=1`, `jobs/ai.py ask_local_text`; no account, no quota, slow). The list lives only in
  `shared/models.json`: change a model there, nowhere else. Reasoning models are told not to think
  (`reasoning.effort none`) so `max_tokens` goes to the answer; the always-thinking ones get a 12,000
  token floor. A model that answers 400/404/5xx once is skipped for the rest of that job, and the log
  line says why (`detail`).
- **Campaign discovery reads 5 campaigns at a time** and checks every answer. A campaign no model
  could read is kept as "not read yet" (`clip_discovery_runs.unread`), shown on the Clipping tab and
  tried again by the hourly lane at most 3 times a day, 2 hours apart
  (`worker/lib/clipping.ts retryUnreadDiscovery`). It is never dropped.
- **A free-tier OpenRouter key is 50 requests/day**, shared by cut, critic and golden-set jobs; one
  footage dump has needed ~45. Batch calls and lean on the second free source rather than buying
  credits. (An account that once bought $10 of credit gets 1,000/day; a studio's own key may not.)
- Each studio's Workers AI share is set in its registry entry; the shares must sum to **≤ 8,500 of
  the account's free 10,000 daily neurons** (`tests/unit/free-ai.test.ts`). Since 2 Nov 2026: the first host-run studio
  3,000, Porch & Party 2,500, three client studios 1,000 each.
- **When both free sources are spent for the day** every studio shows a calm note on every screen
  (Setup included): "Today's free AI is used up. To keep going, connect your own OpenRouter account",
  with the steps (`worker/lib/freeAiState.ts`, `app/components/FreeAiNote.tsx`; owner, 2 Nov 2026). A
  studio's own pasted key is used first, at its own cost; the host's key never pays (free models only).
- The hourly words pass takes `WORDS_PER_RUN` = 3 clips per studio (five studios carry the host's
  OpenRouter key; validator `free-quota-budgeted`).

## Hostnames
- A studio's old hostname stays attached via the registry's previous-hostnames list and **301s
  pages only, never the API** (`worker/lib/canonical-host.ts`).

## One codebase
- Every studio — client studios included — deploys from this repo's green `main`. Fix a studio by
  fixing it here; never port a change into another studio repo by hand.

## Schedule (cron lanes)
- Cloudflare crons are UTC only. Each studio runs three lanes (`scripts/studio.mjs cronsFor`,
  generated into `wrangler.jsonc`): buffer-sync hourly, the daily lane at `30 13 * * *` (07:30 CST /
  08:30 CDT), and the **Monday lane** (recap email, stats, brand finder, brief adjust).
- **The Monday lane is staggered per studio** (schedule rebalance, 1 Nov 2026), from each studio's
  `weeklyCron` in `studios/<slug>.json`: the first host-run studio `0 11 * * 1` (05:00 CST), then `20 11 * * 1`
  (05:20), `40 11 * * 1` (05:40), Porch & Party `0 12 * * 1` (06:00), the last `20 12 * * 1` (06:20, from 2 Nov 2026). Times are Central
  Standard Time; while daylight time is on they run an hour later by the clock. Studios without a
  `weeklyCron` stay on `0 12 * * 1`. Pinned by `tests/unit/weekly-stagger.test.ts`.
- GitHub Actions schedules (`parity`, `golden-set`) carry `timezone: America/Chicago`, so their
  times are Central all year: parity 09:17, golden-set Monday 01:23. `e2e` has no schedule (owner,
  8 Nov 2026): it runs on a push to main that changes app code (`app/`, `worker/`, `shared/`, build
  inputs) and on dispatch.

## Who gets studio email
- **No studio notice goes to the host developer** (the `DEVELOPER_EMAIL` address, in any Gmail spelling),
  from any studio but Porch & Party, and none names her as the reply-to (owner's rulings 1 Nov 2026: "I
  don't need creator studio emails at all, not even pnp studio", and 2 Nov 2026: "pnp is different since
  im running it u can keep that one"; `worker/lib/mailbox.ts`). A host-accounts studio's reply-to is its
  own owner. **Porch & Party (sample1) mails her again** (its `NOTIFY_EMAIL`), replies to her.
  `worker/services/email.ts routeRecipients` takes that mailbox off every notice of every other studio
  (a studio left with nobody logs `email.suppressed`, never a red Email light).
- **Kept:** login codes (she still signs in), a `[Test]` heads-up she presses for herself, and every
  email to the studio's own owner and notify list (each host-run studio gets its own).
- Pinned by `tests/unit/notify-override.test.ts` ("who mails the host developer").

## One email a week (digest), and why a studio's email fails
- Every studio has `emailDigest` on (`tests/unit/one-email-a-day.test.ts`). Mondays at her hour,
  only with real news (owner, 21 Dec 2026: "weekly unless something needs them for real"; Settings offers each day).
  Between Mondays only `urgent` notices are mailed, one email a day at most (`needsTick`, slot `need:<date>`): a failed
  post (alone, at most every 3 days), Buffer / a channel / full-video YouTube / the AI key disconnected, the 3-day file
  warning. Stats, research and premium-voice connections wait for Monday. A failed Monday email goes Tuesday. Files are
  never cleared while their last warning is still unsent; a nudge ("Time to dump") never makes news alone and goes
  once per idle spell; an all-zero weekly recap is not sent; stale notices are marked `expired_at` (never sent,
  never deleted). A failed digest is tried twice that day (`email_digests.attempts`), the next day carries it.
  Exempt: login codes, sends she asked for with a button, and a photo post's "Going out soon" (sent on its own
  before the post goes; a refused send is tried again on the next tick). `worker/lib/digest.ts`, `digestQueue.ts`.
  Also exempt: "your posts are ready" and "your YouTube video is ready" after an upload (`clips_ready`, `sendNow`
  at the two call sites): she asked for those posts and the upload screen promises that email.
- A refused send says why: the Email (Resend) light and `email_digests.error` carry Resend's error name and a
  scrubbed message. "key belongs to a domain that is not verified" (HTTP 400) = replace that studio's
  `RESEND_API_KEY` with a key on a verified domain (found 21 Dec 2026 on two studios).

## Schedule
- Every scheduled job, in Central time, is listed in `docs/SCHEDULE.md` (rebalanced 1 Nov 2026).

## Long videos
- How a 45-minute, 4 GB upload is cut, how it is proven weekly, and the 19 old "RuntimeError at common.py:480" failures: `docs/LONG_VIDEOS.md`.

## Form proofs (test sign-in)

The team-site and studio forms sit behind an emailed code, so a deploy could not be proven without a person typing
one. `site/src/team/testHarness.ts` mints short sessions for that, and `scripts/form-proof.mjs` uses them.

Rerun the proofs for PRs #6 #18 #20 #68 #73, after a deploy (the key never leaves the vault):

    cd ~/GitHub/boss-os && npm run -s vault:run -- node ~/GitHub/302-studios/scripts/form-proof.mjs
    # --only 6,18   some of them      --studio studio3   another TEST studio
    # add `| tee ~/Work/tasks/302-form-proof-result.md` to keep the result (the PR's outcome check reads it)

Exit 0 all passed, 1 a proof failed (it prints expected and seen), 2 nothing could be proven. The first run of #68
or #73 creates one studio named "TEST Form Proof", owned by the TEST owner address; later runs reuse it. #68 also
starts a redeploy of the TEST studio it edits. Nothing is deleted: a "delete" in #18 is scheduled 30 days out and
cancelled in the same run.

### A failed setup's cause on /team/studios (local, no key)

A failed report needs the setup job's signature, so this is proven on a local team site, never the live one:

    node scripts/cause-proof.mjs

It starts the site with a fresh local database and keys made up for that run, signs in as the TEST owner, makes
"TEST Form Proof", sends a signed failed report and prints the line the page renders (`CAUSE-ON-PAGE Cause: ...`).
Exit 0 shown, 1 not shown, 2 the local site did not start. `selftest-team-cause.yml` runs it on pull requests and main.

### Walking the sign-up while it is closed

`/start` shows the public the waitlist until sign-up opens. This prints a one-time link that opens the real sign-up
in one browser, so the whole Stripe test-mode walk can be done on the live site:

    cd ~/GitHub/boss-os && npm run -s vault:run -- node ~/GitHub/302-studios/scripts/start-test-link.mjs

- Paste the link into the address bar of a private window (it takes the place of any /team sign-in in that browser).
  It works once, and the session lasts 15 minutes.
- It works only while the site's `STRIPE_SECRET_KEY` is a test-mode key (`sk_test_` or `rk_test_`). With a live key
  the command exits 1 and `/start` stays the waitlist.
- The business name must start with `TEST ` and the email must be a `+test-` plus-address of the developer inbox (the
  command prints it); anything else is refused. Checkout, webhook, emails and the TEST studio then run as for anyone.
  A person, not an agent, enters Stripe's test card.

What a TEST session may touch (`shared/testIdentity.ts` holds the names):

- Identity: only `+test-` plus-addresses of the developer inbox, which is the deploy-time secret `DEVELOPER_EMAIL`
  on the site Worker (set once with `wrangler secret put`) and on every studio; unset, the harness is closed.
  The plain inbox address is a real member.
- "A TEST studio": its name starts with "TEST" and its owner is that inbox. Studio slugs are all `studioN`, so
  there is no `test-` slug to check.
- Team site: the pages and forms in `testAllowed`, everything else 403. Studio: `testMay` in
  `worker/lib/testSession.ts` (setup and connection forms only, nothing that spends AI money).
- Sessions last 15 minutes. Minting needs `TEST_HARNESS_KEY` (vault and site Worker secret); without it, or with a
  bad signature, `/team/test/*` is 404. To switch the harness off, delete that Worker secret.
