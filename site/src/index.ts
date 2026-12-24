// my302studio.com: static files, www and http -> https bare domain, and the team area at /team (login-gated).
// The public pages collect no data, except /start (the sign-up, or the waitlist email while it is closed) and the Stripe
// webhook; those and /team are the only paths that touch D1. A daily cron sends the day-7 and day-12 trial reminders.
import { handleTeam } from "./team/app";
import { handleTrial, runReminders } from "./trial/app";
import { realDeps, type TrialEnv } from "./trial/stripe";
import { handleCheckoutHealth, HEALTH_PATH } from "./trial/health";
import { retryStudios } from "./trial/studio";
import { retryCancelled } from "./trial/cancel";
import { testerCodes } from "./team/testerCode";
import { RELAY_PATH, relayGoogle } from "./oauthRelay";
const GSC_FILE = "/google692fc648b3ad5b17.html";
import { handleRegistry, REGISTRY_BASE, type HandoverEnv } from "./team/handover";
import plan from "../../docs/302/PLAN.md";
import costs from "../../docs/302/COSTS-AND-SIGNUPS.md";

interface Env extends HandoverEnv, TrialEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (!local && (url.hostname === "www.my302studio.com" || url.protocol === "http:")) {
      url.hostname = "my302studio.com";
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === RELAY_PATH) return relayGoogle(url);
    // Google Search Console reads its check file at the .html address and fails on the assets' pretty-URL redirect.
    if (url.pathname === GSC_FILE) return new Response(`google-site-verification: ${GSC_FILE.slice(1)}`, { headers: { "content-type": "text/html; charset=utf-8" } });
    if (url.pathname === REGISTRY_BASE || url.pathname.startsWith(`${REGISTRY_BASE}/`)) return handleRegistry(request, env);
    if (url.pathname === "/team" || url.pathname.startsWith("/team/")) return handleTeam(request, env, { plan, costs });
    if (url.pathname === "/api/stripe/webhook" || url.pathname === "/start" || url.pathname.startsWith("/start/")) return handleTrial(request, env);
    // Behind a bearer key; opens and at once expires a Checkout Session for the post-deploy check (trial/health.ts).
    if (url.pathname === HEALTH_PATH) return handleCheckoutHealth(request, env);
    return env.ASSETS.fetch(request);
  },
  // Daily (wrangler.jsonc triggers.crons): the trial reminders, studios not yet built, tester codes not yet made.
  async scheduled(_event: unknown, env: Env): Promise<void> {
    const r = await runReminders(env);
    console.log("trial.reminders", r.sent, r.failed);
    // Codes first, so a tester whose studio is invited by this run already has one.
    const c = await testerCodes(env, realDeps);
    console.log("tester.codes", c.made, c.failed);
    const s = await retryStudios(env, realDeps);
    console.log("trial.studios", s.tried, s.failed);
    const x = await retryCancelled(env, realDeps);
    console.log("trial.cancelled", x.tried, x.failed);
  },
};
