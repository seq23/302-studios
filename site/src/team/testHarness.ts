// Post-deploy form proofs: a signed-in session that can only ever touch TEST things.
//
//  1. Minting needs TEST_HARNESS_KEY (vault + this Worker's secret), signed like the studio calls
//     (shared/teamSign.ts, expiry at most 5 minutes). No key or a bad signature is a plain 404.
//  2. What a TEST identity may do is an allowlist (testAllowed): deny by default, so a new route is
//     closed to it until someone adds it here. It applies to EVERY session whose email is a TEST
//     identity, however that session was made.
//  3. A studio is touchable only while it is a TEST studio (shared/testIdentity.ts), re-read each time.
//  4. The closed sign-up (/start) can be walked by a harness session, with a test-mode Stripe key only (trial/app.ts).
import { activeMember, createStartLink, createTestSession, takeStartLink, testSessionMember, cleanEmail, type Role } from "./db";
import { cookieName, readCookie } from "./cookie";
import { isLocalHost, mintCode, verifySessionCookie } from "../../../shared/emailCode";
import { teamVerify } from "../../../shared/teamSign";
import { isTestIdentity, isTestStudio, isTestStudioName, testAddress } from "../../../shared/testIdentity";
import { testSignupsOpen, type TrialEnv } from "../trial/stripe";
import { checkForm, cleanName, listHandovers, readForm, type Handover } from "./handover";
import { callStudio, STUDIOS, type Fetcher } from "./studios";
import type { TeamEnv } from "./mail";

/** The only studio a proof may ever create (a second post of it is the same studio, never a new one). */
export const PROOF_STUDIO_NAME = "TEST Form Proof";
export const TEST_ACTIONS = ["pause", "resume", "delete", "cancel_delete"];

export interface TestStudio extends Handover {
  url: string;
}

export async function testStudios(db: D1Database, inbox: string | undefined): Promise<TestStudio[]> {
  const owners = (await db.prepare("SELECT slug, owner_email FROM team_handovers").all<{ slug: string; owner_email: string }>()).results ?? [];
  const owner = new Map(owners.map((r) => [r.slug, r.owner_email]));
  return (await listHandovers(db))
    .filter((h) => isTestStudio(h.name, owner.get(h.slug) ?? "", inbox) && !STUDIOS.some((s) => s.slug === h.slug))
    .map((h) => ({ ...h, url: `https://${h.slug}.my302studio.com` }));
}

/** What a TEST session may do. Reads the request from a clone, with the same parsers the handlers use. */
export async function testAllowed(db: D1Database, request: Request, path: string, readBody: (r: Request) => Promise<Record<string, string> | null>, inbox: string | undefined): Promise<boolean> {
  const method = request.method;
  // Only these pages; /team/studios is filtered to TEST studios. Never the team list, costs, logos or exports.
  if (method === "GET" || method === "HEAD") return ["/team", "/team/plan", "/team/new", "/team/studios", "/start"].includes(path);
  if (method !== "POST") return false;
  if (path === "/team/request" || path === "/team/verify" || path === "/team/logout") return true;
  if (path === "/start/go") {
    const f = (await readBody(request.clone())) ?? {};
    return isTestStudioName(f.business ?? "") && isTestIdentity(cleanEmail(f.email) ?? "", inbox);
  }
  const isTestSlug = async (slug: string | undefined) => (await testStudios(db, inbox)).some((s) => s.slug === slug);
  if (path === "/team/new") {
    const form = await readForm(request.clone());
    if (!form.ok) return false;
    const v = checkForm(form.input);
    return v.ok && v.name === PROOF_STUDIO_NAME && isTestIdentity(v.email, inbox);
  }
  const body = (await readBody(request.clone())) ?? {};
  if (path === "/team/admin/add" || path === "/team/admin/role" || path === "/team/admin/remove") return isTestIdentity(cleanEmail(body.email) ?? "", inbox);
  if (path === "/team/studios/act") return TEST_ACTIONS.includes(body.action ?? "") && (await isTestSlug(body.slug));
  if (path === "/team/studios/brand") return isTestStudioName(cleanName(body.name) ?? "") && (await isTestSlug(body.slug));
  return false;
}

