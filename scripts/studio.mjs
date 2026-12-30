#!/usr/bin/env node
// The studio CLI: ONE codebase, deployed as separate studios. Each studio is one registry entry,
// studios/<slug>.json (its own Worker, D1 and R2, owner, theme). Everything else is derived here.
//
//   node scripts/studio.mjs gen                 write wrangler.jsonc from the registry (one env per studio)
//   node scripts/studio.mjs check               fail if wrangler.jsonc is not what `gen` writes (validator studios-generated)
//   npm run studio:create <slug>                create its D1 + R2, migrate, deploy, set secrets, print URL + first-login link
//   npm run studio:deploy <slug>|--all          build once, migrate, deploy, smoke (the ONLY deploy path; never a bare `wrangler deploy`)
//   npm run studio:secrets <slug>|--all [--refresh] [--only=NAME,…]  set the missing secrets; --refresh re-puts every sourced one
//                                               (platform sender, owner email, host keys; never rotates SECRETS_KEY)
//   npm run studio:invite <slug>                mint a new first-login link (14 days, single use)
//   node scripts/studio.mjs storage <slug>      create its D1 + R2 only (create does this first)
//   node scripts/studio.mjs list                the registry
//
// Secrets never pass through a command line or the screen, and nothing here ever touches the macOS
// Keychain (no `security` command, nothing that reads it: a Keychain prompt interrupts the owner). A value comes
// from an environment variable of the same name or a 0600 file <secrets dir>/<NAME> (default
// ~/.config/302-studios/secrets, override with CS_SECRETS_DIR); generated values are made with
// crypto randomness and kept in 0600 files <secrets dir>/<slug>/<NAME>. Every value is piped
// straight into `wrangler secret put` / `gh secret set` on stdin, never printed.
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { promises as dnsPromises } from "node:dns";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { refusedHostKeys } from "./lib/owner-identifiers.mjs";
import { privateDirOf, readPrivateEntries } from "./lib/private-registry.mjs";
import { accentVars } from "./lib/accent.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** The committed wrangler.jsonc always carries this placeholder (the repo is public); only the gitignored deploy config gets the real account. */
export const ACCOUNT_PLACEHOLDER = "SET_302_ACCOUNT_ID";
const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || ACCOUNT_PLACEHOLDER;
const HOST_REPO = "seq23/302-studios";
/**
 * The platform sender (README "Platform sender"): the host's Resend, login codes only. The address
 * is the 302 sender (login@my302studio.com, the same address a 302 studio sends from); the display name is neutral on purpose
 * (every studio, the host's and every client's, sends its login codes through it).
 */
const PLATFORM_RESEND = "file:PLATFORM_RESEND_API_KEY";
const PLATFORM_OPENROUTER = "file:PLATFORM_OPENROUTER_API_KEY";
export const PLATFORM_FROM = "Studio sign-in <login@my302studio.com>";
/** The account's workers.dev subdomain: every studio's old address, which now 301s to its own hostname. */
const WORKERS_DEV = "will-a18.workers.dev"; // 302's account (Cloudflare /workers/subdomain)
/** The file (in <secrets dir>/<slug>/) holding a studio's owner login email: never in the public registry. */
export const OWNER_EMAIL_FILE = "OWNER_EMAIL";
/**
 * The file holding the host developer's login email (README "Login"): shared by every studio at
 * <secrets dir>/DEVELOPER_EMAIL, with an optional per-studio <secrets dir>/<slug>/DEVELOPER_EMAIL
 * override. Never in the public registry; the Worker secret DEVELOPER_EMAIL.
 */
export const DEVELOPER_EMAIL_FILE = "DEVELOPER_EMAIL";
/**
 * Cron lanes, UTC (Cloudflare crons have no time zone): hourly buffer-sync, the daily lane at 13:30
 * UTC (07:30 CST / 08:30 CDT) and the Monday lane. The Monday lane's minute is per studio
 * (studios/<slug>.json weeklyCron; schedule rebalance approved 1 Nov 2026): the four live studios are
 * staggered 20 minutes apart at 05:00 / 05:20 / 05:40 / 06:00 Central Standard Time (an hour later,
 * clock time, while daylight time is on), so their recaps are not built in the same minute.
 * worker/crons/index.ts laneFor reads any Monday cron of this shape as the weekly lane.
 */
export const WEEKLY_CRON_DEFAULT = "0 12 * * 1";
export const WEEKLY_CRON_SHAPE = /^([0-5]?\d) ([01]?\d|2[0-3]) \* \* 1$/;
export function cronsFor(s) {
  // The sample studio runs one thing: the hourly reset of its seeded year (worker/crons/demoReset.ts).
  if (s?.demo === true) return ["0 * * * *"];
  const weekly = s?.weeklyCron ?? WEEKLY_CRON_DEFAULT;
  if (!WEEKLY_CRON_SHAPE.test(weekly)) throw new Error(`${s?.slug ?? "dev"}: weeklyCron "${weekly}" is not a Monday "<minute> <hour> * * 1" cron`);
  return ["0 * * * *", "30 13 * * *", weekly];
}
// The Worker runs first for every path but the hashed build files, so a page request on a studio's
// old workers.dev address can 301 to its hostname (worker/lib/canonical-host.ts); a path the Worker
// has no route for goes on to the assets (worker/index.ts notFound). /privacy and /terms are among
// "/*" (validator legal-pages matches the patterns, it does not read them as text).
const RUN_WORKER_FIRST = ["/*", "!/assets/*"];

// ------------------------------------------------------------------ registry

export function loadRegistry(root = ROOT) {
  const dir = path.join(root, "studios");
  const themes = JSON.parse(readFileSync(path.join(dir, "themes.json"), "utf8"));
  const studios = readdirSync(dir)
    .filter((f) => f.endsWith(".json") && f !== "themes.json")
    .sort()
    .map((f) => withUrls(JSON.parse(readFileSync(path.join(dir, f), "utf8"))));
  // The pretend registry (tests/fixtures/registry) keeps a Clipping studio so the retired engine's own tests still run.
  const real = !path.resolve(root).endsWith(FIXTURE_REGISTRY_REL);
  return { studios: withClipsStudio(real ? noCampaignClipping(studios) : studios), themes };
}

/**
 * The public registry plus the handed-over studios written to studios/.private/ (gitignored: lib/private-registry.mjs).
 * Deploys, secrets and invites read this; `gen` (the committed wrangler.jsonc and the site's list) never does, so a
 * client's name cannot reach a commit.
 */
export function loadAllRegistry(root = ROOT) {
  const reg = loadRegistry(root);
  const extra = readPrivateEntries(root)
    .filter((e) => !reg.studios.some((x) => x.slug === e.slug))
    .map((e) => withUrls(e));
  return { ...reg, studios: [...reg.studios, ...extra] };
}
/** The generated, gitignored config a deploy uses when handed-over studios exist; else none. */
export const DEPLOY_CONFIG = "wrangler.deploy.jsonc";
const deployConfigPath = (root = ROOT) => path.join(root, DEPLOY_CONFIG);

/**
 * 302 Studios has no campaign Clipping (plan ruling 21 Dec 2026: "No campaign Clipping. Clients keep clips cut
 * from their own videos"). A registry entry that turns the Clipping tab on, or links to a clips studio, is refused
 * here, so no 302 studio is ever generated or deployed with it; the engine code stays, switched off (retire, never
 * kill). Clips cut from the client's own dumps are not Clipping and are untouched. Pure.
 */
export function noCampaignClipping(studios) {
  for (const s of studios) {
    if (s.clipping?.on === true) throw new Error(`studios/${s.slug}.json: 302 Studios has no campaign Clipping; remove "clipping" (clients keep clips cut from their own videos)`);
    if (s.clipsStudio !== undefined) throw new Error(`studios/${s.slug}.json: 302 Studios has no clips studio; remove "clipsStudio"`);
  }
  return studios;
}

/**
 * 302 has no studio registered yet (no client's data in a public repo), and a check that reads an empty
 * registry reads nothing (Rule 0). So until the first real studio is registered, the checks read a
 * PRETEND registry kept in tests/fixtures/registry (invented studios on example addresses, no real
 * name, key or email). The day one real studios/<slug>.json exists, the real registry is read and the
 * fixture is not used by any validator. Tests always read the fixture directly (tests/helpers/registry.ts),
 * so what they pin never depends on which real studios exist.
 */
export const FIXTURE_REGISTRY_REL = path.join("tests", "fixtures", "registry");
function studioFiles(root) {
  const dir = path.join(root, "studios");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "themes.json") : [];
}
/** A real studio is any registry entry that is not the public sample studio (`demo: true`, studios/demo.json). */
export function hasRealStudios(root = ROOT) {
  return studioFiles(root).some((f) => JSON.parse(readFileSync(path.join(root, "studios", f), "utf8")).demo !== true);
}
/** The sample studio's wrangler.jsonc text (the demo entries only), for the demo checks while no real studio exists. Null without one. */
export function demoWranglerText(root = ROOT) {
  const demos = studioFiles(root).filter((f) => JSON.parse(readFileSync(path.join(root, "studios", f), "utf8")).demo === true);
  if (!demos.length) return null;
  const all = loadRegistry(root);
  return wranglerConfig({ themes: all.themes, studios: all.studios.filter((s) => s.demo === true) });
}
/** The root whose studios/ the checks read: the real one when any studio is registered, else the pretend one. */
export function registryRootOf(root = ROOT) {
  return hasRealStudios(root) ? root : path.join(root, FIXTURE_REGISTRY_REL);
}
/** The registry the checks read, with `fixture: true` when it is the pretend one. */
export function loadEffectiveRegistry(root = ROOT) {
  const at = registryRootOf(root);
  return { ...loadRegistry(at), fixture: at !== root };
}
/** The wrangler.jsonc text the checks read: the committed file for a real registry, else what `gen` would write for the pretend one. */
export function effectiveWranglerText(root = ROOT) {
  return hasRealStudios(root) ? readFileSync(path.join(root, "wrangler.jsonc"), "utf8") : wranglerConfig(loadRegistry(registryRootOf(root)));
}

