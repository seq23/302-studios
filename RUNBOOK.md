# RUNBOOK — creator-studios

"runbook creator-studios" opens this. What it is and why: `README.md`. Rules: `CLAUDE.md`.

## Named stops

Only a secret or an account the host alone holds stops anything; each one is here with the
paste-ready command, and nothing else waits on it (the feature runs in practice mode meanwhile).

0. **my302studio.com team login** (Sequoia and Will, then anyone an owner adds at /team/admin). Nothing
   about it exists on 302's Cloudflare account until the account holder runs this; until then
   `/team` says plainly that codes cannot be sent, and `npm run deploy:site` stops with
   `[TEAM_D1_NOT_CREATED]` or `[TEAM_SECRET_MISSING]`. With 302's own wrangler sign-in
   (`HOME=~/.config/302-cloudflare CLOUDFLARE_ACCOUNT_ID=<302 account>`), from `site/`:
   `npx wrangler d1 create my302studio-team` (copy the id into `site/wrangler.jsonc` `database_id`, commit),
   `openssl rand -hex 32 | npx wrangler secret put TEAM_SESSION_SECRET`, and
   `npx wrangler secret put TEAM_SEED` (paste the two owner emails separated by a comma; it is read only while the
   team table is empty, and is never committed). The sender is Cloudflare Email Service from
   the `login` sender on my302studio.com (the same one `site/wrangler.jsonc` allows): onboard the domain under Compute > Email Service (the $5 Cloudflare plan already in
   `docs/302/COSTS-AND-SIGNUPS.md` includes 3,000 emails; no new spend). Without the sender, nobody can log in, and the screen says so.
   **The studio list (/team/studios)** reads each studio over a signed door with one shared key, made once:
   `openssl rand -hex 32 > ~/.config/302-studios/secrets/TEAM_ADMIN_KEY && chmod 600 ~/.config/302-studios/secrets/TEAM_ADMIN_KEY`,
   then from `site/`: `npx wrangler secret put TEAM_ADMIN_KEY < ~/.config/302-studios/secrets/TEAM_ADMIN_KEY`; every studio
   gets it from `npm run studio:secrets <slug>`. Until then the list says "Not linked" and no button does anything.
   Pause: the client sees "This studio is paused" and nothing scheduled runs. Delete: paused now; on the date
   (within 30 days) an hourly run deletes every file in 302's storage and every row in its database (worker/lib/studioState.ts);
   the empty Worker and database stay until `wrangler delete` by hand. Download: one JSON file with every table
   (no logins, codes or keys) and a link to every file.
1. **Porch & Party Studio's own OpenRouter key** (AI writing; owner's word 22 Oct 2026). Creating
   an API key needs the host's logged-in OpenRouter page and shows the key once, so only the host
   can copy it. Until then AI writing on Porch & Party runs on starter text (practice). At
   openrouter.ai → Keys → New Key: name `creator-studios-pnp`, Expiration 180 days, Credit limit →
   Custom amount `0` (free models only; $0 can never be spent), Create, Copy. Then in Terminal:
   `pbpaste > ~/.config/302-studios/secrets/sample1/OPENROUTER_API_KEY && chmod 600 ~/.config/302-studios/secrets/sample1/OPENROUTER_API_KEY && npm run studio:secrets sample1 -- --only=OPENROUTER_API_KEY`
2. **Porch & Party Studio's own Resend key** (studio email). It sends today with the host's
   sending-only studio key (the same Resend account and domain as the host-run studio's, from its own
   From address in the 0600 file STUDIO_EMAIL_FROM). A key of its own needs the host's Resend login: resend.com →
   API Keys → Create API key, name `creator-studios-pnp-email`, Sending access, domain
   mail.<host zone>, Add, Copy. Then:
   `pbpaste > ~/.config/302-studios/secrets/sample1/RESEND_API_KEY && chmod 600 ~/.config/302-studios/secrets/sample1/RESEND_API_KEY && npm run studio:secrets sample1 -- --refresh --only=RESEND_API_KEY`
