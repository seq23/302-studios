// my302studio.com: static files, www and http -> https bare domain, and the team area at /team (login-gated).
// The public pages collect no data; only /team touches D1.
import { handleTeam } from "./team/app";
import { RELAY_PATH, relayGoogle } from "./oauthRelay";
import type { TeamEnv } from "./team/mail";
import plan from "../../docs/302/PLAN.md";
import costs from "../../docs/302/COSTS-AND-SIGNUPS.md";

interface Env extends TeamEnv {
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
    if (url.pathname === "/team" || url.pathname.startsWith("/team/")) return handleTeam(request, env, { plan, costs });
    return env.ASSETS.fetch(request);
  },
};