/**
 * Clipping from the main studio (Creator Studio rebuild phase 5, 15 Dec 2026): a studio's registry
 * may name the clips studio it links to by slug (`"clipsStudio": "clips"`); its address is taken from
 * that studio's hostname, never written by hand, and the clips studio must exist with Clipping on.
 * The link only shows where the studio's upgrade clipsLink is on (worker/lib/auth.ts). Pure.
 */
export function withClipsStudio(studios) {
  return studios.map((s) => {
    if (s.clipsStudio === undefined) return s;
    const target = studios.find((t) => t.slug === s.clipsStudio);
    if (!target) throw new Error(`studios/${s.slug}.json: clipsStudio "${s.clipsStudio}" is not a studio in the registry`);
    if (target.slug === s.slug) throw new Error(`studios/${s.slug}.json: clipsStudio names the studio itself`);
    if (target.clipping?.on !== true) throw new Error(`studios/${s.slug}.json: clipsStudio "${target.slug}" does not have Clipping on`);
    return { ...s, clipsStudioUrl: target.url };
  });
}

/**
 * The studios a "--all" run (deploy, secrets, parity) acts on: those already made. A new registry entry
 * has no D1 id until `npm run studio:create <slug>` makes its D1, R2 and Worker and writes the id back,
 * so it may land on main first without turning every later deploy red (deploy.yml runs deploy:all,
 * and one throw would also stop the studios after it). Each one left out is a NAMED STOP line, never
 * silent; a registry with nothing made is an error (Rule 0). Pure.
 */
export function madeStudios(studios) {
  const notMade = studios.filter((s) => !s.d1?.id);
  const made = studios.filter((s) => s.d1?.id);
  // A registry of only the sample studio (demo: true) that is not created yet is a named stop, not a red main:
  // it is created by hand with 302's own login (npm run studio:create demo).
  if (studios.length && !made.length && !studios.every((s) => s.demo === true)) throw new Error("no studio in the registry has been created yet (Rule 0)");
  return { made, stops: notMade.map((s) => `NAMED STOP [STUDIO_NOT_CREATED] ${s.slug}: not created yet, so it is left out; run npm run studio:create ${s.slug}`) };
}
export function sayStops(stops, env = process.env) {
  for (const stop of stops) console.log(env.GITHUB_ACTIONS ? `::warning::${stop}` : stop);
}

/**
 * A registry entry names its `hostname` (its own custom domain, attached as a Workers Custom
 * Domain on deploy); the URLs are derived from it, so renaming a studio is one field. `url` is the
 * studio's one public address (PUBLIC_BASE_URL: links, cookies, OAuth redirects); `workersDevUrl`
 * is its old workers.dev address, kept answering with a 301 to `url`.
 */
export function withUrls(s) {
  if ("url" in s) throw new Error(`studios/${s.slug}.json: "url" is derived from "hostname"; remove it`);
  if ("clipsStudioUrl" in s) throw new Error(`studios/${s.slug}.json: "clipsStudioUrl" is derived from "clipsStudio"; remove it`);
  const previousUrls = (s.previousHostnames ?? []).map((h) => `https://${h}`);
  return { ...s, url: `https://${s.hostname}`, workersDevUrl: `https://${s.worker}.${WORKERS_DEV}`, previousUrls };
}

/** The theme a studio's Worker serves: the named theme, with the studio's wordmark name filled in. */
export function themeFor(studio, themes) {
  const t = themes[studio.theme];
  if (!t) throw new Error(`studio ${studio.slug}: theme "${studio.theme}" is not in studios/themes.json`);
  const { _about, ...rest } = t;
  // A client's own colour (studio.brandAccent, set at hand-over) is laid over the theme's two var blocks; no colour leaves the theme untouched.
  if (studio.brandAccent) {
    const a = accentVars(studio.brandAccent);
    rest.light = { ...(rest.light ?? {}), ...a.light };
    rest.dark = { ...(rest.dark ?? {}), ...a.dark };
  }
  return { ...rest, wordmark: { name: studio.appName, ...(t.wordmark ?? {}), ...(studio.wordmark ?? {}) } };
}

/** Local dev / e2e only: photo posts on and a sample rule set (no one-time note: it would sit on every e2e screen; tests/unit/whats-new.test.ts covers it). */
export const DEV_PHOTO_POSTS = { on: true, platforms: ["facebook", "instagram", "tiktok", "pinterest"], headsUpHours: 24, postHour: 11 };
export const DEV_CONTENT_RULES = { banWords: ["insured"], blockAddresses: true, blockFaces: true, prices: [{ name: "Sample Package", usd: 500 }] };

/** Local dev / e2e only: a sample call to action on an example address (never a real business's). */
export const DEV_CLIPPING = { on: true, running: true, postsPerAccountPerDay: 3, scoreFloor: 60 };
export const DEV_STUDIO_RULES = { cta_phrases: ["Request a quote", "Book your date"], cta_link: "https://example.com/request", ai_note: "ai_images", clip_target: { min: 6, max: 12 }, bar: 70, place_words: ["Springfield"], prices: false };

/** The sample studio (registry `demo: true`, worker/lib/demo.ts): a Worker with no secret, no AI, no GitHub, one cron, and nothing but its demo.* address. Pure. */
function demoEnvBlock(s, themes) {
  if (s.hostKeys?.length || s.hostSecrets || s.r2.s3 || s.githubRepo || s.previousHostnames?.length) throw new Error(`studios/${s.slug}.json: a sample studio (demo: true) has no host keys, host secrets, own-account storage, GitHub repo or old hostnames`);
  if (!/^demo\./.test(s.hostname)) throw new Error(`studios/${s.slug}.json: a sample studio lives only on a demo.* hostname (is ${s.hostname})`);
  return {
    name: s.worker,
    workers_dev: false,
    routes: [{ pattern: s.hostname, custom_domain: true }],
    assets: { directory: "./dist/client", binding: "ASSETS", not_found_handling: "single-page-application", run_worker_first: RUN_WORKER_FIRST },
    d1_databases: [{ binding: "DB", database_name: s.d1.name, database_id: s.d1.id ?? "00000000-0000-0000-0000-000000000000", migrations_dir: "migrations" }],
    r2_buckets: [{ binding: "FILES", bucket_name: s.r2.bucket }],
    triggers: { crons: cronsFor(s) },
    vars: {
      APP_NAME: s.appName,
      OWNER_NAME: s.ownerName ?? "",
      STUDIO_SLUG: s.slug,
      STUDIO_KIND: "client",
      HOST_KEYS: "",
      OPENROUTER_ORDER: "pasted-first",
      STUDIO_THEME: JSON.stringify(themeFor(s, themes)),
      FAKE_SERVICES: "1",
      PUBLIC_BASE_URL: s.url,
      ...(s.hostname.endsWith(".my302studio.com") ? { OAUTH_RETURN_BASE: "https://my302studio.com" } : {}),
      GITHUB_REPO: "",
      AUDIENCE_TIMEZONE: s.audienceTimezone ?? "America/New_York",
      PHOTO_POSTS: s.photoPosts ? JSON.stringify(s.photoPosts) : "",
      CONTENT_RULES: "",
      CLIPPING: "",
      STUDIO_SOUND: "",
      STUDIO_RULES: s.studioRules ? JSON.stringify(Object.fromEntries(Object.entries(s.studioRules).filter(([k]) => !k.startsWith("_")))) : "",
      AUTO_REDO_FROM: "",
      STUDIO_AI_BUDGET: "0",
      HOST_STORAGE_GB: "0",
      SPONSOR_KIND: "experience",
      UPGRADES: s.upgrades ? JSON.stringify(Object.fromEntries(Object.entries(s.upgrades).filter(([k]) => !k.startsWith("_")))) : "",
      CLIPS_STUDIO_URL: "",
      ENV_NAME: "production",
      DEMO_MODE: "1",
      AUTH_MODE: "open",
    },
  };
}

/**
 * The backup cutter (her ruling 22 Dec 2026: cutting stays on GitHub, Cloudflare Containers is the backup only).
 * On only where the registry says `cutBackup: true`: one container class built from cut.Dockerfile (deploying it
 * needs Docker, which the GitHub deploy runner has), its Durable Object binding, and CUT_BACKUP "containers".
 * standard-3 (2 vCPU, 8 GiB, 16 GB disk) holds the same tools as the GitHub runner. Pure.
 */
export function cutBackupBlock(s) {
  if (s.cutBackup !== true) return {};
  return {
    containers: [{ class_name: "CutBox", image: "./cut.Dockerfile", max_instances: 3, instance_type: "standard-3" }],
    durable_objects: { bindings: [{ name: "CUT_BOX", class_name: "CutBox" }] },
    migrations: [{ tag: "cut-box-v1", new_sqlite_classes: ["CutBox"] }],
  };
}

/** A studio on my302studio.com: 302 supplies its email (Cloudflare Email Service, the binding EMAIL, from
 * login@my302studio.com, the same sender the site uses), so it needs no Resend account (PLAN gap 5). */
export const MAIL_302 = "login@my302studio.com";
export const on302 = (s) => typeof s.hostname === "string" && s.hostname.endsWith(".my302studio.com");

