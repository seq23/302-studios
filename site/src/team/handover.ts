// Hand over a new client studio (/team/new). The client's name, email and logo live ONLY in the team D1.
// The public repo never holds them: a deploy reads them back through a signed private registry
// (GET /api/team/registry, signed with TEAM_ADMIN_KEY) and the setup job reports progress through signed posts.
// Nothing here deletes anything.
import { teamVerify } from "../../../shared/teamSign";
import { cleanEmail } from "./db";
import { testerCode } from "./testerCode";
import { signupsOpen, type Deps, type TrialEnv } from "../trial/stripe";
import { inviteMail } from "./inviteMail";
import { sendTeamMail, type TeamEnv } from "./mail";
import { STUDIOS, type Fetcher, type StudioEntry } from "./studios";

export const LOGO_MAX = 2 * 1024 * 1024;
const FORM_OVERHEAD = 64 * 1024;
const CHUNK = 128 * 1024;
export const REPO = "seq23/302-studios";
export const WORKFLOW = "provision-studio.yml";
export const REDEPLOY_WORKFLOW = "redeploy-studio.yml";
export const STALE_MINUTES = 45;
const HOST_SUFFIX = ".my302studio.com";

export type Status = "creating" | "live" | "invited" | "failed";
export interface Handover {
  slug: string;
  name: string;
  status: Status;
  step: string;
  stop: string | null;
  /** The failed step's last error line (the public Actions log prints the same line); null when none came. */
  stop_cause: string | null;
  /** The Actions run that stopped, so "Try again" can be read first. */
  stop_run_url: string | null;
  d1_id: string | null;
  logo_type: LogoKind | null;
  brand_accent: string | null;
  /** Founding tester: the last free day (YYYY-MM-DD, a plain calendar day). null = an ordinary studio. */
  tester_free_until: string | null;
  /** Their own Stripe promotion code; null until Stripe is connected. */
  tester_code: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}
export interface HandoverEnv extends TeamEnv {
  /** GitHub key that can start workflows on the 302 repo (Actions only). Unset = "couldn't start", never "live". */
  PROVISION_DISPATCH_TOKEN?: string;
}

export const STEPS: Record<string, string> = {
  queued: "Waiting to start",
  starting: "Starting",
  storage: "Making its storage",
  deploy: "Putting it online",
  secrets: "Setting its keys",
  checking: "Checking it works",
  invite: "Sending the invite",
  ready: "Ready",
};
/** Stops the setup job may report: a fixed list, so no free text from the job ever reaches a page. */
export const STOPS: Record<string, string> = {
  COULD_NOT_START: "Could not start the setup (GitHub did not accept it). Nothing was made. Try again in a minute.",
  NO_START_KEY: "This site cannot start setups yet: its GitHub key is not set. Nothing was made.",
  PREFLIGHT_KEYS: "The setup job is missing a key (the Actions run names it). Nothing was made.",
  REGISTRY_UNREADABLE: "The setup job could not read this studio's details from the site. Nothing was made.",
  STORAGE_FAILED: "Cloudflare would not make the studio's storage.",
  DEPLOY_FAILED: "The studio could not be put online.",
  SECRETS_FAILED: "The studio's keys could not be set.",
  CHECK_FAILED: "The studio went online but failed its check, so it is not marked live.",
  INVITE_NOT_SENT: "The studio is live, but the invite email did not go out. Send it again.",
  UNEXPECTED: "The setup stopped unexpectedly (the Actions run has the reason).",
};
export const STEP_NAMES = Object.keys(STEPS);

// ------------------------------------------------------------------ the form's checks

export type Fail = { ok: false; code: string; message: string; status: number };
const fail = (code: string, message: string, status = 400): Fail => ({ ok: false, code, message, status });

