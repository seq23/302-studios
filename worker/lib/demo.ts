// The sample studio (registry `demo: true`, DEMO_MODE "1"): Nova Bellamy's pretend studio, open to anyone
// with the link. Everything here is one idea: nothing real can be reached and nothing a visitor types is kept.
//   - no login (requireUser answers DEMO_USER), and /api/auth does not exist;
//   - fakes on, every vendor key stripped (demoEnv), the global fetch throws, so nothing is sent;
//   - every write is default-deny: an allowlisted CLICK (approve, schedule, drag) is saved with only its
//     ids, statuses and times (demoGate), everything else answers "ok" and saves nothing;
//   - the hourly cron restores the seeded state (crons/demoReset.ts).
// Guards: tests/unit/demo-mode.test.ts, scripts/validators/login-never-open.mjs.
import type { Env, SessionUser } from "../env";

export const demoMode = (env: Pick<Env, "DEMO_MODE">): boolean => env.DEMO_MODE === "1";

/** The one visitor: Nova herself (an @example.com address, never a real one). */
export const DEMO_USER: SessionUser = { id: "usr_demo", email: "nova@example.com", role: "owner" };

/** Every secret or key Env can carry. tests/unit/demo-mode.test.ts proves this covers the `// secrets` part of env.ts. */
export const DEMO_STRIPPED = [
  "PLATFORM_RESEND_API_KEY", "PLATFORM_OPENROUTER_API_KEY", "PLATFORM_EMAIL_FROM", "RESEND_API_KEY", "RESEND_FROM", "RESEND_REPLY_TO", "STUDIO_EMAIL_FROM",
  "OPENROUTER_API_KEY", "FIRECRAWL_API_KEY", "HUNTER_API_KEY", "GITHUB_DISPATCH_TOKEN", "NOELLE_STUDIO_TOKEN",
  "META_APP_ID", "META_APP_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "YOUTUBE_API_KEY",
  "FACEBOOK_PAGE_ID", "FACEBOOK_PAGE_TOKEN", "PINTEREST_ACCESS_TOKEN", "PINTEREST_BOARD_ID",
  "HF_TOKEN", "GEMINI_API_KEY", "HIGGSFIELD_KEY_ID", "HIGGSFIELD_KEY_SECRET",
  "NOTIFY_EMAIL", "DEVELOPER_EMAIL", "OWNER_EMAIL", "FILES_S3_BUCKET", "FILES_S3_ENDPOINT", "FILES_S3_ACCESS_KEY_ID", "FILES_S3_SECRET_ACCESS_KEY",
  "AUTO_REDO_FROM", "AI", "HOST_KEYS", "CLIPS_STUDIO_URL", "TEAM_ADMIN_KEY", "EMAIL", "STUDIO_EMAIL_ADDRESS",
] as const;

/** The env a demo request runs on: no key of any kind, fakes forced, no GitHub, no stored connections read. */
export function demoEnv(env: Env): Env {
  const e: Record<string, unknown> = { ...env };
  for (const k of DEMO_STRIPPED) delete e[k];
  return {
    ...(e as unknown as Env),
    FAKE_SERVICES: "1",
    GITHUB_REPO: "",
    PRACTICE: [],
    FILES_PLACE: "own",
    OWNER_EMAIL: "",
    // Nothing is signed for a visitor, so these only need to exist; JOB_SHARED_SECRET unknown to any runner.
    SESSION_SECRET: "demo-no-session",
    SECRETS_KEY: "demo-no-secrets",
    JOB_SHARED_SECRET: "demo-no-jobs",
  };
}

/** Outbound network is off in a demo: anything that tries to call a vendor throws (and never leaves). */
export function blockOutboundFetch(): void {
  globalThis.fetch = (() => {
    throw new Error("demo studio: outbound network is off");
  }) as typeof fetch;
}

/** The click routes that are saved (then re-seeded). Method + path; ":" is one segment. Everything else is acknowledged and dropped. */
const CLICKS: [string, RegExp][] = [
  ["POST", /^\/api\/clips\/[\w-]+\/(approve|restore|reject)$/],
  ["POST", /^\/api\/clips\/bulk$/],
  ["POST", /^\/api\/posts(\/(plan|swap|bulk))?\/?$/],
  ["PATCH", /^\/api\/posts\/[\w-]+$/],
  ["POST", /^\/api\/posts\/[\w-]+\/unschedule$/],
  ["POST", /^\/api\/photos\/posts\/[\w-]+\/(skip|approve|unskip)$/],
  ["PATCH", /^\/api\/photos\/posts\/[\w-]+\/move$/],
  ["POST", /^\/api\/deals\/deals\/[\w-]+\/stage$/],
];

/** Body keys that carry words a visitor typed: never kept, even when short. */
const WORDS = new Set(["caption", "hook", "hook_text", "title", "notes", "note", "text", "body", "description", "hashtags", "name", "subject", "message", "email", "url", "label", "reason", "summary", "headline", "bio", "brand", "contact"]);
const TOKEN = /^[\w:.+\-]{1,64}$/;

/** Keep only ids, statuses, times and numbers from a click body: no key in WORDS, no string that is not a short token. Pure. */
export function clickBody(v: unknown, depth = 0): unknown {
  if (depth > 4) return undefined;
  if (typeof v === "number" || typeof v === "boolean" || v === null) return v;
  if (typeof v === "string") return TOKEN.test(v) ? v : undefined;
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => clickBody(x, depth + 1)).filter((x) => x !== undefined);
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (WORDS.has(k.toLowerCase())) continue;
      const c = clickBody(x, depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Paths that do something outside the studio when only fetched (vendor sign-in starts, signed email links). Not served in a demo. */
const NOT_IN_DEMO = /^\/(api\/auth|api\/oauth|skip|sent|go|originals)(\/|$)/;

/**
 * The first gate of a demo request. A Response ends it (404 for what does not exist here, "ok" for a write that is
 * dropped); a Request carries on to the app (the same request, or a click with its body cleaned). Never throws on bad input.
 */
export async function demoGate(req: Request): Promise<Request | Response> {
  const path = new URL(req.url).pathname;
  if (NOT_IN_DEMO.test(path)) return Response.json({ error: "Not found." }, { status: 404 });
  if (SAFE_METHODS.has(req.method)) return req;
  const click = CLICKS.some(([m, re]) => m === req.method && re.test(path));
  if (!path.startsWith("/api/") || !click) return Response.json({ ok: true, demo: true, note: "This is a sample studio: nothing you type is saved." });
  let parsed: unknown = {};
  try {
    parsed = await req.json();
  } catch {
    parsed = {};
  }
  const cleaned = clickBody(parsed);
  const headers = new Headers(req.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  return new Request(req.url, { method: req.method, headers, body: JSON.stringify(cleaned ?? {}) });
}

/** The sample studio is for people with the link, not for search: every answer says so (page meta says it too). */
export function noindex(res: Response): Response {
  const out = new Response(res.body, res);
  out.headers.set("X-Robots-Tag", "noindex, nofollow");
  return out;
}
