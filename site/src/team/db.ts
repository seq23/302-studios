// Team data: members, sessions, audit. Every change is ONE batch (change + its audit row, and the
// session delete on removal), so there is never a change without its audit line or the reverse.
import { isTestIdentity, TEST_TTL_MS } from "../../../shared/testIdentity";
import { sha256Hex } from "../../../shared/emailCode";

export type Role = "owner" | "member";
export const TEAM_CAP = 25;
export const SESSION_DAYS = 14;
export const KEEP_REMOVED_DAYS = 365;

export interface Member {
  email: string;
  role: Role;
  added_by: string;
  added_at: string;
}
export interface AuditRow {
  at: string;
  actor: string;
  action: string;
  target: string;
  old_role: string | null;
  new_role: string | null;
}

const EMAIL_RE = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]+$/;
export function cleanEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  return e.length <= 254 && EMAIL_RE.test(e) ? e : null;
}

/** TEAM_SEED: a comma list. Anything that is not an email is dropped. */
export function parseSeed(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const part of (raw ?? "").split(",")) {
    const e = cleanEmail(part);
    if (e && !out.includes(e)) out.push(e);
  }
  return out;
}

const changes = (r: unknown): number => (r as { meta?: { changes?: number } })?.meta?.changes ?? 0;
const AUDIT = "INSERT INTO team_audit (actor, action, target, old_role, new_role) SELECT ?, ?, ?, ?, ? WHERE changes() > 0";

/**
 * First owners from the TEAM_SEED secret, inserted ONLY while the team table is empty. Once anyone
 * has ever been a member (removed rows stay), a redeploy never re-adds or overwrites anybody.
 */
export async function ensureSeed(db: D1Database, seedRaw: string | undefined): Promise<void> {
  const seed = parseSeed(seedRaw);
  if (!seed.length) return;
  const n = await db.prepare("SELECT COUNT(*) AS n FROM team_members").first<{ n: number }>();
  if ((n?.n ?? 1) > 0) return;
  const stmts: D1PreparedStatement[] = [];
  for (const e of seed) {
    stmts.push(db.prepare("INSERT OR IGNORE INTO team_members (email, role, added_by) VALUES (?, 'owner', 'seed')").bind(e));
    stmts.push(db.prepare(AUDIT).bind("seed", "seed", e, null, "owner"));
  }
  await db.batch(stmts);
}

export async function activeMember(db: D1Database, email: string): Promise<{ email: string; role: Role } | null> {
  return db.prepare("SELECT email, role FROM team_members WHERE email = ? AND removed_at IS NULL").bind(email).first<{ email: string; role: Role }>();
}

export async function listMembers(db: D1Database): Promise<Member[]> {
  const r = await db.prepare("SELECT email, role, added_by, added_at FROM team_members WHERE removed_at IS NULL ORDER BY role = 'owner' DESC, added_at, email").all<Member>();
  return r.results ?? [];
}

export async function recentAudit(db: D1Database, n = 20): Promise<AuditRow[]> {
  const r = await db.prepare("SELECT at, actor, action, target, old_role, new_role FROM team_audit ORDER BY id DESC LIMIT ?").bind(n).all<AuditRow>();
  return r.results ?? [];
}

export type AddResult = "added" | "exists" | "full";
export async function addMember(db: D1Database, actor: string, email: string, role: Role): Promise<AddResult> {
  // Refused (changes 0, no audit row) when the team already has TEAM_CAP active members, or this
  // address is already active. A removed address is brought back (removed_at cleared), never duplicated.
  const res = await db.batch([
    db
      .prepare(
        `INSERT INTO team_members (email, role, added_by) SELECT ?, ?, ?
         WHERE (SELECT COUNT(*) FROM team_members WHERE removed_at IS NULL) < ${TEAM_CAP}
         ON CONFLICT (email) DO UPDATE SET role = excluded.role, added_by = excluded.added_by,
           added_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), removed_at = NULL, removed_by = NULL
         WHERE team_members.removed_at IS NOT NULL`,
      )
      .bind(email, role, actor),
    db.prepare(AUDIT).bind(actor, "add", email, null, role),
  ]);
  if (changes(res[0]) > 0) return "added";
  return (await activeMember(db, email)) ? "exists" : "full";
}

export type ChangeResult = "done" | "last_owner" | "missing" | "same";
export async function setRole(db: D1Database, actor: string, email: string, role: Role): Promise<ChangeResult> {
  const cur = await activeMember(db, email);
  if (!cur) return "missing";
  if (cur.role === role) return "same";
  const res = await db.batch([
    db
      .prepare(
        `UPDATE team_members SET role = ? WHERE email = ? AND removed_at IS NULL AND role = ?
         AND (? = 'owner' OR role != 'owner' OR (SELECT COUNT(*) FROM team_members WHERE role = 'owner' AND removed_at IS NULL AND email != ? AND email NOT LIKE '%+test-%@%') >= 1)`,
      )
      .bind(role, email, cur.role, role, email),
    db.prepare(AUDIT).bind(actor, "role", email, cur.role, role),
  ]).catch(() => null);
  if (res && changes(res[0]) > 0) return "done";
  const now = await activeMember(db, email);
  return now && now.role === cur.role && cur.role === "owner" ? "last_owner" : now ? "same" : "missing";
}

