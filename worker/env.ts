export interface Env {
  DB: D1Database;
  /** The studio's files: its R2 binding, or (registry r2.s3) its bucket on another account through worker/services/s3files.ts, swapped in by hydrate(). */
  FILES: R2Bucket;
  /** Set when the studio's bucket is on another Cloudflare account (registry r2.s3): its name there. Secrets below. */
  FILES_S3_BUCKET?: string;
  /** https://<account id>.r2.cloudflarestorage.com of that account (a Worker secret: the account id stays out of the public repo). */
  FILES_S3_ENDPOINT?: string;
  FILES_S3_ACCESS_KEY_ID?: string;
  FILES_S3_SECRET_ACCESS_KEY?: string;
  ASSETS: Fetcher;

  APP_NAME: string;
  /** The studio owner's first name as the app greets her ("Host1"); empty for a sample until claimed. */
  OWNER_NAME?: string;
  /**
   * The owner's login email from the studio's registry entry (studios/<slug>.json). Empty for a
   * sample studio: its first-login invite link (scripts/studio.mjs create) claims it, and the
   * claimed address lives in D1 (settings.owner_email), which wins over this var.
   */
  OWNER_EMAIL: string;
  /**
   * The host developer's login email (README "Login"): a deploy-time Worker secret from the 0600
   * file <secrets dir>/DEVELOPER_EMAIL (or <slug>/DEVELOPER_EMAIL), never committed. She can always
   * log in with the email code, with full access, on a claimed or unclaimed studio; it never claims
   * a studio or changes its owner.
   */
  DEVELOPER_EMAIL?: string;
  /** Which studio this Worker is (studios/<slug>.json). Jobs carry it so Actions picks its secret. */
  STUDIO_SLUG?: string;
  /**
   * The studio's kind from its registry entry: "host-accounts" (Host1: some services run on the
   * host's own accounts) or "client" (every service is the client's own). Missing reads as client.
   */
  STUDIO_KIND?: string;
  /** The host fallback secrets a host-accounts studio may read, comma-separated (registry hostKeys; worker/lib/hostKeys.ts). */
  HOST_KEYS?: string;
  /** "host-first": the host's OpenRouter key first, her pasted key as the backup (registry openrouterOrder; worker/lib/hostKeys.ts hostFirst). Else her pasted key wins. */
  OPENROUTER_ORDER?: string;
  /** Hugging Face token for realistic motion (Setup → Realistic motion, or a Worker secret). */
  HF_TOKEN?: string;
  /** A free Google AI Studio key: Gemini Flash goes first in the jobs when set and the studio's pinnedModels upgrade is on (worker/lib/models.ts). */
  GEMINI_API_KEY?: string;
  /** Higgsfield key ID and secret (Setup → Moving video, or the studio's own secret files). */
  HIGGSFIELD_KEY_ID?: string;
  HIGGSFIELD_KEY_SECRET?: string;
  /** Every studio email except login codes goes ONLY here when set (worker/services/email.ts routeRecipients). */
  NOTIFY_EMAIL?: string;
  /** The studio's theme (JSON from studios/<slug>.json: palette tokens, fonts, wordmark). */
  STUDIO_THEME?: string;
  FAKE_SERVICES: string;
  PUBLIC_BASE_URL: string;
  /** 302 studios: the one Google return address (https://my302studio.com), relayed to this studio by the site (lib/googleReturn.ts). */
  OAUTH_RETURN_BASE?: string;
  /** A renamed studio's old custom hostnames, comma separated: their pages 301 to PUBLIC_BASE_URL (lib/canonical-host.ts). */
  PREVIOUS_HOSTNAMES?: string;
  GITHUB_REPO: string;
  AUDIENCE_TIMEZONE: string;
  /**
   * "production" (every studio Worker) | "dev" (.dev.vars, e2e). Missing reads as production.
   */
  ENV_NAME?: string;
  /** The commit this Worker was built from (scripts/studio.mjs deploy passes --var BUILD_SHA); /healthz reports it for the parity check. */
  BUILD_SHA?: string;
  /** Cloudflare Workers AI (worker/lib/freeAi.ts): the second $0 source for the intelligence jobs. */
  AI?: Ai;
  /** This studio's share of the account's free 10,000 neurons a day (registry aiBudget); "" or 0 = never call. */
  STUDIO_AI_BUDGET?: string;
  /**
   * "code" (the email one-time-code login) in every studio; "open" only in the sample studio. authMode()
   * ignores this var and reads DEMO_MODE; the validator `login-never-open` fails any non-demo config
   * that says anything but "code".
   */
  AUTH_MODE?: string;
  /**
   * "1" only in the sample studio (registry `demo: true`, worker/lib/demo.ts): open without a login, fakes on,
   * every send off, no key read, nothing typed saved. Missing or anything else = a normal studio.
   */
  DEMO_MODE?: string;

  // secrets
  /**
   * The PLATFORM sender: the one shared piece across studios. Login codes (and only login codes)
   * go through it, because a new client studio has no email service of its own yet. Every other
   * email from a studio uses that studio's own Resend (Setup → Email). See README "Platform sender".
   */
  PLATFORM_RESEND_API_KEY?: string;
  /** 302 studios: Cloudflare Email Service (scripts/studio.mjs envBlock), from STUDIO_EMAIL_ADDRESS. Used when no Resend key is set. */
  EMAIL?: { send(m: { to: string; from: { email: string; name: string }; subject: string; text: string; html: string; replyTo?: string; headers?: Record<string, string> }): Promise<unknown> };
  STUDIO_EMAIL_ADDRESS?: string;
  /** 302's own OpenRouter key for every non-demo CLIENT studio's AI (worker/lib/hostKeys.ts platformKeyFor). Never on the demo. */
  PLATFORM_OPENROUTER_API_KEY?: string;
  /** 302's own job repository, for a client whose cut jobs run there (worker/lib/hostKeys.ts hostBase). */
  PLATFORM_JOB_REPO?: string;
  /** The platform sender's From line, e.g. "Studio login <login@example.com>". A secret so no config names it. */
  PLATFORM_EMAIL_FROM?: string;
  /** Filled at request time by worker/lib/practice.ts: the setup services with no key yet (practice mode). */
  PRACTICE?: string[];
  /** Practice-mode jobs started by this request, run after it answers (services/github.ts). */
  PRACTICE_JOBS?: { jobId: string; type: string; refId: string | null }[];
  SESSION_SECRET: string;
  SECRETS_KEY: string;
  JOB_SHARED_SECRET: string;
  /** Shared with my302studio.com/team/studios: signs the team's usage, pause, export and delete calls (worker/routes/team.ts). Unset = those routes are 404. */
  TEAM_ADMIN_KEY?: string;
  /** "containers" = a video job GitHub cannot take goes to the backup cutter (registry cutBackup; worker/services/cutBackup.ts). */
  CUT_BACKUP?: string;
  /** The backup cutter's containers (worker/containers/cutBox.ts), bound only when cutBackup is on. */
  CUT_BOX?: DurableObjectNamespace;
  /**
   * Optional per-studio operator Bearer token (Worker secret, >= 32 chars). When set and matched
   * via `Authorization: Bearer <token>` (constant-time), authenticates `/api/*` routes (never
   * `/api/auth/*`) as an authorized studio operator with owner role. Unset or < 32 chars fails closed.
   */
  NOELLE_STUDIO_TOKEN?: string;
  GITHUB_DISPATCH_TOKEN?: string;
  RESEND_API_KEY?: string;
  /** The studio's own From line (Setup → Email); Resend's test sender when empty. */
  RESEND_FROM?: string;
  /** Filled by worker/lib/hostKeys.ts hostBase: where replies go when the host's Resend sends (host-accounts only). */
  RESEND_REPLY_TO?: string;
  /**
   * Host-accounts studios only (worker/lib/hostKeys.ts, the one reader): the host's OpenRouter,
   * Firecrawl and Hunter keys and the From line for the host's Resend (RESEND_API_KEY), used when
   * no key is saved on Setup. A client studio never reads them, even if set (hostBase removes them).
   */
  OPENROUTER_API_KEY?: string;
  FIRECRAWL_API_KEY?: string;
  HUNTER_API_KEY?: string;
  STUDIO_EMAIL_FROM?: string;
  // Stats OAuth (phase 3). Optional: without them the Connect row says the stats app is not
  // set up yet and links the guide. Each is the vendor's own app credential, set once by the
  // builder with `wrangler secret put`; her tokens are stored encrypted in D1, not here.
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  // No-login YouTube numbers: a YouTube Data API v3 key (public channel and video numbers only, no
  // Google sign-in). Vendor-prefixed on purpose, not a reserved name. A studio can instead paste its
  // own on Setup (stored encrypted in D1, read first); without either, Stats runs in practice mode.
  YOUTUBE_API_KEY?: string;
  // Photo posts (shared/photoPosts.ts). The Page token / Pinterest token are pasted on Setup (stored
  // encrypted, read first) or set as these Worker secrets; without them those posts wait ("Connect Facebook").
  FACEBOOK_PAGE_ID?: string;
  FACEBOOK_PAGE_TOKEN?: string;
  PINTEREST_ACCESS_TOKEN?: string;
  PINTEREST_BOARD_ID?: string;
  /** studios/<slug>.json "photoPosts" as JSON (shared/photoPosts.ts parsePhotoPosts); missing = off. */
  PHOTO_POSTS?: string;
  /** This studio's share of the host's storage in GB (registry hostStorageGb; "0" = none: her own storage only). worker/domain/tidy.ts hostCapBytes. */
  HOST_STORAGE_GB?: string;
  /** Set by hydrate(): where new files go (own storage, the host's, or none yet). */
  FILES_PLACE?: "own" | "host" | "none";
  /** Set by hydrate() when her storage settings could not be read: nothing is counted as gone until they can. */
  FILES_UNSURE?: string;
  /** studios/<slug>.json "clipping" as JSON (shared/clipping.ts parseClipping); missing = off. */
  CLIPPING?: string;
  /** studios/<slug>.json "contentRules" as JSON (shared/contentRules.ts parseRules); missing = no rules. */
  CONTENT_RULES?: string;
  /** studios/<slug>.json "sound" as JSON: camera sound and voice defaults (shared/sound.ts soundSettings). */
  STUDIO_SOUND?: string;
  /** studios/<slug>.json "studioRules" as JSON: call to action, Made with AI, clips per dump, review bar (shared/studioRules.ts). */
  STUDIO_RULES?: string;
  /** ISO time: only clips made from then on are redone automatically (registry autoRedoFrom); "" = all. */
  AUTO_REDO_FROM?: string;
  /** studios/<slug>.json "whatsNew" as JSON: the one-time note shown to the owner (shared/photoPosts.ts). */
  WHATS_NEW?: string;
  /** studios/<slug>.json "upgrades" as JSON: the rebuild's per-studio switches (shared/upgrades.ts parseUpgrades); missing = all off. */
  UPGRADES?: string;
  /** The clips studio's address (registry clipsStudio); "" = none. Shown only with upgrade clipsLink. */
  CLIPS_STUDIO_URL?: string;
  /** studios/<slug>.json "sponsorKind": "event" for a business studio ("Get an event sponsored"), else "experience" (shared/sponsored.ts). */
  SPONSOR_KIND?: string;
}