/** The business name: trimmed, one-spaced, 2 to 80 characters, letters/digits and plain punctuation only. */
export function cleanName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const n = v.normalize("NFC").replace(/\s+/g, " ").trim();
  if (n.length < 2 || n.length > 80) return null;
  return /^[\p{L}\p{N}][\p{L}\p{N} .,&'’\-!()+/]*$/u.test(n) ? n : null;
}
/** Two names that read the same (case, spaces, punctuation) are one studio. */
export const nameKey = (n: string): string => n.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export type LogoKind = "png" | "jpeg" | "webp" | "svg";
export const LOGO_MIME: Record<LogoKind, string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp", svg: "image/svg+xml" };

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** What a logo really is, read from its bytes. The browser's file type and name are never trusted. */
export function sniffLogo(b: Uint8Array): { ok: true; kind: LogoKind } | { ok: false; why: string } {
  if (b.length === 0) return { ok: false, why: "empty" };
  if (b.length > LOGO_MAX) return { ok: false, why: "too_big" };
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { ok: true, kind: "png" };
  if (startsWith(b, [0xff, 0xd8, 0xff])) return { ok: true, kind: "jpeg" };
  if (startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WEBP"), 8)) return { ok: true, kind: "webp" };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b).replace(/^\uFEFF/, "");
  } catch {
    return { ok: false, why: "unknown" };
  }
  // An SVG is text that opens (after an optional xml line and comments) with <svg ...>.
  if (!/^\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)) return { ok: false, why: "unknown" };
  // Active or outside-reaching content is refused, never rewritten: a logo needs none of it.
  const refused = /<\s*(script|foreignObject|iframe|object|embed|audio|video|animate|set)\b|<!ENTITY|<!DOCTYPE[^>]*\[|\son[a-z]+\s*=|javascript:|data:text\/html|@import|url\(\s*["']?\s*(https?:|\/\/)|\b(xlink:)?href\s*=\s*["']\s*(?!#|data:image\/)/i;
  if (refused.test(text)) return { ok: false, why: "active_svg" };
  return { ok: true, kind: "svg" };
}

const LOGO_WHY: Record<string, string> = {
  too_big: "That logo is over 2 MB. Use a smaller file.",
  empty: "That logo file is empty. Choose it again, or leave the logo out.",
  unknown: "That file is not a logo we can use. Use an SVG, PNG, JPEG or WebP.",
  active_svg: "That SVG has scripts or outside links in it, so it was refused. Export a plain SVG, or use a PNG.",
};

/** The brand colour: empty = none (the default look); otherwise exactly #rrggbb, any case, never a name, rgb() or 3 digits. */
export function cleanAccent(v: unknown): { ok: true; accent: string | null } | { ok: false } {
  if (v === undefined || v === null) return { ok: true, accent: null };
  if (typeof v !== "string") return { ok: false };
  const t = v.trim().toLowerCase();
  if (t === "") return { ok: true, accent: null };
  return /^#[0-9a-f]{6}$/.test(t) ? { ok: true, accent: t } : { ok: false };
}

/**
 * What the colour fields of a form mean. The pages have no script, so the picker and the code box cannot follow
 * each other: a code typed in the box wins; else the picker counts only when "Use this colour" is ticked; else none.
 */
export function pickAccent(text: unknown, picker: unknown, use: unknown): string {
  if (typeof text === "string" && text.trim() !== "") return text;
  return use === "yes" && typeof picker === "string" ? picker : "";
}

// ------------------------------------------------------------------ founding tester ("free until")

/** A founding tester's free period is three months from hand-over, unless the team picks another day. */
export const TESTER_MONTHS = 3;
const TESTER_MAX_MONTHS = 12;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** Today's calendar day in Central time (the team's day), as YYYY-MM-DD. */
export function todayChicago(at: number = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** A real calendar day written YYYY-MM-DD (never 2027-02-30, never a time), or null. */
export function realDay(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || isoDay(d) !== v ? null : v;
}

/** Add whole months to a day; a month that is too short ends on its last day (31 Dec + 2 months = 28 Feb, not 3 Mar). */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return isoDay(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))));
}

/**
 * The founding-tester fields of a form. Only the exact word "yes" makes a tester (a forged or half-sent flag is "not a
 * tester"). A tester with no date gets three months from today. A date must be a real day, not in the past (unless it is
 * the one already saved) and at most a year away, so a typo can never promise a free year-2207.
 */
export function cleanTester(flag: unknown, dateIn: unknown, today: string, saved: string | null = null): { ok: true; until: string | null } | { ok: false; code: string; message: string } {
  if (flag !== "yes") return { ok: true, until: null };
  const raw = typeof dateIn === "string" ? dateIn.trim() : "";
  if (raw === "") return { ok: true, until: addMonths(today, TESTER_MONTHS) };
  const day = realDay(raw);
  if (!day) return { ok: false, code: "bad_free_until", message: "Pick a real day for 'free until', or leave it empty for three months from today." };
  if (day === saved) return { ok: true, until: day };
  if (day < today) return { ok: false, code: "past_free_until", message: "That 'free until' day has already passed. Pick today or a later day." };
  if (day > addMonths(today, TESTER_MAX_MONTHS)) return { ok: false, code: "far_free_until", message: "That 'free until' day is more than a year away. Founding testers get three months." };
  return { ok: true, until: day };
}