/** Is this request signed in with a live harness session (never a roster login)? Any failure is "no". */
export async function testSession(env: TeamEnv, request: Request): Promise<boolean> {
  if (!env.DB || !env.TEST_HARNESS_KEY || !env.TEAM_SESSION_SECRET) return false;
  try {
    const id = await verifySessionCookie(env.TEAM_SESSION_SECRET, readCookie(request, cookieName(isLocalHost(new URL(request.url).hostname))));
    const m = id ? await testSessionMember(env.DB, id) : null;
    return !!m && isTestIdentity(m.email, env.DEVELOPER_EMAIL);
  } catch {
    return false;
  }
}

/** GET /team/test/enter: spends a one-time link and makes the session it stood for. */
export async function enterStartLink(env: TeamEnv & { DB: D1Database }, token: string): Promise<{ id: string } | null> {
  if (!env.TEST_HARNESS_KEY || !/^[0-9a-f]{64}$/.test(token)) return null;
  const m = await takeStartLink(env.DB, token);
  return m && isTestIdentity(m.email, env.DEVELOPER_EMAIL) ? createTestSession(env.DB, m.email, m.role) : null;
}

const answer = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const notFound = () => new Response("Not found.", { status: 404 });

/** /team/test/*: signed with TEST_HARNESS_KEY, never a cookie. */
export async function testRoutes(env: TeamEnv & { DB: D1Database }, request: Request, path: string, cookie: (id: string) => Promise<string>, f: Fetcher): Promise<Response> {
  const url = new URL(request.url);
  const signed = await teamVerify(env.TEST_HARNESS_KEY, request.method, url.pathname + url.search, request.headers.get("x-team-exp"), request.headers.get("x-team-sig"));
  const owner = testAddress(env.DEVELOPER_EMAIL, "owner");
  const member = testAddress(env.DEVELOPER_EMAIL, "member");
  // No inbox set: nothing can be TEST, so there is no harness.
  if (!signed || !owner) return notFound();
  if (path === "/team/test/studios" && request.method === "GET") {
    return answer({ owner, member, studios: (await testStudios(env.DB, env.DEVELOPER_EMAIL)).map((s) => ({ slug: s.slug, name: s.name, status: s.status, url: s.url, accent: s.brand_accent, freeUntil: s.tester_free_until })) });
  }
  if (request.method !== "POST") return notFound();
  // `opens` says whether that session would see the sign-up page, so a waitlist is never reported as a test walk.
  if (path === "/team/test/start-link") {
    const link = await createStartLink(env.DB, member, "member");
    return answer({ link: `${url.origin}/team/test/enter?t=${link.token}`, email: member, expiresAt: link.expiresAt, opens: testSignupsOpen(env as TrialEnv) });
  }
  if (path === "/team/test/session") {
    const role: Role = url.searchParams.get("role") === "owner" ? "owner" : "member";
    const email = role === "owner" ? owner : member;
    const s = await createTestSession(env.DB, email, role);
    return answer({ email, role, cookie: await cookie(s.id), expiresAt: s.expiresAt });
  }
  // So the /team/verify form can be proven without anybody typing an emailed code: the TEST member's only.
  if (path === "/team/test/code") {
    if (!(await activeMember(env.DB, member))) return answer({ error: "The TEST member is not on the team: add it first." }, 409);
    const minted = await mintCode(env.DB, "team_codes", member);
    if (!minted.ok) return answer({ error: "Too many codes for the TEST member just now. Wait and run again." }, 429);
    return answer({ email: member, code: minted.code });
  }
  if (path === "/team/test/studio-session") {
    const studio = (await testStudios(env.DB, env.DEVELOPER_EMAIL)).find((s) => s.slug === url.searchParams.get("slug"));
    if (!studio) return answer({ error: "That is not a TEST studio." }, 403);
    if (!env.TEAM_ADMIN_KEY) return answer({ error: "This site is not linked to the studios." }, 503);
    const r = await callStudio(env.TEAM_ADMIN_KEY, { slug: studio.slug, name: studio.name, url: studio.url, demo: false }, "POST", "/test-session", f).catch(() => null);
    if (!r?.ok) return answer({ error: `The studio did not give a session (${r ? r.status : "no answer"}).` }, 502);
    const got = (await r.json()) as { cookie?: string; expiresAt?: string };
    return answer({ url: studio.url, cookie: got.cookie, expiresAt: got.expiresAt });
  }
  return notFound();
}
