// The host's own OpenRouter, Resend, Firecrawl and Hunter, for a host-accounts studio ONLY (owner
// decisions 7 Oct 2026, README "A host-run studio: whose account runs what"; Porch & Party Studio (slug sample1)
// joined on the owner's word 22 Oct 2026 for email and AI writing only). Hadiyah's studio runs AI
// writing, studio email, web research and brand contacts on the host's personal accounts when she
// has not pasted her own on Setup; a client studio
// (Sample 2/3) never reads these Worker secrets, even if someone sets them on its Worker. A
// host-accounts studio reads only the ones its registry entry names (var HOST_KEYS, from
// studios/<slug>.json hostKeys; the exact list per studio is pinned by validator host-keys-host-only).
//
// The ONE place that reads OPENROUTER_API_KEY, FIRECRAWL_API_KEY, HUNTER_API_KEY and
// STUDIO_EMAIL_FROM from the Worker env (validator `host-keys-host-only`). hydrate()
// (worker/lib/practice.ts) calls hostBase() first, so for a client studio these names are gone
// before anything else sees the env.
//
// Key order (owner's word 24 Oct 2026, Mercedes): a studio whose registry entry says
// openrouterOrder "host-first" (var OPENROUTER_ORDER) runs AI writing on the host's OpenRouter key
// FIRST and keeps her own pasted key as the BACKUP, tried when the host's is refused or limited
// (worker/services/openrouter.ts, jobs/ai.py + jobs/common.py). Every other studio: her pasted key
// wins, the host's stands in only when she has none.
import type { Env } from "../env";
import { studioReplyTo } from "./mailbox";

/** Worker secrets only a host-accounts studio may carry (scripts/studio.mjs secretPlan refuses them for a client). */
export const HOST_FALLBACK_SECRETS = ["OPENROUTER_API_KEY", "RESEND_API_KEY", "STUDIO_EMAIL_FROM", "FIRECRAWL_API_KEY", "HUNTER_API_KEY"] as const;

/** The pasted-key services (connections rows) the host's key stands in for, and the secret that holds it. */
export const HOST_KEY_SERVICES = { openrouter: "OPENROUTER_API_KEY", firecrawl: "FIRECRAWL_API_KEY", hunter: "HUNTER_API_KEY" } as const;
export type HostKeyService = keyof typeof HOST_KEY_SERVICES;
export const isHostKeyService = (service: string): service is HostKeyService => Object.hasOwn(HOST_KEY_SERVICES, service);

/** The studio kind from its registry entry (var STUDIO_KIND). Anything but "host-accounts" is a client. */
export const hostAccounts = (env: Pick<Env, "STUDIO_KIND">): boolean => env.STUDIO_KIND === "host-accounts";

/** The host fallback secrets this studio may read: none on a client; on host-accounts only those in HOST_KEYS (missing = none, fail closed). */
export function allowedHostKeys(env: Pick<Env, "STUDIO_KIND" | "HOST_KEYS">): Set<string> {
  if (!hostAccounts(env)) return new Set();
  const named = (env.HOST_KEYS ?? "").split(",").map((x) => x.trim());
  return new Set(HOST_FALLBACK_SECRETS.filter((k) => named.includes(k)));
}

/**
 * The env a request starts from, before stored (Setup) keys are laid over it. Pure.
 *  - client studio: the host fallback secrets are removed, whatever the Worker holds.
 *  - host-accounts studio: the host's Resend sends from STUDIO_EMAIL_FROM. Replies go to the studio's
 *    own owner (OWNER_EMAIL), never the host developer, except Porch & Party, which she runs
 *    (owner's rulings 1 and 2 Nov 2026, worker/lib/mailbox.ts studioReplyTo).
 */