export interface FormInput {
  name: unknown;
  email: unknown;
  requestId: unknown;
  logo: Uint8Array | null;
  accent?: unknown;
  /** The logo-rights tick: counts only when exactly "yes" is posted. */
  logoRights?: unknown;
  /** Founding tester: the ticked box ("yes") and the optional last free day. */
  tester?: unknown;
  freeUntil?: unknown;
  /** Today's day (tests set it); the real clock otherwise. */
  today?: string;
}
export type Checked = { ok: true; name: string; email: string; requestId: string; logo: { bytes: Uint8Array; kind: LogoKind } | null; accent: string | null; testerUntil: string | null } | Fail;

export function checkForm(i: FormInput): Checked {
  const name = cleanName(i.name);
  if (!name) return fail("bad_name", "Type the business name: 2 to 80 letters or numbers (a few marks like & ' - are fine).");
  const email = cleanEmail(i.email);
  if (!email) return fail("bad_email", "Type the owner's full email address, like name@company.com.");
  const requestId = typeof i.requestId === "string" && /^[A-Za-z0-9-]{16,64}$/.test(i.requestId) ? i.requestId : null;
  if (!requestId) return fail("bad_form", "That form is out of date. Open New studio again.");
  const a = cleanAccent(i.accent);
  if (!a.ok) return fail("bad_accent", "The brand colour must be a six-digit code like #1a73e8. Leave it empty to keep the standard colours.");
  const t = cleanTester(i.tester, i.freeUntil, i.today ?? todayChicago());
  if (!t.ok) return fail(t.code, t.message);
  if (!i.logo) return { ok: true, name, email, requestId, logo: null, accent: a.accent, testerUntil: t.until };
  const s = sniffLogo(i.logo);
  if (!s.ok) return fail(`logo_${s.why}`, LOGO_WHY[s.why] ?? LOGO_WHY.unknown, s.why === "too_big" ? 413 : 400);
  // A logo is the client's mark: it goes into their studio only when the sender says they may use it.
  if (i.logoRights !== "yes") return fail("logo_rights", "Tick the box that says the client gave us this logo to use, or leave the logo out.");
  return { ok: true, name, email, requestId, logo: { bytes: i.logo, kind: s.kind }, accent: a.accent, testerUntil: t.until };
}

/** Read the posted form without trusting its size, its file type or its file name. */
export async function readForm(request: Request): Promise<{ ok: true; input: FormInput } | Fail> {
  const len = Number(request.headers.get("content-length") ?? "");
  if (!Number.isFinite(len) || len <= 0) return fail("no_length", "That upload could not be read. Try again.", 411);
  if (len > LOGO_MAX + FORM_OVERHEAD) return fail("logo_too_big", LOGO_WHY.too_big, 413);
  let f: FormData;
  try {
    f = await request.formData();
  } catch {
    return fail("bad_form", "That form could not be read. Try again.");
  }
  const file = f.get("logo");
  let logo: Uint8Array | null = null;
  if (file && typeof file !== "string" && file.size > 0) {
    logo = new Uint8Array(await file.arrayBuffer());
    if (logo.length !== file.size) return fail("bad_form", "That upload could not be read. Try again.");
  }
  const s = (k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");
  return { ok: true, input: { name: s("name"), email: s("email"), requestId: s("request_id"), logo, accent: pickAccent(s("accent_text"), s("accent"), s("use_accent")), logoRights: s("logo_rights"), tester: s("founding_tester"), freeUntil: s("free_until") } };
}

// ------------------------------------------------------------------ storage

const COLS = "slug, name, status, step, stop, stop_cause, stop_run_url, d1_id, logo_type, brand_accent, tester_free_until, tester_code, created_by, created_at, updated_at";

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
const unb64 = (t: string): Uint8Array => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));

export async function listHandovers(db: D1Database): Promise<Handover[]> {
  return (await db.prepare(`SELECT ${COLS} FROM team_handovers ORDER BY created_at DESC, slug DESC`).all<Handover>()).results ?? [];
}
export const getHandover = (db: D1Database, slug: string) => db.prepare(`SELECT ${COLS} FROM team_handovers WHERE slug = ?`).bind(slug).first<Handover>();