export interface SessionUser {
  id: string;
  email: string;
  role: "owner" | "helper";
}

/** Hono context variables set by middleware. */
export type Vars = {
  user: SessionUser;
  fake: boolean;
};

export const fakeServices = (env: Pick<Env, "FAKE_SERVICES" | "DEMO_MODE">): boolean => env.FAKE_SERVICES === "1" || env.DEMO_MODE === "1";

/** Which deployment this is (/healthz reports it): "dev" locally and in e2e, "demo" for the sample studio, "production" in every other studio. */
export const envName = (env: Pick<Env, "ENV_NAME" | "DEMO_MODE">): "production" | "dev" | "demo" => (env.DEMO_MODE === "1" ? "demo" : env.ENV_NAME === "dev" ? "dev" : "production");

/** The studio a job dispatch names, so the workflow picks that studio's shared secret (JOB_SHARED_SECRET_<SLUG>). */
export const studioSlug = (env: Pick<Env, "STUDIO_SLUG">): string => (env.STUDIO_SLUG || "dev").toLowerCase();

/**
 * How people get in: the email one-time code in every studio. The ONE exception is the sample studio
 * (DEMO_MODE "1": worker/lib/demo.ts, owner's word 21 Dec 2026), and only that var opens it: the AUTH_MODE var
 * is ignored, so a typo or a stray config can never open a real studio. Validator `login-never-open` pins this.
 */
export const authMode = (env?: Pick<Env, "DEMO_MODE">): "code" | "open" => (env?.DEMO_MODE === "1" ? "open" : "code");