export function hostBase(env: Env): Env {
  const out: Env = { ...env };
  const allowed = allowedHostKeys(env);
  for (const k of HOST_FALLBACK_SECRETS) if (!allowed.has(k)) delete (out as unknown as Record<string, unknown>)[k];
  if (!hostAccounts(env)) {
    delete out.RESEND_REPLY_TO;
    // 302's platform key stands in for the OpenRouter key a client has not pasted (hydrate lays hers over it).
    const platform = platformKeyFor(env);
    if (platform) out.OPENROUTER_API_KEY = platform;
    // 302 runs a client's cut jobs on its own repository (secret PLATFORM_JOB_REPO, scripts/studio.mjs secretPlan);
    // a repo she sets on Setup is laid over it by hydrate. Never on the demo, which dispatches nothing.
    const jobRepo = (env.PLATFORM_JOB_REPO ?? "").trim();
    if (jobRepo && !out.GITHUB_REPO && env.DEMO_MODE !== "1") out.GITHUB_REPO = jobRepo;
    return out;
  }
  if (out.RESEND_API_KEY) {
    if (out.STUDIO_EMAIL_FROM && !out.RESEND_FROM) out.RESEND_FROM = out.STUDIO_EMAIL_FROM;
    const replyTo = studioReplyTo(out);
    if (replyTo) out.RESEND_REPLY_TO = replyTo;
    else delete out.RESEND_REPLY_TO;
  }
  return out;
}

/**
 * 302's own OpenRouter key, for a CLIENT studio's AI when its client pasted none (owner's word 22 Dec 2026:
 * "the cheapest most capable model to do the work"). One shared secret (scripts/studio.mjs secretPlan,
 * a 0600 file like PLATFORM_RESEND). Never on the demo (it has no secret at all and uses free models only)
 * and never on a host-accounts studio (those have their own host key above).
 */
export function platformKeyFor(env: Pick<Env, "STUDIO_KIND" | "DEMO_MODE" | "PLATFORM_OPENROUTER_API_KEY">): string | null {
  if (hostAccounts(env) || env.DEMO_MODE === "1") return null;
  return (env.PLATFORM_OPENROUTER_API_KEY ?? "").trim() || null;
}

/** True when this exact key is 302's platform key (so the call may ask a paid model). A pasted key never is. */
export const isPlatformKey = (env: Pick<Env, "STUDIO_KIND" | "DEMO_MODE" | "PLATFORM_OPENROUTER_API_KEY">, key: string | null | undefined): boolean => !!key && key === platformKeyFor(env);

/** The host's key for a service when none is stored on Setup: host-accounts studios, else (OpenRouter only) 302's platform key on a client, else null. */
export function hostKeyFor(env: Pick<Env, "STUDIO_KIND" | "DEMO_MODE" | "HOST_KEYS" | "OPENROUTER_API_KEY" | "FIRECRAWL_API_KEY" | "HUNTER_API_KEY" | "PLATFORM_OPENROUTER_API_KEY">, service: string): string | null {
  if (service === "openrouter" && !hostAccounts(env)) return platformKeyFor(env);
  if (!hostAccounts(env) || !isHostKeyService(service)) return null;
  const name = HOST_KEY_SERVICES[service];
  if (!allowedHostKeys(env).has(name)) return null;
  return env[name] || null;
}

/**
 * True when the host's key goes first and her pasted key is the backup: OpenRouter only, a
 * host-accounts studio whose registry says openrouterOrder "host-first", and the host key is
 * allowed (HOST_KEYS) and set. Anything else keeps the default: a pasted key wins.
 */
export function hostFirst(env: Pick<Env, "STUDIO_KIND" | "DEMO_MODE" | "HOST_KEYS" | "OPENROUTER_API_KEY" | "FIRECRAWL_API_KEY" | "HUNTER_API_KEY" | "OPENROUTER_ORDER" | "PLATFORM_OPENROUTER_API_KEY">, service: string): boolean {
  return service === "openrouter" && hostAccounts(env) && env.OPENROUTER_ORDER === "host-first" && !!hostKeyFor(env, service);
}
