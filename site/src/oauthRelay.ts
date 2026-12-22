// The one Google return address for every 302 studio: https://my302studio.com/api/oauth/google/callback.
// The studio puts its host label first in the state ("<label>~<random>", worker/lib/googleReturn.ts);
// this forwards Google's answer, query unchanged, to that studio's own callback, which checks the
// state against its cookie and trades the code itself. Only <label>.my302studio.com is ever a target.
export const RELAY_PATH = "/api/oauth/google/callback";
const LABEL = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)~[a-z0-9_]{8,}$/;
const RESERVED = new Set(["www"]);

export function relayGoogle(url: URL): Response {
  const m = LABEL.exec(url.searchParams.get("state") ?? "");
  if (!m || RESERVED.has(m[1])) {
    return new Response("This sign-in link is not for a 302 studio. Go back to your studio and tap Connect YouTube again.", {
      status: 400,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
  }
  const to = new URL(`https://${m[1]}.my302studio.com${RELAY_PATH}`);
  to.search = url.search;
  return new Response(null, { status: 302, headers: { location: to.toString(), "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}
