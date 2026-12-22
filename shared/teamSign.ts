// my302studio.com/team/studios talks to each studio with a request signed by the shared TEAM_ADMIN_KEY:
// HMAC-SHA256 over the method, the path with its query, and an expiry at most 5 minutes ahead. A studio
// with no key answers 404 on every team route, so an unlinked studio is exactly as closed as before.
export const TEAM_SIG_MAX_MS = 5 * 60_000;

async function hmacHex(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const line = (method: string, pathAndQuery: string, exp: string) => `${method.toUpperCase()}\n${pathAndQuery}\n${exp}`;

/** Headers for one signed team request. */
export async function teamSign(key: string, method: string, pathAndQuery: string, now = Date.now()): Promise<Record<string, string>> {
  const exp = String(now + 2 * 60_000);
  return { "X-Team-Exp": exp, "X-Team-Sig": await hmacHex(key, line(method, pathAndQuery, exp)) };
}

/** True only for a key of real length, an unexpired expiry no more than 5 minutes out, and a matching signature. */
export async function teamVerify(key: string | undefined, method: string, pathAndQuery: string, exp: string | null, sig: string | null, now = Date.now()): Promise<boolean> {
  if (!key || key.length < 32 || !exp || !sig || !/^\d{10,16}$/.test(exp) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  const e = Number(exp);
  if (e < now || e > now + TEAM_SIG_MAX_MS) return false;
  const want = await hmacHex(key, line(method, pathAndQuery, exp));
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}