const slugNum = (s: string) => Number(/^studio(\d+)$/.exec(s)?.[1] ?? 0);
const nextSlug = async (db: D1Database, taken: string[]): Promise<string> => {
  const mine = ((await db.prepare("SELECT slug FROM team_handovers").all<{ slug: string }>()).results ?? []).map((r) => r.slug);
  return `studio${Math.max(0, ...[...mine, ...taken].map(slugNum)) + 1}`;
};

export type Created = { ok: true; slug: string; reused: boolean } | Fail;

/**
 * One studio row and its logo pieces in ONE batch. The same form sent twice (request id) or the same name
 * sent again gives the first studio, never a second one. Public studios' slugs and names are taken too.
 */
export async function createHandover(db: D1Database, c: Extract<Checked, { ok: true }>, actor: string, publicStudios: StudioEntry[] = STUDIOS): Promise<Created> {
  const key = nameKey(c.name);
  const same = await db.prepare("SELECT slug, request_id FROM team_handovers WHERE request_id = ? OR name_key = ?").bind(c.requestId, key).first<{ slug: string; request_id: string }>();
  if (same) return same.request_id === c.requestId ? { ok: true, slug: same.slug, reused: true } : fail("name_taken", "A studio with that name was already handed over. Open it on the Studios page.", 409);
  if (publicStudios.some((s) => nameKey(s.name) === key)) return fail("name_taken", "A studio with that name already exists.", 409);
  for (let attempt = 0; attempt < 3; attempt++) {
    const slug = await nextSlug(db, publicStudios.map((s) => s.slug));
    const stmts = [
      db
        .prepare("INSERT INTO team_handovers (slug, name, name_key, owner_email, request_id, logo_type, logo_bytes, brand_accent, logo_rights_by, logo_rights_at, tester_free_until, status, step, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'creating', 'queued', ?)")
        .bind(slug, c.name, key, c.email, c.requestId, c.logo?.kind ?? null, c.logo?.bytes.length ?? null, c.accent, c.logo ? actor : null, c.logo ? now() : null, c.testerUntil, actor),
    ];
    for (let i = 0; c.logo && i * CHUNK < c.logo.bytes.length; i++) {
      stmts.push(db.prepare("INSERT INTO team_handover_logo (slug, part, data) VALUES (?, ?, ?)").bind(slug, i, b64(c.logo.bytes.subarray(i * CHUNK, (i + 1) * CHUNK))));
    }
    try {
      await db.batch(stmts);
      return { ok: true, slug, reused: false };
    } catch (e) {
      // Lost a race: the same form or name arrived first, or another studio took this number.
      const now = await db.prepare("SELECT slug, request_id FROM team_handovers WHERE request_id = ? OR name_key = ?").bind(c.requestId, key).first<{ slug: string; request_id: string }>();
      if (now) return now.request_id === c.requestId ? { ok: true, slug: now.slug, reused: true } : fail("name_taken", "A studio with that name was already handed over.", 409);
      if (attempt === 2) throw e;
    }
  }
  throw new Error("slug");
}

export async function readLogo(db: D1Database, slug: string): Promise<{ kind: LogoKind; bytes: Uint8Array } | null> {
  const h = await db.prepare("SELECT logo_type, logo_bytes FROM team_handovers WHERE slug = ?").bind(slug).first<{ logo_type: LogoKind | null; logo_bytes: number | null }>();
  if (!h?.logo_type) return null;
  const parts = (await db.prepare("SELECT data FROM team_handover_logo WHERE slug = ? ORDER BY part").bind(slug).all<{ data: string }>()).results ?? [];
  const out = new Uint8Array(parts.reduce((n, p) => n + unb64(p.data).length, 0));
  let at = 0;
  for (const p of parts) {
    const u = unb64(p.data);
    out.set(u, at);
    at += u.length;
  }
  // A logo that does not read back whole is "no logo", never a broken picture.
  return out.length === h.logo_bytes ? { kind: h.logo_type, bytes: out } : null;
}

// ------------------------------------------------------------------ starting the setup job

export type Dispatch = { ok: true } | { ok: false; stop: "NO_START_KEY" | "COULD_NOT_START" };

