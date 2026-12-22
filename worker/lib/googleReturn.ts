// One Google return address for every 302 studio (gap: "YouTube sign-in"). Google only sends a
// sign-in back to an address listed on the Google app, so a studio on <label>.my302studio.com sends
// Google to OAUTH_RETURN_BASE (https://my302studio.com) instead of its own address; the state starts
// with the studio's host label, and the site worker (site/src/oauthRelay.ts) forwards the answer to
// https://<label>.my302studio.com/api/oauth/google/callback unchanged. The studio still checks the
// state against its own cookie and trades the code with the same return address, so the relay sees a
// one-time code it cannot use (no client secret). Unset (host studios, local dev): the studio's own address.
import type { Env } from "../env";

type G = Pick<Env, "PUBLIC_BASE_URL" | "OAUTH_RETURN_BASE">;
const trim = (u: string) => u.replace(/\/$/, "");

export const googleRedirectUri = (env: G): string => `${trim(env.OAUTH_RETURN_BASE || env.PUBLIC_BASE_URL)}/api/oauth/google/callback`;

/** The OAuth state: the studio's host label first when the sign-in goes through the relay. */
export function googleState(env: G, random: string): string {
  if (!env.OAUTH_RETURN_BASE) return random;
  const label = new URL(env.PUBLIC_BASE_URL).hostname.split(".")[0];
  return `${label}~${random}`;
}