/** The wrangler env block for one studio. Pure. */
export function envBlock(s, themes) {
  if (s.demo === true) return demoEnvBlock(s, themes);
  return {
    name: s.worker,
    // workers.dev stays on so old links and in-flight jobs still reach the studio (GET/HEAD 301 to
    // the hostname: worker/lib/canonical-host.ts); the hostname is the studio's own address.
    workers_dev: true,
    // A renamed studio keeps its old hostnames attached, so an old link 301s to the new one.
    routes: [s.hostname, ...(s.previousHostnames ?? [])].map((pattern) => ({ pattern, custom_domain: true })),
    assets: { directory: "./dist/client", binding: "ASSETS", not_found_handling: "single-page-application", run_worker_first: RUN_WORKER_FIRST },
    d1_databases: [{ binding: "DB", database_name: s.d1.name, database_id: s.d1.id ?? "00000000-0000-0000-0000-000000000000", migrations_dir: "migrations" }],
    // r2.s3: the bucket is on another Cloudflare account (owner, 20 Nov 2026), reached over S3 by
    // worker/services/s3files.ts; an explicit [] so wrangler does not inherit the dev bucket.
    r2_buckets: s.r2.s3 ? [] : [{ binding: "FILES", bucket_name: s.r2.bucket }],
    // Cloudflare Workers AI, spent only within this studio's aiBudget (worker/lib/freeAi.ts).
    ai: { binding: "AI" },
    ...cutBackupBlock(s),
    ...(on302(s) ? { send_email: [{ name: "EMAIL", allowed_sender_addresses: [MAIL_302] }] } : {}),
    triggers: { crons: cronsFor(s) },
    vars: {
      APP_NAME: s.appName,
      ...(on302(s) ? { STUDIO_EMAIL_ADDRESS: MAIL_302 } : {}),
      OWNER_NAME: s.ownerName ?? "",
      // OWNER_EMAIL is NOT a var: it is a deploy-time Worker secret from <secrets dir>/<slug>/OWNER_EMAIL
      // (public repo; README "Owner email"), set by `studio:secrets`.
      STUDIO_SLUG: s.slug,
      // host-accounts | client: the Worker reads the host fallback keys only on host-accounts (worker/lib/hostKeys.ts),
      // and only the ones named in HOST_KEYS (the registry's hostKeys; pinned per studio by validator host-keys-host-only).
      STUDIO_KIND: s.kind,
      HOST_KEYS: s.kind === "host-accounts" ? (s.hostKeys ?? []).join(",") : "",
      // "host-first": the host's OpenRouter key first, her pasted key the backup (registry openrouterOrder,
      // pinned per studio by validator host-keys-host-only). Always present; anything else = her pasted key wins.
      OPENROUTER_ORDER: s.kind === "host-accounts" && s.openrouterOrder === "host-first" ? "host-first" : "pasted-first",
      STUDIO_THEME: JSON.stringify(themeFor(s, themes)),
      FAKE_SERVICES: "0",
      // "containers": a video job GitHub cannot take goes to the backup cutter (cutBackupBlock); "" = GitHub only.
      CUT_BACKUP: s.cutBackup === true ? "containers" : "",
      PUBLIC_BASE_URL: s.url,
      // A studio on my302studio.com sends Google sign-ins back through the site's one return address
      // (worker/lib/googleReturn.ts, site/src/oauthRelay.ts), so the Google app lists one address for all.
      ...(s.hostname.endsWith(".my302studio.com") ? { OAUTH_RETURN_BASE: "https://my302studio.com" } : {}),
      ...(s.previousHostnames?.length ? { PREVIOUS_HOSTNAMES: s.previousHostnames.join(",") } : {}),
      GITHUB_REPO: s.githubRepo ?? "",
      AUDIENCE_TIMEZONE: s.audienceTimezone ?? "America/New_York",
      // Per-studio features and rules (shared/photoPosts.ts, shared/contentRules.ts): "" = off / none.
      // Always present: a var on the top level but missing from an env makes wrangler print a warning
      // into the JSON the deploy's live secret check parses (22 Oct 2026: deploy:all stopped at sample2).
      PHOTO_POSTS: s.photoPosts ? JSON.stringify(s.photoPosts) : "",
      CONTENT_RULES: s.contentRules ? JSON.stringify(s.contentRules) : "",
      // Clipping tab, its master switch default and hands-off mode (shared/clipping.ts parseClipping); "" = off.
      CLIPPING: s.clipping ? JSON.stringify(Object.fromEntries(Object.entries(s.clipping).filter(([k]) => !k.startsWith("_")))) : "",
      // Camera sound and voice defaults (shared/sound.ts soundSettings); "" = the plain defaults.
      STUDIO_SOUND: s.sound ? JSON.stringify({ cameraSound: s.sound.cameraSound, voice: s.sound.voice, ...(s.sound.underVoice ? { underVoice: s.sound.underVoice } : {}) }) : "",
      // Clip rules: call to action, Made with AI, clips per dump, review bar (shared/studioRules.ts); "" = the plain defaults.
      STUDIO_RULES: s.studioRules ? JSON.stringify(Object.fromEntries(Object.entries(s.studioRules).filter(([k]) => !k.startsWith("_")))) : "",
      // The studio redoes held clips on its own only for clips made from this moment on (worker/lib/autoRedo.ts); "" = all.
      AUTO_REDO_FROM: s.autoRedoFrom ?? "",
      // This studio's share of the account's free 10,000 Workers AI neurons a day ("0" = never call).
      STUDIO_AI_BUDGET: String(s.aiBudget ?? 0),
      // This studio's share of the host's storage in GB ("0" = none: her own storage only; worker/domain/tidy.ts hostCapBytes).
      HOST_STORAGE_GB: String(s.hostStorageGb ?? 0),
      // Get it sponsored: "event" for a business studio, "experience" for a creator (shared/sponsored.ts).
      SPONSOR_KIND: s.sponsorKind === "event" ? "event" : "experience",
      ...(s.whatsNew ? { WHATS_NEW: JSON.stringify(s.whatsNew) } : {}),
      // The rebuild's new behaviors, each behind its own switch (shared/upgrades.ts parseUpgrades); "" = all off.
      UPGRADES: s.upgrades ? JSON.stringify(Object.fromEntries(Object.entries(s.upgrades).filter(([k]) => !k.startsWith("_")))) : "",
      // The clips studio this studio links to (registry clipsStudio, resolved by withClipsStudio); "" = none.
      CLIPS_STUDIO_URL: s.clipsStudioUrl ?? "",
      ...(s.r2.s3 ? { FILES_S3_BUCKET: s.r2.bucket } : {}),
      ENV_NAME: "production",
      AUTH_MODE: "code",
    },
  };
}

/** The whole wrangler.jsonc: a local-dev top level (fakes on, local D1) plus one env per studio. Pure. */
export function wranglerConfig({ studios, themes }, { account = ACCOUNT_PLACEHOLDER } = {}) {
  const slate = themeFor({ slug: "dev", appName: "Your Studio", theme: "slate" }, themes);
  const cfg = {
    $schema: "node_modules/wrangler/config-schema.json",
    name: "creator-studios-dev",
    main: "worker/index.ts",
    compatibility_date: "2026-09-01",
    compatibility_flags: ["nodejs_compat"],
    account_id: account,
    workers_dev: false,
    observability: { enabled: true },
    assets: { directory: "./dist/client", binding: "ASSETS", not_found_handling: "single-page-application", run_worker_first: RUN_WORKER_FIRST },
    d1_databases: [{ binding: "DB", database_name: "creator-studios-dev-db", database_id: "00000000-0000-0000-0000-000000000000", migrations_dir: "migrations" }],
    r2_buckets: [{ binding: "FILES", bucket_name: "creator-studios-dev-files" }],
    triggers: { crons: cronsFor(null) },
    vars: {
      APP_NAME: "Your Studio",
      OWNER_NAME: "Sample Creator",
      STUDIO_SLUG: "dev",
      STUDIO_KIND: "client",
      HOST_KEYS: "",
      OPENROUTER_ORDER: "pasted-first",
      STUDIO_THEME: JSON.stringify(slate),
      FAKE_SERVICES: "1",
      PUBLIC_BASE_URL: "http://localhost:8787",
      GITHUB_REPO: "example/studio-jobs",
      AUDIENCE_TIMEZONE: "America/New_York",
      // Local dev and e2e exercise photo posts with a sample rule set (no real business's words).
      PHOTO_POSTS: JSON.stringify(DEV_PHOTO_POSTS),
      CONTENT_RULES: JSON.stringify(DEV_CONTENT_RULES),
      CLIPPING: JSON.stringify(DEV_CLIPPING),
      STUDIO_SOUND: "",
      STUDIO_RULES: JSON.stringify(DEV_STUDIO_RULES),
      AUTO_REDO_FROM: "",
      STUDIO_AI_BUDGET: "0",
      SPONSOR_KIND: "experience",
      UPGRADES: "",
      CLIPS_STUDIO_URL: "",
      ENV_NAME: "dev",
      AUTH_MODE: "code",
    },
    env: Object.fromEntries(studios.map((s) => [s.slug, envBlock(s, themes)])),
  };
  const head = [
    "// GENERATED by `node scripts/studio.mjs gen` from studios/*.json. Do not edit by hand:",
    "// change the registry and run gen (validator studios-generated fails when this drifts).",
    "// Top level = local dev and e2e only (FAKE_SERVICES 1, local D1, never deployed: workers_dev false).",
    "// env.<slug> = one studio: its own Worker, D1 and R2. Deploy only with `npm run studio:deploy`.",
    "// Secrets are never here: `npm run studio:secrets <slug>` sets them (README \"Secrets\").",
  ].join("\n");
  return `${head}\n${JSON.stringify(cfg, null, 2)}\n`;
}

// ------------------------------------------------------------------ shell helpers

function run(cmd, args, { input, quiet, allowFail } = {}) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = spawnSync(cmd, args, { cwd: ROOT, input, encoding: "utf8", env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID }, stdio: [input === undefined ? "inherit" : "pipe", "pipe", "pipe"] });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    // Cloudflare sometimes refuses the first request after wrangler refreshes its login (7403): retry that only.
    if (r.status !== 0 && /code: 7403/.test(out) && attempt < 3) {
      spawnSync("sleep", [String(attempt * 5)]);
      continue;
    }
    // A failed step always shows its last lines (quiet only hides success), so a named stop carries its cause.
    if (!quiet || r.status !== 0) process.stdout.write(out.split("\n").filter((l) => !/^\s*$/.test(l)).slice(-12).join("\n") + "\n");
    if (r.status !== 0 && !allowFail) throw new Error(`${cmd} ${args.slice(0, 3).join(" ")} failed (exit ${r.status})`);
    return { ok: r.status === 0, out };
  }
}
// With handed-over studios the generated config (private names, gitignored) is the one wrangler reads.
/** Every wrangler call reads the deploy config, written first when a real account is set, so no call (invite, d1, secrets) ever goes to the placeholder account (22 Dec 2026: the invite did, Cloudflare 7003). */
const wrangler = (args, opts) => {
  if (ACCOUNT_ID !== ACCOUNT_PLACEHOLDER && !existsSync(deployConfigPath())) writeDeployConfig(loadAllRegistry());
  return run("npx", ["wrangler", ...args, ...(existsSync(deployConfigPath()) ? ["--config", DEPLOY_CONFIG] : [])], opts);
};