export async function removeMember(db: D1Database, actor: string, email: string): Promise<ChangeResult> {
  const cur = await activeMember(db, email);
  if (!cur) return "missing";
  const res = await db.batch([
    db
      .prepare(
        `UPDATE team_members SET removed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), removed_by = ?
         WHERE email = ? AND removed_at IS NULL
         AND (role != 'owner' OR (SELECT COUNT(*) FROM team_members WHERE role = 'owner' AND removed_at IS NULL AND email != ? AND email NOT LIKE '%+test-%@%') >= 1)`,
      )
      .bind(actor, email, email),
    db.prepare(AUDIT).bind(actor, "remove", email, cur.role, null),
    db.prepare("DELETE FROM team_sessions WHERE email = ? AND EXISTS (SELECT 1 FROM team_members WHERE email = ? AND removed_at IS NOT NULL)").bind(email, email),
  ]).catch(() => null);
  if (res && changes(res[0]) > 0) return "done";
  const now = await activeMember(db, email);
  return now ? (now.role === "owner" ? "last_owner" : "same") : "missing";
}

// ---- sessions (only a SHA-256 of the id is stored) ----

const sessionKey = (id: string) => sha256Hex(`team-session:${id}`);

export async function createSession(db: D1Database, email: string, testInbox?: string): Promise<string> {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  const id = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  // A TEST identity (a form proof) never holds a session longer than a proof takes.
  const expires = new Date(Date.now() + (isTestIdentity(email, testInbox) ? TEST_TTL_MS : SESSION_DAYS * 86_400_000)).toISOString();
  await db.batch([
    db.prepare("INSERT INTO team_sessions (id_hash, email, expires_at) VALUES (?, ?, ?)").bind(await sessionKey(id), email, expires),
    db.prepare("INSERT INTO team_audit (actor, action, target, old_role, new_role) SELECT ?, 'login', ?, NULL, role FROM team_members WHERE email = ?").bind(email, email, email),
  ]);
  return id;
}

/** The session's member, read fresh every request: a removed member or a demoted owner is seen at once. */
export async function sessionMember(db: D1Database, id: string): Promise<{ email: string; role: Role } | null> {
  return db
    .prepare("SELECT m.email AS email, m.role AS role FROM team_sessions s JOIN team_members m ON m.email = s.email WHERE s.id_hash = ? AND s.expires_at > ? AND m.removed_at IS NULL")
    .bind(await sessionKey(id), new Date().toISOString())
    .first<{ email: string; role: Role }>();
}

export async function endSession(db: D1Database, id: string): Promise<void> {
  const key = await sessionKey(id);
  await db.prepare("DELETE FROM team_sessions WHERE id_hash = ?").bind(key).run();
  await db.prepare("DELETE FROM team_test_sessions WHERE id_hash = ?").bind(key).run();
}

/** A form proof's own session (testHarness.ts): no roster row, gone in TEST_TTL_MS. */
export async function createTestSession(db: D1Database, email: string, role: Role, now = Date.now()): Promise<{ id: string; expiresAt: string }> {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  const id = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  const expiresAt = new Date(now + TEST_TTL_MS).toISOString();
  await db.batch([
    db.prepare("DELETE FROM team_test_sessions WHERE expires_at <= ?").bind(new Date(now).toISOString()),
    db.prepare("INSERT INTO team_test_sessions (id_hash, email, role, expires_at) VALUES (?, ?, ?, ?)").bind(await sessionKey(id), email, role, expiresAt),
  ]);
  return { id, expiresAt };
}

// ---- the one-time link to a TEST session (testHarness.ts). Its hash never works as a session id (other prefix). ----
const linkKey = (token: string) => sha256Hex(`team-start-link:${token}`);

export async function createStartLink(db: D1Database, email: string, role: Role, now = Date.now()): Promise<{ token: string; expiresAt: string }> {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  const token = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  const expiresAt = new Date(now + TEST_TTL_MS).toISOString();
  await db.prepare("INSERT INTO team_test_sessions (id_hash, email, role, expires_at) VALUES (?, ?, ?, ?)").bind(await linkKey(token), email, role, expiresAt).run();
  return { token, expiresAt };
}

/** Spends the link: the same statement reads and removes it, so a second open gets nothing. */
export async function takeStartLink(db: D1Database, token: string): Promise<{ email: string; role: Role } | null> {
  return db
    .prepare("DELETE FROM team_test_sessions WHERE id_hash = ? AND expires_at > ? RETURNING email, role")
    .bind(await linkKey(token), new Date().toISOString())
    .first<{ email: string; role: Role }>();
}

export async function testSessionMember(db: D1Database, id: string): Promise<{ email: string; role: Role } | null> {
  return db
    .prepare("SELECT email, role FROM team_test_sessions WHERE id_hash = ? AND expires_at > ?")
    .bind(await sessionKey(id), new Date().toISOString())
    .first<{ email: string; role: Role }>();
}

/** Housekeeping after a login: removed members and their audit lines go 12 months after removal; old codes, sessions and limits go too. */
export async function purge(db: D1Database): Promise<void> {
  const cut = new Date(Date.now() - KEEP_REMOVED_DAYS * 86_400_000).toISOString();
  await db.batch([
    db.prepare("DELETE FROM team_audit WHERE target IN (SELECT email FROM team_members WHERE removed_at IS NOT NULL AND removed_at < ?)").bind(cut),
    db.prepare("DELETE FROM team_members WHERE removed_at IS NOT NULL AND removed_at < ?").bind(cut),
    db.prepare("DELETE FROM team_codes WHERE expires_at < ?").bind(new Date(Date.now() - 86_400_000).toISOString()),
    db.prepare("DELETE FROM team_sessions WHERE expires_at < ?").bind(new Date().toISOString()),
    db.prepare("DELETE FROM auth_limits WHERE window_start < ?").bind(Math.floor(Date.now() / 1000) - 86_400),
  ]);
}