3. **The host-run studio's Google sign-in client** (YouTube uploads straight to her channel). It lives in the
   host's Google Cloud project, like the original owner's, and a web OAuth client can only be created in the
   console with the host's Google login. Until then the host-run studio's Connect YouTube is a practice
   connection. In console.cloud.google.com → project `<host Google project>` → APIs & Services →
   Credentials → Create credentials → OAuth client ID → Web application, name "<host-studio>",
   authorized redirect URI `https://<host-studio hostname>/api/oauth/google/callback`
   (the studio's own hostname; it is also shown on the host-run studio's Setup → Google sign-in),
   then either paste the Client ID and secret on the host-run studio's Setup → Google sign-in, or put them in
   0600 secret files (README "Secrets") and set them:
   ```bash
   D=${CS_SECRETS_DIR:-~/.config/302-studios/secrets}; mkdir -p "$D" && chmod 700 "$D"
   (umask 077; read -rs -p 'Client ID: ' V && printf '%s' "$V" > "$D/<SLUG>_GOOGLE_CLIENT_ID"); echo
   (umask 077; read -rs -p 'Client secret: ' V && printf '%s' "$V" > "$D/<SLUG>_GOOGLE_CLIENT_SECRET"); echo
   cd ~/GitHub/creator-studios && npm run studio:secrets <slug>
   ```

4. **Photo posts: the platform tokens** (Porch & Party `sample1` and the host-run studio; shared/photoPosts.ts).
   Posts are planned, get their heads-up and Skip, then WAIT ("Connect Facebook" on Photos, a grey
   "Photo posts (<platform>)" light) until each token exists. None is in the vault or the secrets
   folder yet (checked by name 22 Oct 2026). Each is the account owner's own:
   - **Facebook** `FACEBOOK_PAGE_ID` + `FACEBOOK_PAGE_TOKEN`: a long-lived Page token with
     `pages_manage_posts`, pasted on that studio's Setup → Facebook Page (checked live, stored
     encrypted; the Worker secrets of the same names are read second).
   - **Pinterest** `PINTEREST_ACCESS_TOKEN` + `PINTEREST_BOARD_ID` (Setup → Pinterest). Porch &
     Party has no Pinterest business account yet; creating one is the owner's.
   - **Instagram / TikTok** go through the studio's own **Buffer** key (Setup → Posting).
   - **The photo maker** (videos and the face / house-number check) runs on the studio's job
     runner (Setup → Clip cutting). Until then the photo set posts as the uploads are (JPG/PNG), the
     videos wait, and a studio with face/address rules (Porch & Party) holds every post until the
     check has run.
5. **Files on another Cloudflare account (`r2.s3`, the host-run studio)**. Its keys live only in the host's
   vault (`CS_<SLUG>_CF2_R2_*`, `CF2_ACCOUNT_ID`). If a key is missing on the Worker every request
   fails with `FILES_S3_SECRETS_MISSING`; put the 0600 files back and run
   `npm run studio:secrets <slug>` (README "A host-run studio: whose account runs what").
6. **File clean-up paused** (light "File clean-up", yellow, guide `setup-email`), for originals in a
   creator's OWN storage: cleared only after the 14- and 3-day emails reached her; with no studio
   email nothing there is cleared. The host's shared storage never pauses (its originals clear on the
   day, with the 3-day email when there is one). Fix: Setup → Email (or the host's `RESEND_API_KEY`
   file + `npm run studio:secrets <slug>`).
