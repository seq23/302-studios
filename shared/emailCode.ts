// The email one-time code: ONE module for every login in this repo (the studio Worker's
// /api/auth and the my302studio.com team login). Mint, verify and limit live here and nowhere else.
// Rules (section 13, "no passwords"): 6 digits, 10 minutes, 5 checks per code (taken atomically
// BEFORE the compare), 20 checks per connection per 15 minutes, 5 codes per email per 15 minutes.
// Pure functions over a D1-shaped handle: no framework, no Worker globals beyond Web Crypto, so
// both Workers (and unit tests over SQLite) import it. A store that fails is a refusal, never a pass.

export const CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_ATTEMPTS = 5;
export const CODES_PER_EMAIL = 5;
export const EMAIL_WINDOW_MS = 15 * 60 * 1000;
// Per connection (cf-connecting-ip, set by Cloudflare and not forgeable by the caller).
export const VERIFY_PER_IP = 20;
export const LIMIT_WINDOW_S = 15 * 60;

/** The only tables a code may live in (never built from input). Same columns in both. */
export type CodeTable = "login_codes" | "team_codes";
const TABLES: readonly string[] = ["login_codes", "team_codes"];

interface Stmt {
  bind(...args: unknown[]): Stmt;
  first<T = unknown>(): Promise<T | null>;
  run(): Promise<unknown>;
}
export interface CodeDb {
  prepare(sql: string): Stmt;
}

function table(t: string): CodeTable {
  if (!TABLES.includes(t)) throw new Error("emailCode: unknown code table");
  return t as CodeTable;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function sixDigits(): string {
  const n = new Uint32Array(1);
  crypto.getRandomValues(n);
  return String(n[0] % 1_000_000).padStart(6, "0");
}

function newCodeId(): string {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return "otp" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** True only for a loopback host. A deployed host name is never local, whatever its env says. */
export function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "127.0.0.1" || h === "::1";
}

/**
 * The `dev_code` field of a login answer: the code itself, ONLY when fake services are on AND the
 * request came to localhost. On any deployed host (even one running fakes, like a sample) it is
 * absent, so a fake-services Worker can never hand a login code to a stranger.
 */
export function devCodeField(fake: boolean, requestUrl: string, code: string): { dev_code?: string } {
  let host = "";
  try {
    host = new URL(requestUrl).hostname;
  } catch {
    return {};
  }
  return fake && isLocalHost(host) ? { dev_code: code } : {};
}

/**
 * One more call from this connection on this route, counted in ONE statement (so parallel calls
 * cannot all read "under the limit"): true while within `max` for the current window. A store that
 * fails is a refusal (false), never a free pass. `nowS` is injectable for tests.
 */
export async function underIpLimit(db: CodeDb, route: string, ip: string | null | undefined, max: number, nowS = Math.floor(Date.now() / 1000), onError?: (e: unknown) => void): Promise<boolean> {
  const window = nowS - (nowS % LIMIT_WINDOW_S);
  try {
    const row = await db
      .prepare(
        `INSERT INTO auth_limits (key, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT (key) DO UPDATE SET count = CASE WHEN auth_limits.window_start = excluded.window_start THEN auth_limits.count + 1 ELSE 1 END,
         window_start = excluded.window_start
       RETURNING count`,
      )
      .bind(`${route}:${await sha256Hex(`ip:${ip || "no-ip"}`)}`, window)
      .first<{ count: number }>();
    return !!row && row.count <= max;
  } catch (e) {
    onError?.(e);
    return false;
  }
}

export type MintResult = { ok: true; code: string } | { ok: false; reason: "too_many" };

/** Mint and store a code (only its hash is kept). Refuses past 5 codes per email in 15 minutes. */
export async function mintCode(db: CodeDb, t: CodeTable, email: string): Promise<MintResult> {
  const tbl = table(t);
  const recent = await db
    .prepare(`SELECT COUNT(*) AS n FROM ${tbl} WHERE email = ? AND created_at > ?`)
    .bind(email, new Date(Date.now() - EMAIL_WINDOW_MS).toISOString())
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= CODES_PER_EMAIL) return { ok: false, reason: "too_many" };
  const code = sixDigits();
  await db
    .prepare(`INSERT INTO ${tbl} (id, email, code_hash, expires_at) VALUES (?, ?, ?, ?)`)
    .bind(newCodeId(), email, await sha256Hex(`${email}:${code}`), new Date(Date.now() + CODE_TTL_MS).toISOString())
    .run();
  return { ok: true, code };
}

export type CheckResult = { ok: true; id: string } | { ok: false; status: 401 | 429; message: string };

/**
 * Check a code against the newest one for this email. The try is taken BEFORE the compare, in one
 * statement: at most MAX_ATTEMPTS checks of a code ever happen, however many calls arrive at once.
 * On a match the caller decides the person may log in, then calls consumeCode (used once).
 */
export async function checkCode(db: CodeDb, t: CodeTable, email: string, code: string): Promise<CheckResult> {
  const tbl = table(t);
  const row = await db
    .prepare(`SELECT id, code_hash, expires_at, used_at FROM ${tbl} WHERE email = ? ORDER BY created_at DESC LIMIT 1`)
    .bind(email)
    .first<{ id: string; code_hash: string; expires_at: string; used_at: string | null }>();
  if (!row || row.used_at || row.expires_at < new Date().toISOString()) return { ok: false, status: 401, message: "That code has expired. Request a new one." };
  const taken = await db
    .prepare(`UPDATE ${tbl} SET attempts = attempts + 1 WHERE id = ? AND attempts < ? AND used_at IS NULL RETURNING attempts`)
    .bind(row.id, MAX_ATTEMPTS)
    .first<{ attempts: number }>();
  if (!taken) return { ok: false, status: 429, message: "Too many tries. Request a new code." };
  if (row.code_hash !== (await sha256Hex(`${email}:${code}`))) return { ok: false, status: 401, message: "That code does not match. Check the email and try again." };
  return { ok: true, id: row.id };
}

/** Used once: only the call that marks the code gets the session. */
export async function consumeCode(db: CodeDb, t: CodeTable, id: string): Promise<boolean> {
  const tbl = table(t);
  const used = await db.prepare(`UPDATE ${tbl} SET used_at = ? WHERE id = ? AND used_at IS NULL RETURNING id`).bind(new Date().toISOString(), id).first<{ id: string }>();
  return !!used;
}

// ---- Signed session cookie (the same for both logins): value = `${sessionId}.${hmac}`, so a forged id
// fails before any database read.

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function hmacHex(secret: string, message: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signSession(secret: string, sessionId: string): Promise<string> {
  return `${sessionId}.${await hmacHex(secret, sessionId)}`;
}

export async function verifySessionCookie(secret: string, cookie: string | undefined): Promise<string | null> {
  if (!cookie) return null;
  const idx = cookie.lastIndexOf(".");
  if (idx <= 0) return null;
  const id = cookie.slice(0, idx);
  const sig = cookie.slice(idx + 1);
  return timingSafeEqual(await hmacHex(secret, id), sig) ? id : null;
}
