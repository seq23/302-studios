// my302studio.com: static files, www and http -> https bare domain, and the team area at /team (login-gated).
// The public pages collect no data; only /team touches D1.
import { handleTeam } from "./team/app";
import { RELAY_PATH, relayGoogle } from "./oauthRelay";
const GSC_FILE = "/google692fc648b3ad5b17.html";
import { handleRegistry, REGISTRY_BASE, type HandoverEnv } from "./team/handover";
import plan from "../../docs/302/PLAN.md";
import costs from "../../docs/302/COSTS-AND-SIGNUPS.md";

interface Env extends HandoverEnv {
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
    return env.ASSETS.fetch(request);
  },
};