/** Where secret files live: CS_SECRETS_DIR, else ~/.config/302-studios/secrets. */
export function secretsDir(env = process.env) {
  return env.CS_SECRETS_DIR || path.join(homedir(), ".config", "302-studios", "secrets");
}

/** The secret-source forms a registry entry may name. Anything else is refused. */
export const SOURCE_FORMS = [/^file\??:[A-Z][A-Z0-9_]*$/, /^studio-file\??:[A-Z][A-Z0-9_]*$/, /^studio-or-file:[A-Z][A-Z0-9_]*$/, /^gh-auth-token$/, /^literal:.+$/, /^generate:(base64|hex)-32$/];
export const isKnownSource = (src) => typeof src === "string" && SOURCE_FORMS.some((re) => re.test(src));

/**
 * The value for `file:<NAME>` / `file?:<NAME>`: the environment variable NAME, else the file
 * <dir>/<NAME>, which must be 0600 (owner-only). Returns { value } or { stop } (a NAMED stop that
 * says exactly which file to create). The value is returned in memory only, never printed.
 */
export function fileSecret(name, { env = process.env, dir = secretsDir(env) } = {}) {
  const fromEnv = (env[name] ?? "").trim();
  if (fromEnv) return { value: fromEnv };
  const file = path.join(dir, name);
  const make = `create ${file} holding only the value (umask 077; printf '%s' "$VALUE" > ${file}; chmod 600 ${file}), or export ${name}`;
  if (!existsSync(file)) return { stop: `${name}: no secret file. ${make}` };
  const mode = statSync(file).mode & 0o777;
  if (mode & 0o077) return { stop: `${name}: ${file} is readable by others (mode ${mode.toString(8)}). Run: chmod 600 ${file}` };
  const value = readFileSync(file, "utf8").trim();
  if (!value) return { stop: `${name}: ${file} is empty. ${make}` };
  return { value };
}

/**
 * A generated secret for one studio: reused from <dir>/<slug>/<NAME> when that file exists (so a
 * re-run after a failed put sets the same value), else made with crypto randomness and written
 * there 0600 before it is used. Never printed.
 */
export function generatedSecret(slug, name, kind, { env = process.env, dir = secretsDir(env) } = {}) {
  const sub = path.join(dir, slug);
  const file = path.join(sub, name);
  if (existsSync(file)) {
    const kept = readFileSync(file, "utf8").trim();
    if (kept) {
      chmodSync(file, 0o600);
      return kept;
    }
  }
  const value = kind === "hex-32" ? randomBytes(32).toString("hex") : randomBytes(32).toString("base64");
  mkdirSync(sub, { recursive: true, mode: 0o700 });
  writeFileSync(file, value, { mode: 0o600 });
  chmodSync(file, 0o600);
  return value;
}

/** Resolve one source to { value } or { stop }. Never reads the Keychain. */
export function resolveSource(src, opts = {}) {
  if (!isKnownSource(src)) throw new Error(`unknown secret source ${src}`);
  if (src === "gh-auth-token") {
    const r = spawnSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const v = (r.stdout ?? "").trim();
    return v ? { value: v } : { stop: "GITHUB_DISPATCH_TOKEN: `gh auth token` gave nothing. Run: gh auth login" };
  }
  // studio-file: the studio's own 0600 file <dir>/<slug>/<NAME> (or env <NAME>_<SLUG>), e.g. its owner email.
  if (src.startsWith("studio-file")) {
    const name = src.replace(/^studio-file\??:/, "");
    const slug = opts.slug;
    if (!slug) throw new Error(`${src} needs the studio slug`);
    const env = opts.env ?? process.env;
    const dir = opts.dir ?? secretsDir(env);
    const r = fileSecret(name, { env: { [name]: env[`${name}_${slug.toUpperCase()}`] ?? "" }, dir: path.join(dir, slug) });
    return r.stop ? { stop: r.stop.replace(`export ${name}`, `export ${name}_${slug.toUpperCase()}`) } : r;
  }
  // studio-or-file: the studio's own file (or env <NAME>_<SLUG>) when present, else the shared
  // <dir>/<NAME> (or env <NAME>), e.g. the developer email every studio carries.
  if (src.startsWith("studio-or-file:")) {
    const name = src.slice("studio-or-file:".length);
    const own = resolveSource(`studio-file:${name}`, opts);
    if (own.value || !/: no secret file\./.test(own.stop)) return own;
    return fileSecret(name, opts);
  }
  if (src.startsWith("file?:")) return fileSecret(src.slice(6), opts);
  if (src.startsWith("file:")) return fileSecret(src.slice(5), opts);
  if (src.startsWith("literal:")) return { value: src.slice(8) };
  throw new Error(`secret source ${src} is resolved by the caller`);
}

const studioBySlug = (slug) => {
  const reg = loadAllRegistry();
  const s = reg.studios.find((x) => x.slug === slug);
  if (!s) throw new Error(`no studio "${slug}" in studios/ (have: ${reg.studios.map((x) => x.slug).join(", ")})`);
  return { s, reg };
};
const regPath = (slug) => (existsSync(path.join(ROOT, "studios", `${slug}.json`)) ? path.join(ROOT, "studios", `${slug}.json`) : path.join(privateDirOf(ROOT), `${slug}.json`));

// ------------------------------------------------------------------ commands

/**
 * The studio list my302studio.com/team/studios shows (site/src/team/studios.json): public registry facts only
 * (slug, name, address, sample or not), generated with wrangler.jsonc so the two never disagree. Pure.
 */
export function siteStudiosJson(reg) {
  return `${JSON.stringify(reg.studios.map((s) => ({ slug: s.slug, name: s.appName, url: s.url, demo: s.demo === true })), null, 2)}\n`;
}

/**
 * wrangler.deploy.jsonc: the config a deploy reads, with the real Cloudflare account and any handed-over studios in it.
 * Gitignored and 0600. The committed wrangler.jsonc keeps the placeholder account (a deploy once wrote the real one
 * into it, 22 Dec 2026). Removed when there is neither a real account nor a handed-over studio, so a stale one never deploys.
 */
export function writeDeployConfig(reg, root = ROOT, account = ACCOUNT_ID) {
  const publicSlugs = new Set(loadRegistry(root).studios.map((x) => x.slug));
  const handedOver = reg.studios.some((x) => !publicSlugs.has(x.slug));
  if (handedOver || account !== ACCOUNT_PLACEHOLDER) writeFileSync(deployConfigPath(root), wranglerConfig(reg, { account }), { mode: 0o600 });
  else if (existsSync(deployConfigPath(root))) unlinkSync(deployConfigPath(root));
}

function gen() {
  writeFileSync(path.join(ROOT, "site", "src", "team", "studios.json"), siteStudiosJson(loadRegistry()));
  writeFileSync(path.join(ROOT, "wrangler.jsonc"), wranglerConfig(loadRegistry()));
  console.log(`wrangler.jsonc: ${loadRegistry().studios.length} studios`);
}