/** Ask GitHub to run provision-studio.yml for one slug. Only the slug is sent: no name, no email. */
export async function dispatchProvision(env: HandoverEnv, slug: string, f: Fetcher = fetch, workflow: string = WORKFLOW): Promise<Dispatch> {
  if (!env.PROVISION_DISPATCH_TOKEN) return { ok: false, stop: "NO_START_KEY" };
  try {
    const r = await f(`https://api.github.com/repos/${REPO}/actions/workflows/${workflow}/dispatches`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.PROVISION_DISPATCH_TOKEN}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "my302studio-site" },
      body: JSON.stringify({ ref: "main", inputs: { slug } }),
      signal: AbortSignal.timeout(8000),
    });
    return r.status >= 200 && r.status < 300 ? { ok: true } : { ok: false, stop: "COULD_NOT_START" };
  } catch {
    return { ok: false, stop: "COULD_NOT_START" };
  }
}

const now = () => new Date().toISOString();
/** Start (or restart) the job for one studio; a refused start leaves it `failed`, named, with a Retry. */
export async function startSetup(env: HandoverEnv & { DB: D1Database }, slug: string, f: Fetcher = fetch): Promise<Dispatch> {
  const d = await dispatchProvision(env, slug, f);
  if (!d.ok) await env.DB.prepare("UPDATE team_handovers SET status = 'failed', step = 'queued', stop = ?, updated_at = ? WHERE slug = ? AND status = 'creating'").bind(d.stop, now(), slug).run();
  return d;
}

/** Retry: only a failed studio, a live one whose invite did not go, or a setup that stalled. Never an invited one. */
export async function markRetry(db: D1Database, slug: string, at = Date.now()): Promise<boolean> {
  const stale = new Date(at - STALE_MINUTES * 60_000).toISOString();
  const r = await db
    .prepare("UPDATE team_handovers SET status = 'creating', step = 'queued', stop = NULL, updated_at = ? WHERE slug = ? AND (status IN ('failed', 'live') OR (status = 'creating' AND updated_at < ?))")
    .bind(new Date(at).toISOString(), slug, stale)
    .run();
  return ((r as { meta?: { changes?: number } }).meta?.changes ?? 0) > 0;
}
export const isStale = (h: Handover, at = Date.now()) => h.status === "creating" && Date.parse(h.updated_at) < at - STALE_MINUTES * 60_000;

// ------------------------------------------------------------------ the signed side (the setup job and the deploy)

const sha256Hex = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
/** The query a signed POST carries, so the signature covers the exact body (a replay cannot swap it). */
export const bodyQuery = async (body: string) => `?h=${await sha256Hex(body)}`;

const jsonOut = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
export const REGISTRY_BASE = "/api/team/registry";

/** Studio-side template of the invite link: https://<slug>.my302studio.com/#invite=<token>. Nothing else is ever mailed. */
export const inviteLinkOk = (slug: string, link: unknown): link is string => typeof link === "string" && link === link.trim() && new RegExp(`^https://${slug}${HOST_SUFFIX.replace(/\./g, "\\.")}/#invite=[A-Za-z0-9_-]{20,64}$`).test(link);