7. **No storage yet** (light "Storage", yellow, guide `own-storage`; only a studio whose `hostStorageGb`
   is 0, never a 302 client studio, which has 40 GB of 302's storage). With no share, uploads, clips, voice overs and photo posts wait for the
   owner's own bucket. Only she can make it (her own account): Settings → Storage walks her through free
   Backblaze B2 with no card, then **Move my files** copies the old files. Nothing for the host to run.
8. **Shared storage full** (light "Storage", red, guide `own-storage`): the daily lane cleared every
   original already cut and is still over 90% of the studio's `hostStorageGb`. Uploads past the share
   are refused with a pointer to Use your own storage; the client adds their own. A 302 client's share is
   40 GB, the most any studio may have (`HOST_STORAGE.maxClientGb`, test-pinned).

9. **Handing over a client studio (/team/new)** (built 22 Dec 2026, PLAN step 10; nothing in it runs until these keys exist).
   The form stores the client's name, email and logo in the team database only; the public repo never has them
   (validator `private-registry-untracked`). Each key is read from a 0600 file in `~/.config/302-studios/secrets/`
   and piped on stdin, never typed. Site Worker (from `site/`, 302's wrangler sign-in as in item 0):
   `TEAM_ADMIN_KEY` (the same file as above) and `PROVISION_DISPATCH_TOKEN` (a GitHub token that can start workflows
   on `seq23/302-studios`, Actions only): `npx wrangler secret put <NAME> < <file>`. GitHub `reviewed-main` environment
   (`gh secret set <NAME> --env reviewed-main -R seq23/302-studios < <file>`): `TEAM_ADMIN_KEY`,
   `PLATFORM_OPENROUTER_API_KEY`, `DEVELOPER_EMAIL`, `STUDIO_DISPATCH_TOKEN` (the same token as the site's
   `PROVISION_DISPATCH_TOKEN`) and `STUDIO_SECRETS_TOKEN` (a token with secrets:write on the repo); the Cloudflare pair is already there. The `provision-studio`
   workflow runs on `main` only. Named stops it shows on /team/studios (and in its log): `PREFLIGHT_KEYS` (a key above
   is empty; nothing was made), `REGISTRY_UNREADABLE`, `NO_START_KEY` / `COULD_NOT_START` (GitHub would not start the job: Retry),
   `STORAGE_FAILED`, `DEPLOY_FAILED`, `SECRETS_FAILED`, `CHECK_FAILED` (Retry starts the setup again; nothing is deleted), `INVITE_NOT_SENT` (live but the email did not go: "Send the invite again"). Deploy warns
   `HANDOVER_SECRET_MISSING` and `NO_TEAM_ADMIN_KEY` when the key is not set (it skips handed-over studios); with the
   key set and the site down, the deploy is red. A new web address can take some minutes to appear, so the check waits for the zone's own name servers before it asks, then retries for up to 10 more minutes. To finish a studio without emailing its owner: `gh workflow run provision-studio.yml -f slug=studio<N> -f invite=false`. That holds the email for that run only: for a trial sign-up not yet marked handed over, the site's daily retry (16:00 UTC) starts setup again with the email on, so mark it handed over on the team Studios page first if the owner must not be emailed.

## The studios

`node scripts/studio.mjs list`. One registry entry each in `studios/`; `wrangler.jsonc` is
generated (`npm run studio:gen`).

| Studio | Address (Workers Custom Domain, zone `<host zone>`) | Old address |
| --- | --- | --- |
| Host-run studio | https://<host-studio hostname> | https://<host-studio>.<host>.workers.dev → 301 |
| Porch & Party (slug sample1) | https://<client-studio-1 hostname> | https://<old client-studio-1 hostname> and https://<client-studio-1>.<host>.workers.dev → 301 |
| Second host-run studio (was Sample 2) | https://<second host-run studio hostname> | https://<old client-studio-2 hostname> and https://<client-studio-2>.<host>.workers.dev → 301 |
| Sample 3 | https://<client-studio-3 hostname> | https://<client-studio-3>.<host>.workers.dev → 301 |
| Clips Studio (slug clips, the host's own clipping studio) | https://<clips-studio hostname> (after `npm run studio:create clips`) | https://<clips-studio>.<host>.workers.dev → 301 |

The hostname is the `hostname` field of the registry entry; renaming a studio is that field plus
`npm run studio:deploy <slug>` (README "Rename a studio"). Only these names on the zone belong
to this repo: the apex site and the `mail.` email records are not ours and are never touched.

Platform sender (login codes only): `Studio sign-in` from `login@mail.<host zone>`, the host's own
Resend account (sending-only key in the 0600 file `PLATFORM_RESEND_API_KEY`). Change it on every
studio: `node scripts/studio.mjs secrets --all --refresh --only=PLATFORM_RESEND_API_KEY,PLATFORM_EMAIL_FROM`.

D1 `creator-studios-<slug>-db`, R2 `creator-studios-<slug>-files`, Worker `<slug>studio`, all on 302's own Cloudflare account (set `CLOUDFLARE_ACCOUNT_ID`; there is no default).

## Held clips are redone on their own

Owner's standing rule (23 Oct 2026): a clip that is not up to par, or was held by something broken,
is redone by the studio itself, never by asking her. The hourly lane runs `worker/lib/autoRedo.ts`
in every studio: up to 3 held clips an hour go through Try another version (a different moment, a
different look, the cause's one-tap fixes), at most 2 times per clip per check version, never a
clip she approved, rejected or put on the Calendar, her own edit, or one whose video was cleared.
No email; the redone clip appears in Review. The **Clip redo** light says what each run did.

**When a build fixes a check that held clips** (a bug in the face check, the critic, the bar): bump
that cause's `check` in `shared/holdCauses.ts` and add its `history` line. Clips held under the
older version are redone automatically on the next hourly run, with a fresh allowance of 2.

## Common tasks

```bash
npm run studio:create <slug>        # new studio: D1 + R2, migrate, deploy, secrets, smoke, URL + link
npm run studio:deploy <slug>        # one studio (build, migrate, deploy, smoke)
npm run deploy:all                  # every studio (what deploy.yml runs on green main)
npm run studio:secrets <slug>       # set the secrets it is missing (never rotates SECRETS_KEY)
npm run studio:invite <slug>        # a new first-login link for a client studio (single use, 14 days)
node scripts/studio.mjs start-over <slug> <dumpId> [--service="<a Brand Profile service>"] [--shape=transformation|walkthrough|talking|montage]
                                    # the studio's own Start over, signed with its 0600 JOB_SHARED_SECRET (worker/routes/ops.ts):
                                    # New clips go, approved/posted/rejected clips and uploads stay; no browser login needed
node scripts/studio.mjs finish-cut <slug> <dumpId>
                                    # a cut that SAVED its clips but was marked failed after (a timed-out callback):
                                    # back to ready, nothing deleted, its light/email/editors/voice overs run;
                                    # refuses (409) when its latest cut did not save clips, then use start-over
node scripts/studio.mjs niche <slug>
                                    # the niche research now, when due (no playbook yet, or the Brand Profile changed):
                                    # the daily lane's rule (worker/lib/niche.ts); the clips' default style until past videos exist

# read a studio's D1 (example: who owns sample1, which services are set up; never secret values)
npx wrangler d1 execute creator-studios-sample1-db --remote --env sample1 --json \
  --command "SELECT key, value FROM settings WHERE key = 'owner_email'"
npx wrangler d1 execute creator-studios-sample1-db --remote --env sample1 --json \
  --command "SELECT service, status, updated_at FROM connections"

# live logs of one studio
npx wrangler tail --env <slug> --format pretty
```

### Prove a login code went out (without reading anyone's inbox)

```bash
# 1. ask for a code through the real form's endpoint
curl -s -X POST https://<host-studio hostname>/api/auth/request \
  -H 'content-type: application/json' -d "{\"email\":\"$(cat ~/.config/302-studios/secrets/<slug>/OWNER_EMAIL)\"}"
# 2. the provider id the Worker recorded for it
npx wrangler d1 execute creator-studios-<slug>-db --remote --env <slug> --json \
  --command "SELECT provider_id, sent_at FROM emails_sent WHERE kind = 'login_code' ORDER BY sent_at DESC LIMIT 1"
# 3. Resend's own record of it (platform key from its 0600 secret file, piped, never shown)
cat "${CS_SECRETS_DIR:-$HOME/.config/302-studios/secrets}/PLATFORM_RESEND_API_KEY" \
  | (read -r K; curl -s "https://api.resend.com/emails/<provider_id>" -H "Authorization: Bearer $K") | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d.get("last_event"), d.get("created_at"))'
```

## Secrets per studio

| Name | Where from | Studios |
| --- | --- | --- |
| `SESSION_SECRET`, `JOB_SHARED_SECRET` | generated at create | all |
| `SECRETS_KEY` | generated at create; **never rotate** (it decrypts every key pasted on Setup) | all |
| `PLATFORM_RESEND_API_KEY` | secret file `PLATFORM_RESEND_API_KEY` (host's own Resend, sending-only, domain `mail.<host zone>`) | all (login codes only) |
| `PLATFORM_EMAIL_FROM` | `Studio sign-in` from `login@mail.<host zone>` (`PLATFORM_FROM`, `scripts/studio.mjs`) | all |
| `OWNER_EMAIL` | secret file `<slug>/OWNER_EMAIL` (never committed; README "Owner email") | host-run studio (required); a client only if set |
| `DEVELOPER_EMAIL` | shared secret file `DEVELOPER_EMAIL` (`<slug>/DEVELOPER_EMAIL` overrides; never committed; README "Login"): the host developer's email-code login, full access, never claims a studio | all (required) |
| `GITHUB_DISPATCH_TOKEN` | `gh auth token` (host's GitHub) | host-run studio |
| `YOUTUBE_API_KEY` | secret file `YOUTUBE_API_KEY` (host's Google project, the original owner's key) | host-run studio |
| `OPENROUTER_API_KEY` | secret file `<slug>/OPENROUTER_API_KEY` (host's personal OpenRouter, key `creator-studios-<slug>`, $10 credit limit) | host-run studio only |
| `PLATFORM_OPENROUTER_API_KEY` | 302's own OpenRouter key: a 0600 file `<secrets dir>/<slug>/PLATFORM_OPENROUTER_API_KEY` per client studio, set at `studio:create` / `studio:secrets` (a missing file stops creation; never the demo or a host-accounts studio, which get none). It is what runs a client's AI on the cheapest capable model (`shared/models.json` `paid`) until the client pastes their own Claude, OpenAI or Gemini API key on Connect, which then runs first on that provider's cheapest model; a failing own key falls back to this one and shows red on Connect. | client studios only |
| `RESEND_API_KEY` | secret file `<slug>/RESEND_API_KEY` (host's personal Resend, sending-only key `creator-studios-<slug>-email`, domain `mail.<host zone>`) | host-run studio only |
| `STUDIO_EMAIL_FROM` | secret file `<slug>/STUDIO_EMAIL_FROM` (the studio sender (the host-run studio's name) on `mail.<host zone>`; replies go to `DEVELOPER_EMAIL`) | host-run studio only |
| `FIRECRAWL_API_KEY` | secret file `<slug>/FIRECRAWL_API_KEY` (host's personal Firecrawl) | host-run studio only |
| `HUNTER_API_KEY` | secret file `<slug>/HUNTER_API_KEY` (host's personal Hunter) | host-run studio only |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | secret files `<SLUG>_GOOGLE_CLIENT_ID` / `<SLUG>_GOOGLE_CLIENT_SECRET` when present (named stop 1) | host-run studio |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (302) | shared secret files `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in the secrets folder (0600): the ONE Google web client "original studio production web" (project `<host Google project>`; its redirect `https://my302studio.com/api/oauth/google/callback` was added 22 Dec 2026, `site/src/oauthRelay.ts` hands the answer to the right studio). A new 302 client studio gets both: add `"GOOGLE_CLIENT_ID": "file:GOOGLE_CLIENT_ID"` and `"GOOGLE_CLIENT_SECRET": "file:GOOGLE_CLIENT_SECRET"` to its `hostSecrets`, then `npm run studio:secrets <slug> -- --only=GOOGLE_CLIENT_ID,GOOGLE_CLIENT_SECRET`. Allowed only on a `*.my302studio.com` client (list: `KEYS_ON_302_CLIENT`, `scripts/lib/owner-identifiers.mjs`); never the sample studio | every 302 client studio |

The five host-key files live in `~/.config/302-studios/secrets/<slug>/` (0600). A client studio
never carries them: `secretPlan` refuses them and the Worker strips them on a client even if set
(`worker/lib/hostKeys.ts`, owner decision 7 Oct 2026). To rotate one: write the new value to its file,
then `node scripts/studio.mjs secrets <slug> --refresh --only=<NAME>`.

GitHub repo secrets: `CLOUDFLARE_API_TOKEN` (already set; the deploy token),
`CLOUDFLARE_ACCOUNT_ID`, `JOB_SHARED_SECRET_<SLUG>` (set by `studio:create`; the job workflows pick
`JOB_SHARED_SECRET_<STUDIO>` from the dispatch). A client studio's jobs run in the client's own
repository (Setup → Clip cutting), never here; until then its practice cutter runs in the Worker.

## Free-model quota (studio intelligence)

The host OpenRouter key (the host-run studio, Porch & Party Studio, and the golden set's `GOLDEN_OPENROUTER_API_KEY`)
is the owner's $0-routing account since 24 Oct 2026: not free tier, so 1,000 free-model calls a day,
reset 00:00 UTC, with a $0 key limit (a paid model can never bill). The 1,000 is shared with her other
repos; the studios keep to about 500 (`STUDIOS_DAILY_CEILING`, jobs/ai.py). Before that it was a
free-tier key at 50 a day. A dump needs about 11 (3 batched shot-sheet calls, 1 copy call, 3 batched
critic calls, re-cuts; a 19-video dump about 25), capped at 40 per job (`OPENROUTER_JOB_BUDGET`,
jobs/ai.py) with 10 kept for the hooks and words check (`OPENROUTER_WORDS_RESERVE`). The Worker's
hourly words pass writes at most 8 clips a run per studio. The key lives in each studio's 0600 file
`<secrets dir>/<slug>/OPENROUTER_API_KEY` (`npm run studio:secrets <slug> --refresh
--only=OPENROUTER_API_KEY`); other client studios carry no host OpenRouter key (only one pasted on their own Setup). When the
day's quota is used, a 429 "free-models-per-day" stops further calls at once and the local open
vision model (Qwen2-VL-2B, Apache-2.0, on the runner's CPU, about 1 to 2 minutes a picture) reads the
footage instead; the words fall back to the grounded neutral lines and the critic to its rules.
Every cut logs `ai.calls` per provider. Ruled out 23 Oct 2026: Workers AI (the account's included
neurons were already used that day by other Workers; more is billed), Hugging Face (no credits left,
the account cannot pay), GitHub Models (no longer answers).

## Niche research (monthly, $0)

The daily lane starts `job-niche` (jobs/niche_research.py) once a month per studio, as soon as its
Brand Profile is locked: free web search (common.Web) and at most 2 free AI calls
(`OPENROUTER_JOB_BUDGET=2`), else the baseline playbook with the studio's own words. The result is
stored in `niche_playbooks`, sent once as a short note (email kind `niche_note`; Porch & Party's goes
only to NOTIFY_EMAIL) and shown on the Brand page. Health light: "What's working in your niche". A
failed run retries after 3 days; the clips use the last playbook meanwhile.

## Clipping

What it does and the gates: README "Clipping". The host's studio is `clips`: Clipping on, master
switch off (`running: false`), Do it for me on by default.

**Making the clips studio** (once; the host runs it): its 0600 files in `<secrets dir>/clips/`:
`OWNER_EMAIL` (required), and optional `OPENROUTER_API_KEY`, `RESEND_API_KEY`, `STUDIO_EMAIL_FROM` (a
missing one is a named stop and that service stays in practice mode); the shared `PLATFORM_RESEND_API_KEY`
and `DEVELOPER_EMAIL` files; `gh auth login` (the job token). Then `npm run studio:create clips`: it
makes the D1 and R2, writes the D1 id into `studios/clips.json` (commit it), deploys, sets the
secrets and the GitHub secret `JOB_SHARED_SECRET_CLIPS`, and smokes it. Until then every `--all` run
(deploy, secrets, parity) leaves it out with `NAMED STOP [STUDIO_NOT_CREATED] clips`.

**The gates, in order** (Do it for me): rights → disclosure first → the critic → the buyer read
(a model; unsure holds) → the legal line. A failed gate holds the clip with its stop
(`SWITCHED_OFF`, `NO_RIGHTS`, `CAMPAIGN_CLOSED`, `NO_DISCLOSURE`, `CRITIC_HELD`, `BUYER_READ_NO`,
`BUYER_READ_UNSURE`, `LEGAL_LINE`) and reason; every outcome is a `clip_auto` row:

```bash
npx wrangler d1 execute creator-studios-clips-db --remote --env clips --command "SELECT clip_id, outcome, stop, reason, pulled_back_at, created_at FROM clip_auto ORDER BY created_at DESC LIMIT 20"
```

**Pull back**: the clip's Pull back on Clipping (posts not yet out leave the calendar and Buffer;
one already out is named). Everything: Do it for me off, or the master switch off (the hourly
Buffer run takes still-planned campaign clips off with their reason).

**Lights** (fix guides in `shared/clipping.ts` `CLIPPING_FIX`, all `help/guides/clipping.md` unless named):

| Light | Stop | Fix |
| --- | --- | --- |
| Clipping discovery | `ROBOTS_DISALLOW` | nothing: skipped while the marketplace asks robots not to read it |
| Clipping discovery | `LIST_UNREADABLE` | nothing: read again at the next refresh (Refresh to try now) |
| Clipping discovery | `TERMS_CHANGED` | its campaigns pause until its terms grant clip rights again; add one by hand with its rights line |
| Clipping discovery / cuts | `MODEL_UNAVAILABLE` | `connect-openrouter`: check the AI writer on Setup; the free daily limit resets overnight |
| Clipping discovery | `NOTHING_FOUND` | nothing: no campaign with written clip rights was open |
| Clipping discovery / cuts | `JOB_FAILED` | `setup-job-runner`: check the job runner on Setup, then Refresh or Clip it again |
| Clipping cuts | `LINK_REFUSED` / `DOWNLOAD_FAILED` | check the campaign's video link; Clip it again later |
| Clipping cuts | `TOO_LONG` / `NO_SPEECH` / `NOTHING_FOUND` | pick a shorter, talking or stronger video from the campaign |
| Clipping cuts | `ALL_HELD` | each clip says why; Clip it again or pick another video |
| Clipping cuts | `NOT_KEPT` | the campaign changed while it was cut; check its card, Clip it again |
| Clipping posts | `POST_HELD` | open the clip on Clipping (it names the check); approve again once fixed |

**A TEST campaign** (never a real brand, never a real channel): `selftest-clipping.yml` job `run`,
on a pull request that touches the clipping code or by hand:

```bash
gh workflow run selftest-clipping.yml --ref <branch>     # then: wait-runs seq23/creator-studios --sha <sha>
```

It starts the local Worker (`tests/e2e/serve.sh`: fresh D1 and R2, fake Buffer, model and email),
adds the TEST campaign (TEST in its name and rules, `is_test`, the public-domain NASA STS-135 video
on archive.org) through the real routes, taps Clip it, runs `jobs/clipping_test_run.py` (the real cut
with the self-test's stand-in moment picker, since a pull request has no model key; it refuses any
Worker not on the runner and any campaign not marked TEST), and the Worker applies the result and
runs the gates. `scripts/clipping-test-run.mjs` fails the run unless every clip has an outcome (held
with its reason, or posted to the planner only), every caption leads with `#ad`, and no post reached
a channel. Receipts: the run's `clipping-test-run-TEST` artifact (`receipts.json`). Locally:
`E2E_PORT=8931 bash tests/e2e/serve.sh` in one shell, `E2E_PORT=8931 node scripts/clipping-test-run.mjs`
in another (needs the job's Python tools; JOB_HEAVY=1 installs them).

## Backup cutter (Cloudflare Containers)

Video jobs (cut, long edit, full video) run on GitHub Actions, always first (her ruling 22 Dec 2026: "no we need to
keep them on gh and use cf as a back up"). With a studio's registry `cutBackup: true`, a job GitHub refuses, errors
on, has no token for, or never starts within 45 minutes goes ONCE to a Cloudflare container (worker/services/cutBackup.ts,
worker/containers/cutBox.ts, image `cut.Dockerfile`, standard-3). It runs the same job script with the same signed job
env and reports back the same way; the first runner to read the job's spec has it, any other is refused (409). If the
backup does not start it within 45 minutes either, the job fails as before. Off by default: turning it on adds the
container to that studio's config, and deploying it needs Docker (the GitHub deploy runner has it). Containers bill
on Workers Paid past 375 vCPU-minutes and 25 GiB-hours a month (docs/302/COSTS-AND-SIGNUPS.md).

## Deploy pipeline

`check.yml` on every PR and push (merge gate, under 5 min) → on a green `check` of a push to main,
`deploy.yml` runs `npm run deploy:all`. `e2e.yml` (Playwright + help pictures) runs on a push to
main that changes app code (`app/`, `worker/`, `shared/`, build inputs; no nightly, owner 8 Nov 2026)
and on dispatch: `gh workflow run e2e.yml --ref main`. A red e2e is fixed first.

## When something is red

- **A studio's smoke failed** (`studio:deploy` says which check): `/healthz` must say
  `{"fake":false,"studio":"<slug>","login":"code"}`, `/api/me` must be 401 without a login, `/`
  200, `/studio-theme.css` a theme, `/api/studio` the registry's name. `npx wrangler tail --env <slug>`.
- **bundle-scan failed**: a host identifier reached shipped code. Remove it at the source; never
  add an exception for a client-shipped file.
- **A client studio has a host key bound** (`studio:deploy` refuses): `npx wrangler secret delete <NAME> --env <slug>`.
- **Login code not arriving**: the Email light does not cover login codes (platform sender). Check
  step 2 above: no `provider_id` means Resend refused it; `npx wrangler tail --env <slug>` shows
  `email.send` with `ok:false`.

## Own AI key and migration 0066

Connect accepts an Anthropic, OpenAI or Gemini API key (stored encrypted like every pasted key, never logged, never sent back to the browser). `migrations/0066_connections_own_ai.sql` rebuilds `connections` to allow the three services; if another PR claims 0066 first, renumber this one before merge.