function provisionStorage(s) {
  const list = JSON.parse(wrangler(["d1", "list", "--json"], { quiet: true }).out.replace(/^[^[]*/, ""));
  let db = list.find((d) => d.name === s.d1.name);
  if (!db) {
    wrangler(["d1", "create", s.d1.name]);
    db = JSON.parse(wrangler(["d1", "list", "--json"], { quiet: true }).out.replace(/^[^[]*/, "")).find((d) => d.name === s.d1.name);
  }
  if (!db?.uuid) throw new Error(`D1 ${s.d1.name} was not created`);
  // A bucket on another account (r2.s3) is made there by its owner; only a bound bucket is made here.
  if (!s.r2.s3) {
    const buckets = wrangler(["r2", "bucket", "list"], { quiet: true }).out;
    if (!new RegExp(`name:\\s+${s.r2.bucket}\\b`).test(buckets)) wrangler(["r2", "bucket", "create", s.r2.bucket]);
  }
  if (s.d1.id !== db.uuid) {
    const raw = JSON.parse(readFileSync(regPath(s.slug), "utf8"));
    raw.d1.id = db.uuid;
    writeFileSync(regPath(s.slug), JSON.stringify(raw, null, 2) + "\n");
  }
  console.log(`storage: D1 ${s.d1.name} (${db.uuid}), R2 ${s.r2.bucket}`);
}

/**
 * The secret NAMES a studio's Worker holds. A Worker that does not exist yet has none; output that
 * cannot be read is an error, never "none" (an empty answer makes `secrets` think SECRETS_KEY is
 * unset and put a new one, which would orphan every key pasted on Setup).
 */
export function parseSecretList(out) {
  // wrangler may print warnings first, and their ANSI colour codes contain "[": start at the JSON line.
  const at = out.search(/^\[/m);
  if (at < 0) throw new Error("wrangler secret list printed no JSON list; refusing to guess which secrets are set");
  // ...and may print warnings AFTER it too (22 Oct 2026: "[WARNING] vars not inherited" after the
  // list stopped deploy:all), so the list ends at its own closing line, not at the last "]".
  // An empty or one-line list ("[]" then a warning, 9 Dec 2026) closes on its own line.
  const first = out.slice(at).split("\n")[0].trim();
  if (/^\[.*\]$/.test(first)) {
    const one = JSON.parse(first);
    if (!Array.isArray(one)) throw new Error("wrangler secret list did not print a list");
    return new Set(one.map((x) => x.name));
  }
  const close = out.slice(at).search(/^\]/m);
  const list = JSON.parse(close < 0 ? out.slice(at, out.lastIndexOf("]") + 1) : out.slice(at, at + close + 1));
  if (!Array.isArray(list)) throw new Error("wrangler secret list did not print a list");
  return new Set(list.map((x) => x.name));
}

function secretNames(slug) {
  const r = wrangler(["secret", "list", "--env", slug], { quiet: true, allowFail: true });
  if (!r.ok) {
    if (/not found|does not exist|10007/i.test(r.out)) return new Set();
    throw new Error(`wrangler secret list --env ${slug} failed; refusing to guess which secrets are set`);
  }
  return parseSecretList(r.out);
}

/**
 * Worker secrets only a host-accounts studio may carry: the host's personal OpenRouter, Resend,
 * Firecrawl and Hunter (owner decisions 7 Oct 2026). Same list as worker/lib/hostKeys.ts HOST_FALLBACK_SECRETS
 * (validator host-keys-host-only checks they agree).
 */
export const HOST_FALLBACK_SECRETS = ["OPENROUTER_API_KEY", "RESEND_API_KEY", "STUDIO_EMAIL_FROM", "FIRECRAWL_API_KEY", "HUNTER_API_KEY"];

/** The secrets a studio carries, by name → where the value comes from. Pure (no values). Refuses a client studio a host fallback key. */
/** Guard (a), live: the host keys a client studio's Worker holds that it may not (scripts/lib/owner-identifiers.mjs KEYS_ON_302_CLIENT names what a *.my302studio.com client may carry). */
export function hostKeysBound(s, names) {
  return refusedHostKeys(s, names);
}

export function secretPlan(s) {
  if (s.demo === true) return {}; // the sample studio binds no secret at all (worker/lib/demo.ts demoEnv)
  const plan = {
    SESSION_SECRET: "generate:base64-32",
    SECRETS_KEY: "generate:base64-32",
    JOB_SHARED_SECRET: "generate:hex-32",
    // The platform sender: the ONE shared piece (login codes only).
    // (a 302 studio sends through the EMAIL binding instead: envBlock, worker/services/email.ts)
    ...(on302(s) ? {} : { PLATFORM_RESEND_API_KEY: PLATFORM_RESEND }),
    // 302's own OpenRouter key for a client studio's AI (worker/lib/hostKeys.ts platformKeyFor), the same shared-file way.
    PLATFORM_OPENROUTER_API_KEY: PLATFORM_OPENROUTER,
    // A 302 client whose cut jobs run on 302's own runner (jobSecretOnHostRepo) dispatches to HOST_REPO. A secret,
    // not a var, so the host's GitHub account never sits in the client's env block (validator sample-clean);
    // worker/lib/hostKeys.ts hostBase lays it under GITHUB_REPO. Without it every dump got 2-second stand-in clips (22 Dec 2026).
    ...(on302(s) && s.jobSecretOnHostRepo ? { PLATFORM_JOB_REPO: `literal:${HOST_REPO}` } : {}),
    PLATFORM_EMAIL_FROM: `literal:${on302(s) ? `${String(s.appName).replace(/[<>"]/g, "")} <${MAIL_302}>` : PLATFORM_FROM}`,
    // Shared with my302studio.com's team area (site/src/team/studios.ts): signs the team's usage, pause, export and delete calls.
    TEAM_ADMIN_KEY: "file:TEAM_ADMIN_KEY",
    // The owner's login email, from the studio's own 0600 file, never the public registry. A
    // host-run studio needs it; a client studio's owner claims hers through the invite link.
    OWNER_EMAIL: `${s.kind === "host-accounts" ? "studio-file" : "studio-file?"}:${OWNER_EMAIL_FILE}`,
    // The host developer's login (every studio, full access, never the owner): the shared 0600
    // file, or the studio's own override. Required, so no studio is made without it.
    DEVELOPER_EMAIL: `studio-or-file:${DEVELOPER_EMAIL_FILE}`,
  };
  for (const [k, v] of Object.entries(s.hostSecrets ?? {})) {
    if (k.startsWith("_")) continue;
    if (HOST_FALLBACK_SECRETS.includes(k) && s.kind !== "host-accounts") throw new Error(`studios/${s.slug}.json: ${k} is the host's own key, for host-accounts studios only (a ${s.kind} studio pastes its own on Setup)`);
    if (HOST_FALLBACK_SECRETS.includes(k) && !(s.hostKeys ?? []).includes(k)) throw new Error(`studios/${s.slug}.json: ${k} is the host's own key and is not in this studio's hostKeys`);
    plan[k] = v;
  }
  return plan;
}

/**
 * Prove a freshly made studio from the inside, without anyone's login: a throwaway HELPER session
 * (D1 rows made here, signed with the session secret this run just generated, deleted afterwards)
 * reads /api/me and /api/setup and loads the Setup screen in a headless browser. It must show every
 * service the studio has no key for as practice mode. Nothing is kept; the owner's login is untouched.
 */
async function verifyInside(s, sessionSecret) {
  const { createHmac } = await import("node:crypto");
  const sid = `ses_verify_${randomBytes(12).toString("hex")}`;
  const uid = `usr_verify_${randomBytes(6).toString("hex")}`;
  const sql = (q) => wrangler(["d1", "execute", s.d1.name, "--remote", "--env", s.slug, "--command", q], { quiet: true });
  const expires = new Date(Date.now() + 15 * 60_000).toISOString();
  sql(`INSERT INTO users (id, email, role) VALUES ('${uid}', '${uid}@verify.invalid', 'helper'); INSERT INTO sessions (id, user_id, expires_at, last_seen_at) VALUES ('${sid}', '${uid}', '${expires}', '${new Date().toISOString()}')`);
  const cookie = `ss_session=${sid}.${createHmac("sha256", sessionSecret).update(sid).digest("hex")}`;
  const out = {};
  try {
    const me = await (await fetch(`${s.url}/api/me`, { headers: { cookie } })).json();
    const setup = await (await fetch(`${s.url}/api/setup`, { headers: { cookie } })).json();
    out.practice = me.practice ?? [];
    out.states = Object.fromEntries((setup.steps ?? []).map((x) => [x.id, x.state]));
    if (process.env.VERIFY_SHOTS_DIR) {
      const { chromium } = await import("@playwright/test");
      const browser = await chromium.launch();
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      await page.context().addCookies([{ name: "ss_session", value: cookie.split("=")[1], url: s.url }]);
      await page.goto(`${s.url}/setup`);
      await page.locator(".setup-step .pill[data-state]").first().waitFor({ timeout: 20000 });
      out.page = { cards: await page.locator(".setup-steps > li").count(), practicePills: await page.locator('.pill[data-state="practice"]').count(), banner: await page.locator(".practice-banner").count(), title: await page.title() };
      await page.screenshot({ path: path.join(process.env.VERIFY_SHOTS_DIR, `${s.slug}-setup.png`), fullPage: false });
      await page.goto(`${s.url}/`);
      await page.screenshot({ path: path.join(process.env.VERIFY_SHOTS_DIR, `${s.slug}-home.png`), fullPage: false });
      await browser.close();
    }
  } finally {
    sql(`DELETE FROM sessions WHERE id = '${sid}'; DELETE FROM users WHERE id = '${uid}'`);
  }
  console.log(`verify ${s.slug}: ${JSON.stringify(out)}`);
  return out;
}

/**
 * Set the secrets a studio is missing. With `refresh`, every secret that comes from a source (a
 * file, a literal, `gh auth token`) is put again from that source, so changing the platform sender
 * or an owner email is one command; generated ones (SESSION_SECRET, SECRETS_KEY, JOB_SHARED_SECRET)
 * are never rotated. A client studio's optional OWNER_EMAIL whose file is gone is deleted on
 * refresh (the owner then comes from the invite claim only).
 */
/**
 * A re-run on a machine that does not hold the studio's generated secrets (an Actions runner) finds the Worker's
 * JOB_SHARED_SECRET already set and would never put the GitHub copy. Worker has it, GitHub does not: make a new one
 * and put both (a studio still being set up has no job to break). Pure.
 */
export const needsJobSecretRepair = ({ haveWorker, haveGh }) => haveWorker === true && haveGh === false;

/** The repo secret names on the host repo, or a thrown error: a list that cannot be read is never "none". */
export function hostRepoSecretNames(runner = run) {
  const r = runner("gh", ["secret", "list", "-R", HOST_REPO, "--json", "name"], { quiet: true, allowFail: true });
  if (!r.ok) throw new Error(`NAMED STOP: could not read the GitHub secrets of ${HOST_REPO} (needs GH_TOKEN with secrets access): ${r.out.slice(0, 200)}`);
  return new Set(JSON.parse(r.out.replace(/^[^[]*/, "")).map((x) => x.name));
}

function secrets(slug, { refresh = false, only = null } = {}) {
  const { s } = studioBySlug(slug);
  const have = secretNames(slug);
  if (s.jobSecretOnHostRepo && have.has("JOB_SHARED_SECRET") && needsJobSecretRepair({ haveWorker: true, haveGh: hostRepoSecretNames().has(`JOB_SHARED_SECRET_${slug.toUpperCase()}`) })) {
    console.log("JOB_SHARED_SECRET: the Worker has it but the GitHub copy is missing; making a new one for both");
    have.delete("JOB_SHARED_SECRET");
  }
  const stops = [];
  const missing = [];
  let jobSecret = null;
  let freshSession = null;
  for (const [name, src] of Object.entries(secretPlan(s))) {
    if (only && !only.includes(name)) continue;
    const generated = src.startsWith("generate:");
    if (have.has(name) && (generated || !refresh)) {
      console.log(`secret ${name}: already set`);
      continue;
    }
    let value;
    if (generated) value = generatedSecret(slug, name, src.slice(9));
    else {
      const r = resolveSource(src, { slug });
      if (r.stop) {
        const optional = /^(studio-)?file\?:/.test(src);
        if (optional && name === "OWNER_EMAIL") {
          if (refresh && have.has(name)) {
            wrangler(["secret", "delete", name, "--env", slug], { input: "y\n", quiet: true });
            console.log(`secret ${name}: deleted (no file; the owner comes from the invite claim)`);
          } else console.log(`secret ${name}: not set (the owner claims the studio with the invite link)`);
          continue;
        }
        if (refresh && have.has(name)) {
          // Already set and nothing here to refresh it from: keep what the Worker has.
          console.log(`secret ${name}: kept (no source on this machine to refresh it from)`);
          continue;
        }
        // Optional (file?:) → the feature stays in practice mode; required → the run fails, naming the file.
        (optional ? stops : missing).push(r.stop);
        continue;
      }
      value = r.value;
    }
    wrangler(["secret", "put", name, "--env", slug], { input: value, quiet: true });
    console.log(`secret ${name}: ${have.has(name) ? "replaced" : "set"}`);
    if (name === "JOB_SHARED_SECRET") jobSecret = value;
    if (name === "SESSION_SECRET") freshSession = value;
  }
  // The host's job runner signs callbacks with the studio's own job secret: GitHub secret JOB_SHARED_SECRET_<SLUG>.
  if (s.jobSecretOnHostRepo && jobSecret) {
    run("gh", ["secret", "set", `JOB_SHARED_SECRET_${slug.toUpperCase()}`, "-R", HOST_REPO], { input: jobSecret, quiet: true });
    console.log(`GitHub secret JOB_SHARED_SECRET_${slug.toUpperCase()}: set`);
  } else if (s.jobSecretOnHostRepo && !jobSecret) {
    console.log(`GitHub secret JOB_SHARED_SECRET_${slug.toUpperCase()}: kept (the Worker's job secret was already set)`);
  }
  for (const stop of stops) console.log(`NAMED STOP: ${stop}`);
  if (missing.length) throw new Error(`NAMED STOP: required secret(s) missing for ${slug}; nothing else waits on them, re-run npm run studio:secrets ${slug} once they exist:\n  ${missing.join("\n  ")}`);
  return { stops, freshSession };
}

function invite(slug, { quiet = false } = {}) {
  const { s } = studioBySlug(slug);
  const token = randomBytes(24).toString("base64url");
  const hash = createHash("sha256").update(`invite:${token}`).digest("hex");
  const expires = new Date(Date.now() + 14 * 86_400_000).toISOString();
  wrangler(["d1", "execute", s.d1.name, "--remote", "--env", slug, "--command", `INSERT INTO invites (token_hash, expires_at) VALUES ('${hash}', '${expires}')`], { quiet: true });
  const link = `${s.url}/#invite=${token}`;
  // Quiet (the setup job on a public Actions log): the link goes only to the site, which emails it. Never printed.
  if (!quiet) console.log(`first-login link for ${s.appName} (single use, until ${expires.slice(0, 10)}):\n  ${link}`);
  return link;
}

/** The sample studio's smoke: open, on fakes, no login route, no secret bound (the post-deploy check of the demo). */
async function smokeDemo(s, body, want) {
  const problems = [];
  if (!body.includes(want) || !body.includes('"fake":true') || !body.includes('"env":"demo"') || !body.includes('"login":"open"')) problems.push(`/healthz: ${body.slice(0, 140)}`);
  const me = await fetch(`${s.url}/api/me`);
  const meBody = await me.json().catch(() => ({}));
  if (me.status !== 200 || meBody.demo !== true) problems.push(`/api/me answered ${me.status} (want 200 with demo true)`);
  for (const p of ["/api/auth/request", "/api/auth/status", "/api/auth/verify"]) {
    const r = await fetch(`${s.url}${p}`, { method: p.endsWith("status") ? "GET" : "POST", headers: { "content-type": "application/json" }, body: p.endsWith("status") ? undefined : "{}" });
    if (r.status !== 404) problems.push(`${p} answered ${r.status} (want 404: the sample studio has no login)`);
  }
  const bound = [...secretNames(s.slug)];
  if (bound.length) problems.push(`secret(s) bound on the sample studio: ${bound.join(", ")} (want none)`);
  const robots = (await fetch(`${s.url}/`)).headers.get("x-robots-tag") ?? "";
  if (!/noindex/i.test(robots)) problems.push(`/ has no X-Robots-Tag noindex (is "${robots}")`);
  if (problems.length) throw new Error(`smoke ${s.slug}:\n  ${problems.join("\n  ")}`);
  console.log(`smoke ${s.slug}: ok (${s.url})`);
}

/**
 * fetch, retried while the network itself fails (DNS or TLS not ready on a brand-new hostname). An HTTP answer of any
 * status is returned at once: only "could not reach it" is retried, so a real 500 or 404 is still judged by the caller.
 */
export async function fetchSoon(url, init, { tries = 12, waitMs = 10000, fetcher = fetch } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fetcher(url, init);
    } catch (e) {
      last = e;
      if (i < tries - 1) await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  throw new Error(`could not reach ${url} after ${tries} tries: ${String(last?.message ?? last)}`);
}

/**
 * The studio's page, read again while it answers 5xx (22 Dec 2026: studio3's first hand-over answered / with a 500
 * seconds after deploy, while /healthz was ok, and 200 a minute later: a brand-new Worker's static files were not
 * served yet). Up to ~1 minute; a 500 that lasts is still returned and judged, and a 404 or 200 is returned at once.
 */
export async function pageSoon(url, { tries = 12, waitMs = 5000, fetcher = fetch } = {}) {
  let res;
  for (let i = 0; i < tries; i++) {
    res = await fetchSoon(url, undefined, { fetcher });
    if (res.status < 500) return res;
    if (i < tries - 1) await new Promise((r) => setTimeout(r, waitMs));
  }
  return res;
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** The addresses of the name servers that hold `host`'s zone. Only parent names are looked up, never `host` itself. */
async function zoneServers(host, dns) {
  const labels = host.split(".");
  for (let i = labels.length > 2 ? 1 : 0; i <= labels.length - 2; i++) {
    let names;
    try {
      names = await dns.resolveNs(labels.slice(i).join("."));
    } catch (e) {
      if (e?.code === "ENOTFOUND" || e?.code === "ENODATA") continue;
      throw e;
    }
    const ips = (await Promise.all(names.map((n) => dns.resolve4(n).catch(() => [])))).flat();
    if (ips.length) return ips;
  }
  throw new Error(`no name server for ${host}`);
}

/**
 * Waits until `host` exists, asking the zone's OWN name servers. The runner's resolver must not be asked first: a "no
 * such name" it is given right after deploy is remembered for up to the zone's negative-cache time (my302studio.com:
 * 30 minutes), so every later try fails (30 Dec 2026: studio6 deployed, then five minutes with no answer). False when
 * it never appeared or could not be asked.
 */
export async function dnsReady(host, { tries = 60, waitMs = 5000, settleMs = 10000, dns = dnsPromises, sleep = pause } = {}) {
  let own;
  try {
    own = new dns.Resolver({ timeout: 3000, tries: 2 });
    own.setServers(await zoneServers(host, dns));
  } catch (e) {
    console.log(`dns ${host}: could not ask the zone's name servers (${e?.code ?? e?.message})`);
    return false;
  }
  let broken = 0;
  for (let i = 0; i < tries; i++) {
    try {
      if ((await own.resolve4(host)).length) {
        console.log(`dns ${host}: the zone answers for it (try ${i + 1})`);
        await sleep(settleMs);
        return true;
      }
    } catch (e) {
      // "No such name" is what we are waiting out; anything else three times running means these servers cannot be asked.
      broken = e?.code === "ENOTFOUND" || e?.code === "ENODATA" ? 0 : broken + 1;
      if (broken >= 3) break;
    }
    if (i < tries - 1) await sleep(waitMs);
  }
  console.log(`dns ${host}: no answer from the zone's name servers`);
  return false;
}

/**
 * /healthz, read again until it names the studio. A brand-new Worker's workers.dev name can take a minute to answer
 * (7 Oct 2026), a brand-new custom hostname longer (22 Dec 2026: studio2; 30 Dec 2026: studio6): wait for its DNS
 * record (up to ~5 minutes), then read for up to ~10 minutes, inside provision-studio's 25. `why` is the last
 * network error, for the stop.
 */
export async function healthzSoon(url, want, { tries = 120, waitMs = 5000, ready = dnsReady, fetcher = fetch, sleep = pause } = {}) {
  if (!(await ready(new URL(url).hostname))) await sleep(60000);
  let body = "";
  let why = "";
  for (let i = 0; i < tries; i++) {
    try {
      body = await (await fetcher(`${url}/healthz`)).text();
      why = "";
    } catch (e) {
      body = "";
      why = String(e?.cause?.code ?? e?.cause?.message ?? e?.message ?? e);
    }
    if (body.includes(want)) break;
    if (i < tries - 1) await sleep(waitMs);
  }
  return { body, why };
}

export async function smoke(s, opts) {
  const want = `"studio":"${s.slug}"`;
  const { body, why } = await healthzSoon(s.url, want, opts);
  const problems = [];
  if (s.demo === true) return smokeDemo(s, body, want);
  if (!body.includes('"fake":false') || !body.includes(want) || !body.includes('"login":"code"')) problems.push(`/healthz: ${body.slice(0, 120) || `no answer (${why || "empty body"})`}`);
  const me = await fetchSoon(`${s.url}/api/me`);
  if (me.status !== 401) problems.push(`/api/me answered ${me.status} with no login (want 401: the login is on)`);
  const page = await pageSoon(`${s.url}/`);
  if (page.status !== 200) problems.push(`/ answered ${page.status}`);
  const css = await (await fetchSoon(`${s.url}/studio-theme.css`)).text();
  if (!css.includes(":root")) problems.push("/studio-theme.css has no theme");
  const st = (await (await fetchSoon(`${s.url}/api/studio`)).json().catch(() => ({})));
  if (st.appName !== s.appName) problems.push(`/api/studio names "${st.appName}", want "${s.appName}"`);
  // The old workers.dev address answers with a 301 to the studio's own hostname, path kept.
  const old = await fetch(`${s.workersDevUrl}/dump?x=1`, { redirect: "manual" }).catch(() => null);
  if (old?.status !== 301 || old.headers.get("location") !== `${s.url}/dump?x=1`) problems.push(`${s.workersDevUrl} answered ${old?.status} → ${old?.headers.get("location")} (want 301 → ${s.url}/dump?x=1)`);
  // A renamed studio's old hostnames answer the same 301 (worker/lib/canonical-host.ts).
  for (const prev of s.previousUrls ?? []) {
    const r = await fetch(`${prev}/dump?x=1`, { redirect: "manual" }).catch(() => null);
    if (r?.status !== 301 || r.headers.get("location") !== `${s.url}/dump?x=1`) problems.push(`${prev} answered ${r?.status} → ${r?.headers.get("location")} (want 301 → ${s.url}/dump?x=1)`);
  }
  if (problems.length) throw new Error(`smoke ${s.slug}:\n  ${problems.join("\n  ")}`);
  console.log(`smoke ${s.slug}: ok (${s.url})`);
}

/** The commit being deployed: GITHUB_SHA in Actions, else the checkout's HEAD. */
export function buildSha(env = process.env) {
  if (env.GITHUB_SHA) return env.GITHUB_SHA;
  return spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim();
}

async function deploy(target) {
  const reg = loadAllRegistry();
  if (!reg.studios.length) throw new Error("no studios in the registry");
  const all = target === "--all" ? madeStudios(reg.studios) : null;
  if (all) sayStops(all.stops);
  const list = all ? all.made : [studioBySlug(target).s];
  gen();
  writeDeployConfig(reg);
  run("npm", ["run", "build"], { quiet: true });
  // Guard (a) on what is about to ship: no host identifier in the client or Worker bundle.
  run("node", ["scripts/bundle-scan.mjs"]);
  for (const s of list) {
    if (!s.d1.id) throw new Error(`studio ${s.slug} has no D1 yet: run npm run studio:create ${s.slug}`);
    console.log(`==> ${s.slug}: migrations`);
    wrangler(["d1", "migrations", "apply", s.d1.name, "--remote", "--env", s.slug]);
    console.log(`==> ${s.slug}: deploy`);
    // The commit it ships, so /healthz can prove every studio runs the same code (scripts/parity-check.mjs).
    wrangler(["deploy", "--env", s.slug, "--var", `BUILD_SHA:${buildSha()}`]);
    await smoke(s);
    if (s.demo === true) {
      // The sample studio binds no secret at all (smokeDemo proved it); nothing more to check.
    } else if (s.kind === "client") {
      // Guard (a), live: a client studio's Worker holds none of the host's keys as secrets.
      const bound = hostKeysBound(s, secretNames(s.slug));
      if (bound.length) throw new Error(`${s.slug}: the host's key(s) ${bound.join(", ")} are bound as secrets on a client studio. Remove them: npx wrangler secret delete <NAME> --env ${s.slug}`);
    } else {
      // Live, host-accounts: no host fallback key beyond the ones pinned for this studio (hostKeys).
      const extra = [...secretNames(s.slug)].filter((n) => HOST_FALLBACK_SECRETS.includes(n) && !(s.hostKeys ?? []).includes(n));
      if (extra.length) throw new Error(`${s.slug}: the host's key(s) ${extra.join(", ")} are bound but not in its hostKeys. Remove them: npx wrangler secret delete <NAME> --env ${s.slug}`);
    }
  }
}

/** The config wrangler is about to read still holds the public placeholder account: a sentence saying so, else null. Pure. */
export function accountProblem(configText, file = "wrangler.jsonc") {
  return /"account_id"\s*:\s*"SET_302_ACCOUNT_ID"/.test(configText) ? `${file} has no Cloudflare account: set CLOUDFLARE_ACCOUNT_ID, then npm run studio:gen` : null;
}

/** The studio's own R2 and D1 for scripts/lib/brand-logo.mjs (copyBrandLogo): put one object, run one query. Both throw on failure. */
export function brandLogoTools(slug) {
  const { s } = studioBySlug(slug);
  return {
    put: async (objectKey, bytes, type) => {
      const dir = mkdtempSync(path.join(tmpdir(), "logo-"));
      const file = path.join(dir, "logo");
      try {
        writeFileSync(file, bytes, { mode: 0o600 });
        wrangler(["r2", "object", "put", `${s.r2.bucket}/${objectKey}`, "--file", file, "--content-type", type, "--remote"], { quiet: true });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    sql: async (q) => wrangler(["d1", "execute", s.d1.name, "--remote", "--env", s.slug, "--json", "--command", q], { quiet: true }).out,
  };
}

/**
 * `onStep(step, extra)` reports progress (the setup job posts it to the site); `quiet` keeps the studio's name and the
 * invite link off the screen (a public Actions log). Without them this is the by-hand command it always was.
 */
export async function create(slug, { onStep = async () => {}, quiet = false } = {}) {
  let { s } = studioBySlug(slug);
  await onStep("storage");
  // The committed wrangler.jsonc carries a placeholder account (this repo is public), and its account_id wins over
  // CLOUDFLARE_ACCOUNT_ID: write the handed-over config with the real account first, or the storage calls go to
  // "SET_302_ACCOUNT_ID" and Cloudflare answers 7003 (studio2's first hand-over, 22 Dec 2026).
  writeDeployConfig(loadAllRegistry());
  const used = existsSync(deployConfigPath()) ? deployConfigPath() : path.join(ROOT, "wrangler.jsonc");
  const problem = accountProblem(readFileSync(used, "utf8"), path.basename(used));
  if (problem) throw new Error(problem);
  provisionStorage(s);
  s = studioBySlug(slug).s;
  await onStep("deploy", { d1_id: s.d1.id });
  await deploy(slug); // gen + build + migrations + deploy + smoke
  if (s.demo === true) {
    // No secrets, no owner, no invite: the sample studio is open. Seed it with `npm run demo:reset -- --remote-demo`.
    console.log(`\n${s.appName}: ${s.url} (sample studio: seed it with npm run demo:reset -- --remote-demo)`);
    return;
  }
  await onStep("secrets");
  const { stops, freshSession } = secrets(slug);
  // Each secret put is a new Worker version; old isolates answer for a little while (7 Oct 2026:
  // the first Host1 check read the new version, the browser a moment later an older one). Wait
  // for the last one to settle, smoke again, then prove it from the inside.
  await onStep("checking");
  await new Promise((r) => setTimeout(r, 30000));
  await smoke(studioBySlug(slug).s);
  if (freshSession) await verifyInside(studioBySlug(slug).s, freshSession);
  await onStep("live", { d1_id: s.d1.id });
  const link = s.kind === "client" ? invite(slug, { quiet }) : null;
  console.log(`\n${quiet ? slug : s.appName}: ${s.url}`);
  if (link && !quiet) console.log(`first-login link: ${link}`);
  else if (!link) console.log(`log in at ${s.url} with the owner email from <secrets dir>/${slug}/OWNER_EMAIL (an email code)`);
  if (stops.length) console.log(`named stops: ${stops.join("; ")}`);
  return { link, stops, d1_id: s.d1.id };
}

/**
 * Start over one dump on a live studio as the host developer (worker/routes/ops.ts): signed with the
 * studio's JOB_SHARED_SECRET from its 0600 file (never printed), the same code path as the button.
 * --service / --shape make a "Change" pick first.
 */
async function startOverCmd(slug, dumpId) {
  const opt = (k) => process.argv.find((x) => x.startsWith(`--${k}=`))?.slice(k.length + 3);
  await opsCall(slug, "start-over", { dump_id: dumpId, ...(opt("service") ? { service: opt("service") } : {}), ...(opt("shape") ? { shape: opt("shape") } : {}) });
}

/**
 * Finish a cut that saved its clips but was marked failed afterwards (worker/routes/ops.ts
 * finish-cut): the dump back to ready, nothing deleted, the cut's follow-on run.
 */
async function finishCutCmd(slug, dumpId) {
  await opsCall(slug, "finish-cut", { dump_id: dumpId });
}

/** The studio's job secret from its 0600 file (never printed). */
function jobSecret(slug) {
  const file = path.join(secretsDir(), slug, "JOB_SHARED_SECRET");
  if (!existsSync(file)) throw new Error(`no ${file}: the studio's job secret is needed to sign`);
  return readFileSync(file, "utf8").trim();
}

/** One signed ops request: the signature covers "ops:<message>" with a timestamp (worker/routes/ops.ts). */
async function opsFetch(slug, route, { method = "POST", body, message }) {
  const { s } = studioBySlug(slug);
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", jobSecret(slug)).update(`${ts}.ops:${message ?? body}`).digest("hex");
  const res = await fetch(`${s.url}/api/ops/${route}`, { method, headers: { "content-type": typeof body === "string" ? "application/json" : "application/octet-stream", "x-ops-timestamp": String(ts), "x-ops-signature": sig }, body });
  return { status: res.status, ok: res.ok, out: await res.json().catch(() => ({})) };
}

/** One signed ops call; prints the answer and exits non-zero when refused. */
async function opsCall(slug, action, payload) {
  const r = await opsFetch(slug, action, { body: JSON.stringify(payload) });
  console.log(`${r.status} ${JSON.stringify(r.out)}`);
  if (!r.ok) process.exit(1);
}

/**
 * One post per platform of a piece, each naming its slot (migration 0046: one post per slot, so a
 * re-run after a crash never posts twice): the plan's own `slot` (Noelle names `<date>#<n>`), else
 * the piece's planned local time.
 */
export function enginePosts(piece, kind, atUtc) {
  const slot = String(piece.slot ?? piece.at).replace(/[^A-Za-z0-9:#._-]/g, "-");
  return piece.platforms.map((platform) => ({ platform, item_kind: kind, caption: piece.captions[platform], scheduled_at: atUtc, idem_key: `${platform}:${slot}` }));
}

/**
 * Queue a rendered, reviewed content plan into a studio (engine/README.md): for each piece whose
 * engine/out/<plan>/<id>/review.json says PASS, upload its files (engine-file) and queue it as a
 * ready photo pack with its posts at the plan's times (engine-pack). A piece without a PASS is never
 * sent. Already-queued pieces are left as they are. Rule 0: prints OUTPUT <n> pieces queued.
 */
async function engineQueue(slug, planFile) {
  const plan = JSON.parse(readFileSync(planFile, "utf8"));
  if (plan.studio !== slug) throw new Error(`this plan is for ${plan.studio}, not ${slug}`);
  const only = process.argv.find((x) => x.startsWith("--only="))?.slice(7).split(",").filter(Boolean);
  const outRoot = path.join(process.env.ENGINE_OUT || path.join(ROOT, "engine", "out"), path.basename(planFile, ".json"));
  let queued = 0;
  let passed = 0;
  for (const piece of plan.pieces.filter((p) => !only || only.includes(p.id))) {
    const dir = path.join(outRoot, piece.id);
    const review = existsSync(path.join(dir, "review.json")) ? JSON.parse(readFileSync(path.join(dir, "review.json"), "utf8")) : null;
    if (review?.verdict !== "PASS") {
      console.log(`  - ${piece.id}: not queued (${review ? "failed review" : "not reviewed"})`);
      continue;
    }
    passed++;
    const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8"));
    const keys = {};
    for (const f of manifest.files.filter((x) => /\.(mp4|jpg)$/.test(x) && (x === "reel.mp4" || x === "cover.jpg" || x.startsWith("slide-")))) {
      const bytes = readFileSync(path.join(dir, f));
      const key = `engine/${piece.id}/${f}`;
      const sha = createHash("sha256").update(bytes).digest("hex");
      const r = await opsFetch(slug, `engine-file/${key}`, { method: "PUT", body: bytes, message: `file:${key}:${sha}` });
      if (!r.ok) throw new Error(`${key}: ${r.status} ${JSON.stringify(r.out)}`);
      keys[f] = key;
    }
    const carousel = piece.format === "carousel";
    const kind = carousel ? "carousel" : "reel";
    const slides = Object.keys(keys).filter((f) => f.startsWith("slide-")).sort((a, b) => parseInt(a.slice(6)) - parseInt(b.slice(6)));
    const input = {
      key: piece.id,
      note: piece.hook.replace(/\s+/g, " ").slice(0, 200),
      format: piece.format,
      review: { verdict: "PASS", by: review.by, looked_at: review.looked_at, at: review.at },
      ai_scene: manifest.ai_scene,
      items: [{ kind, r2_key: carousel ? null : keys["reel.mp4"], cover_r2_key: carousel ? keys[slides[0]] : keys["cover.jpg"], images: carousel ? slides.map((f) => keys[f]) : [] }],
      posts: enginePosts(piece, kind, manifest.at_utc),
    };
    const r = await opsFetch(slug, "engine-pack", { body: JSON.stringify(input) });
    if (r.status === 409) console.log(`  = ${piece.id}: already queued (${r.out?.error ?? "409"})`);
    else if (!r.ok) throw new Error(`${piece.id}: ${r.status} ${JSON.stringify(r.out)}`);
    else {
      queued++;
      console.log(`  ✓ ${piece.id}: ${r.out.posts} posts at ${piece.at} (${plan.tz})`);
    }
  }
  console.log(`OUTPUT ${queued} pieces queued (${passed} passed review)`);
  if (!queued && !passed) {
    console.log("NAMED STOP [NOTHING_PASSED] no piece of this plan passed review: run engine/review.mjs");
    process.exit(1);
  }
}

/**
 * Push a content plan and every picture it names to the studio's private storage (engine-src/<plan>/),
 * so the engine-render workflow renders it on GitHub (Noelle, 23 Nov 2026: renders never run on the
 * Mac). The plan goes up with each picture's sha-256, and the render refuses a picture that differs.
 * Rule 0: prints OUTPUT <n> pictures pushed; a plan with no picture is a NAMED STOP.
 */
const NEVER_USE = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "engine", "never-use.json"), "utf8")).photos;

async function enginePush(slug, planFile) {
  const { srcKeyFor, picturesOf } = await import("../engine/sources.mjs");
  const plan = JSON.parse(readFileSync(planFile, "utf8"));
  if (plan.studio !== slug) throw new Error(`this plan is for ${plan.studio}, not ${slug}`);
  const name = path.basename(planFile, ".json");
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(name)) throw new Error(`plan name ${name}: lower-case letters, digits and dashes only`);
  const pics = picturesOf(plan);
  // The check before the push (her photo check, 24 Nov 2026): a plan naming a never-use photo goes nowhere.
  const banned = pics.filter((src) => NEVER_USE.includes(src.slice(src.indexOf(":") + 1)));
  if (banned.length) {
    console.log(`NAMED STOP [NEVER_USE_PHOTO] ${banned.join(", ")}: she ruled these never to use; nothing pushed`);
    process.exit(1);
  }
  if (!pics.length) {
    console.log("NAMED STOP [NO_SOURCES] the plan names no picture");
    process.exit(1);
  }
  const shas = {};
  for (const src of pics) {
    const kind = src.slice(0, src.indexOf(":"));
    const rel = src.slice(src.indexOf(":") + 1);
    const file = path.join(String(plan.sources?.[kind] ?? "").replace(/^~(?=\/)/, homedir()), rel);
    if (!existsSync(file)) throw new Error(`NAMED STOP [PICTURE_MISSING] ${src}`);
    const bytes = readFileSync(file);
    const key = srcKeyFor(name, src);
    const sha = createHash("sha256").update(bytes).digest("hex");
    const r = await opsFetch(slug, `engine-src-file/${key}`, { method: "PUT", body: bytes, message: `file:${key}:${sha}` });
    if (!r.ok) throw new Error(`${src}: ${r.status} ${JSON.stringify(r.out)}`);
    shas[src] = sha;
  }
  const body = Buffer.from(JSON.stringify({ ...plan, source_sha: shas }, null, 2));
  const key = `engine-src/${name}/plan.json`;
  const r = await opsFetch(slug, `engine-src-file/${key}`, { method: "PUT", body, message: `file:${key}:${createHash("sha256").update(body).digest("hex")}` });
  if (!r.ok) throw new Error(`plan: ${r.status} ${JSON.stringify(r.out)}`);
  console.log(`OUTPUT ${pics.length} pictures pushed for ${plan.pieces.length} pieces (${name})`);
}

const [cmd, arg] = process.argv.slice(2);
if (import.meta.url === `file://${process.argv[1]}`) {
  const commands = {
    gen,
    check: () => {
      const want = wranglerConfig(loadRegistry());
      const have = existsSync(path.join(ROOT, "wrangler.jsonc")) ? readFileSync(path.join(ROOT, "wrangler.jsonc"), "utf8") : "";
      if (want !== have) {
        console.log("wrangler.jsonc is not what the registry generates: run node scripts/studio.mjs gen");
        process.exit(1);
      }
      console.log("wrangler.jsonc matches the registry");
    },
    list: () => loadAllRegistry().studios.forEach((s) => console.log(`${s.slug.padEnd(10)} ${s.kind.padEnd(14)} ${s.url}  (old: ${s.workersDevUrl} → 301)`)),
    create: () => create(arg),
    deploy: () => deploy(arg),
    secrets: () => {
      const refresh = process.argv.includes("--refresh");
      // --only=NAME,NAME limits a run to those secrets (e.g. the platform sender on every studio).
      const only = process.argv.find((x) => x.startsWith("--only="))?.slice(7).split(",").filter(Boolean) ?? null;
      const all = arg === "--all" ? madeStudios(loadAllRegistry().studios) : null;
      if (all) sayStops(all.stops);
      for (const slug of all ? all.made.map((x) => x.slug) : [arg]) {
        console.log(`==> ${slug}: secrets${refresh ? " (refresh)" : ""}`);
        secrets(slug, { refresh, only });
      }
    },
    invite: () => invite(arg),
    "start-over": () => startOverCmd(arg, process.argv[4]),
    niche: () => opsCall(arg, "niche", {}),
    "weekly-recap": () => opsCall(arg, "weekly-recap", {}),
    "finish-cut": () => finishCutCmd(arg, process.argv[4]),
    // A cut dump's words written again with no new cut (worker/routes/ops.ts rewrite-words).
    "rewrite-words": () => {
      const nums = process.argv.find((x) => x.startsWith("--numbers="))?.slice(10).split(",").map(Number).filter(Boolean);
      return opsCall(arg, "rewrite-words", { dump_id: process.argv[4], ...(nums?.length ? { numbers: nums } : {}), ...(process.argv.includes("--rerender") ? { rerender: true } : {}), ...(process.argv.includes("--rerender-only") ? { rerender_only: true } : {}) });
    },
    words: () => opsCall(arg, "words", {}),
    "engine-queue": () => engineQueue(arg, process.argv[4]),
    "engine-push": () => enginePush(arg, process.argv[4]),
    storage: () => {
      provisionStorage(studioBySlug(arg).s);
      gen();
    },
  };
  const fn = commands[cmd];
  if (!fn || (["create", "deploy", "secrets", "invite", "storage", "start-over", "finish-cut", "niche", "rewrite-words", "words", "engine-queue", "engine-push"].includes(cmd) && !arg)) {
    console.log("usage: node scripts/studio.mjs gen|check|list | create <slug> | deploy <slug>|--all | secrets <slug>|--all [--refresh] [--only=NAME,…] | invite <slug> | start-over <slug> <dumpId> [--service=…] [--shape=…] | finish-cut <slug> <dumpId> | rewrite-words <slug> <dumpId> [--numbers=…] [--rerender] [--rerender-only] | words <slug> | niche <slug> | engine-queue <slug> <plan.json> [--only=id,…] | engine-push <slug> <plan.json>");
    process.exit(2);
  }
  Promise.resolve(fn()).catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
