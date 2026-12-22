// Small WebCrypto helpers. No secret ever leaves this file in plain text except to
// the caller that needs it to talk to a vendor.

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s);
}

export function unb64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// The one sha256Hex lives with the shared email-code module (the team login uses it too).
// Hashing, HMAC and the signed session cookie live in the shared login module (the team login uses them too).
import { hmacHex, timingSafeEqual } from "@shared/emailCode";
export { sha256Hex, hmacHex, timingSafeEqual, signSession, verifySessionCookie } from "@shared/emailCode";

/**
 * Signed job messages (Worker ⇄ GitHub Actions), section 13: shared secret, time-limited.
 * Signature = HMAC(secret, `${timestamp}.${body}`), valid for 10 minutes.
 */
export async function signJobMessage(secret: string, body: string, timestamp = Math.floor(Date.now() / 1000)) {
  return { timestamp, signature: await hmacHex(secret, `${timestamp}.${body}`) };
}

export async function verifyJobMessage(
  secret: string,
  body: string,
  timestamp: string | null,
  signature: string | null,
  maxAgeS = 600,
): Promise<boolean> {
  if (!timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - ts) > maxAgeS) return false;
  const expected = await hmacHex(secret, `${ts}.${body}`);
  return timingSafeEqual(expected, signature);
}

// --- AES-GCM for connection keys at rest (section 4b: "stored encrypted in her Cloudflare account")

async function aesKey(secretB64: string): Promise<CryptoKey> {
  const raw = unb64(secretB64);
  if (raw.byteLength !== 32) throw new Error("SECRETS_KEY must be 32 bytes, base64-encoded");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(secretB64: string, plain: string): Promise<string> {
  const key = await aesKey(secretB64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(plain));
  return `${b64(iv)}.${b64(ct)}`;
}

export async function decryptSecret(secretB64: string, packed: string): Promise<string> {
  const [ivB64, ctB64] = packed.split(".");
  if (!ivB64 || !ctB64) throw new Error("malformed ciphertext");
  const key = await aesKey(secretB64);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(ivB64) }, key, unb64(ctB64));
  return dec.decode(pt);
}