/** The signed routes under /api/team/registry. Unsigned, expired or altered: 401, nothing read. */
export async function handleRegistry(request: Request, env: HandoverEnv & { DB?: D1Database }, f: Fetcher = fetch): Promise<Response> {
  const url = new URL(request.url);
  const pq = url.pathname + url.search;
  const ok = await teamVerify(env.TEAM_ADMIN_KEY, request.method, pq, request.headers.get("x-team-exp"), request.headers.get("x-team-sig"));
  if (!ok) return jsonOut({ error: "signature" }, 401);
  if (!env.DB) return jsonOut({ error: "not_configured" }, 503);
  const db = env.DB;
  const rest = url.pathname.slice(REGISTRY_BASE.length).replace(/^\/+|\/+$/g, "");
  try {
    if (request.method === "GET" && rest === "") {
      // What a deploy needs to build the studio: name and colour, no email, no logo (the logo has its own signed route).
      const rows = (await db.prepare("SELECT slug, name, status, d1_id, brand_accent FROM team_handovers ORDER BY slug").all<{ slug: string; name: string; status: Status; d1_id: string | null; brand_accent: string | null }>()).results ?? [];
      return jsonOut({ studios: rows });
    }
    const m = /^(studio\d+)\/(logo|status|invite)$/.exec(rest);
    if (!m) return jsonOut({ error: "not_found" }, 404);
    const [, slug, what] = m;
    const h = await getHandover(db, slug);
    if (!h) return jsonOut({ error: "not_found" }, 404);
    if (what === "logo" && request.method === "GET") {
      const l = await readLogo(db, slug);
      return l ? new Response(l.bytes, { headers: { "Content-Type": LOGO_MIME[l.kind], "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } }) : jsonOut({ error: "no_logo" }, 404);
    }
    if (request.method !== "POST") return jsonOut({ error: "method" }, 405);
    // The body must be the one the signature was made for.
    const text = await request.text();
    if (text.length > 4096 || url.search !== (await bodyQuery(text))) return jsonOut({ error: "body" }, 401);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text);
    } catch {
      return jsonOut({ error: "body" }, 400);
    }
    if (h.status === "invited") return jsonOut({ error: "final" }, 409);
    if (what === "status") return jobStatus(db, h, body);
    return sendInvite(env as HandoverEnv & { DB: D1Database }, new URL(request.url).hostname, h, body, f);
  } catch (e) {
    console.warn("team.registry.error", (e as Error)?.name ?? "unknown");
    return jsonOut({ error: "trouble" }, 503);
  }
}

/** The cause line as shown: one line, no control characters, anything key-shaped hidden, 200 characters at most. */
export function stopCause(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const line = v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[hidden]").replace(/\s+/g, " ").trim().slice(0, 200);
  return line || null;
}
/** Only this repo's own Actions run pages. */
export const runUrl = (v: unknown): string | null => (typeof v === "string" && /^https:\/\/github\.com\/seq23\/302-studios\/actions\/runs\/\d{1,20}$/.test(v) ? v : null);

async function jobStatus(db: D1Database, h: Handover, b: Record<string, unknown>): Promise<Response> {
  const state = b.state;
  const step = typeof b.step === "string" && STEP_NAMES.includes(b.step) ? b.step : null;
  const d1 = typeof b.d1_id === "string" && /^[0-9a-f-]{36}$/.test(b.d1_id) ? b.d1_id : null;
  if (b.d1_id !== undefined && !d1) return jsonOut({ error: "d1_id" }, 400);
  if (state === "creating" && step) {
    await db.prepare("UPDATE team_handovers SET status = 'creating', step = ?, stop = NULL, d1_id = COALESCE(?, d1_id), updated_at = ? WHERE slug = ?").bind(step, d1, now(), h.slug).run();
  } else if (state === "live") {
    // Live needs a storage id: a studio nobody could reach is never "live".
    if (!d1 && !h.d1_id) return jsonOut({ error: "d1_id" }, 400);
    await db.prepare("UPDATE team_handovers SET status = 'live', step = 'ready', stop = NULL, d1_id = COALESCE(?, d1_id), updated_at = ? WHERE slug = ?").bind(d1, now(), h.slug).run();
  } else if (state === "failed" && typeof b.stop === "string" && b.stop in STOPS) {
    await db.prepare("UPDATE team_handovers SET status = 'failed', step = COALESCE(?, step), stop = ?, stop_cause = ?, stop_run_url = ?, d1_id = COALESCE(?, d1_id), updated_at = ? WHERE slug = ?").bind(step, b.stop, stopCause(b.cause), runUrl(b.run_url), d1, now(), h.slug).run();
  } else return jsonOut({ error: "state" }, 400);
  return jsonOut({ ok: true });
}

async function sendInvite(env: HandoverEnv & { DB: D1Database }, hostname: string, h: Handover, b: Record<string, unknown>, f: Fetcher): Promise<Response> {
  // Only a live studio is invited, and only with the link its own address makes.
  if (h.status !== "live") return jsonOut({ error: "not_live" }, 409);
  if (!inviteLinkOk(h.slug, b.link)) return jsonOut({ error: "link" }, 400);
  const row = await env.DB.prepare("SELECT owner_email FROM team_handovers WHERE slug = ?").bind(h.slug).first<{ owner_email: string }>();
  if (!row) return jsonOut({ error: "not_found" }, 404);
  // A tester's invite carries their code. No code (Stripe not connected or down) never holds the invite back.
  const code = h.tester_free_until ? await testerCode(env as HandoverEnv & TrialEnv, { fetch: f as Deps["fetch"], now: () => Date.now() }, h.slug).catch(() => null) : null;
  const sent = await sendTeamMail(env, hostname, inviteMail(row.owner_email, h.name, b.link, code?.ok ? { code: code.code, open: signupsOpen(env as HandoverEnv & TrialEnv) } : null));
  if (!sent.ok) {
    await env.DB.prepare("UPDATE team_handovers SET status = 'live', step = 'ready', stop = 'INVITE_NOT_SENT', updated_at = ? WHERE slug = ?").bind(now(), h.slug).run();
    return jsonOut({ error: "mail" }, 502);
  }
  await env.DB.prepare("UPDATE team_handovers SET status = 'invited', step = 'ready', stop = NULL, updated_at = ? WHERE slug = ?").bind(now(), h.slug).run();
  // A self-serve sign-up for this studio is handed over the moment its invite goes. The daily run catches a miss.
  await env.DB.prepare("UPDATE trial_signups SET handed_over_at = ? WHERE studio_slug = ? AND handed_over_at IS NULL").bind(now(), h.slug).run().catch(() => null);
  return jsonOut({ ok: true });
}

// ------------------------------------------------------------------ Edit brand (name and colour only)

export type BrandEdit = { ok: true } | Fail;
/**
 * New name and colour for ONE handed-over studio. Nothing else is touched: not the email, the logo, the slug or its status.
 * The name keeps the same rules as the form; a name another studio already has is refused.
 */
export async function editBrand(db: D1Database, slug: string, nameIn: unknown, accentIn: unknown, publicStudios: StudioEntry[] = STUDIOS, tester?: { flag: unknown; date: unknown; today?: string }): Promise<BrandEdit> {
  const name = cleanName(nameIn);
  if (!name) return fail("bad_name", "Type the business name: 2 to 80 letters or numbers (a few marks like & ' - are fine).");
  const a = cleanAccent(accentIn);
  if (!a.ok) return fail("bad_accent", "The brand colour must be a six-digit code like #1a73e8. Leave it empty to keep the standard colours.");
  // The slug is checked by the lookup itself: only a studio handed over from this site has a row, so "../x" or "studio1" finds none.
  const cur = await db.prepare("SELECT status, tester_free_until FROM team_handovers WHERE slug = ?").bind(slug).first<{ status: Status; tester_free_until: string | null }>();
  if (!cur) return fail("not_found", "That studio was not handed over from this site.", 404);
  // A studio still being made, or one that failed, has nothing online to update yet: Retry it first.
  if (cur.status !== "live" && cur.status !== "invited") return fail("not_online", "That studio is not online yet. Wait for it to finish, then edit its brand.", 409);
  // The tester fields are touched only when the form that carries them was sent; any other caller leaves them as they are.
  const t = tester ? cleanTester(tester.flag, tester.date, tester.today ?? todayChicago(), cur.tester_free_until) : null;
  if (t && !t.ok) return fail(t.code, t.message);
  const key = nameKey(name);
  if (publicStudios.some((s) => nameKey(s.name) === key)) return fail("name_taken", "A studio with that name already exists.", 409);
  const other = await db.prepare("SELECT slug FROM team_handovers WHERE name_key = ? AND slug != ?").bind(key, slug).first();
  if (other) return fail("name_taken", "Another studio already has that name.", 409);
  let r;
  try {
    r = t?.ok
      ? await db.prepare("UPDATE team_handovers SET name = ?, name_key = ?, brand_accent = ?, tester_free_until = ?, updated_at = ? WHERE slug = ?").bind(name, key, a.accent, t.until, now(), slug).run()
      : await db.prepare("UPDATE team_handovers SET name = ?, name_key = ?, brand_accent = ?, updated_at = ? WHERE slug = ?").bind(name, key, a.accent, now(), slug).run();
  } catch {
    return fail("name_taken", "Another studio already has that name.", 409);
  }
  return ((r as { meta?: { changes?: number } }).meta?.changes ?? 0) > 0 ? { ok: true } : fail("not_found", "That studio was not handed over from this site.", 404);
}

/** Put one studio's new name and colour online: runs redeploy-studio.yml for that slug only (all other studios are untouched). */
export const dispatchRedeploy = (env: HandoverEnv, slug: string, f: Fetcher = fetch) => dispatchProvision(env, slug, f, REDEPLOY_WORKFLOW);
