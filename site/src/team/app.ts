// The team area of my302studio.com: /team (login), /team/plan, /team/costs, /team/admin.
// Every route here is server-checked: no page body leaves without a live session (read fresh from D1),
// and the admin routes need an owner. Responses to a person who is not on the team never say so.
import { isTestIdentity, TEST_TTL_MS } from "../../../shared/testIdentity";
import { cookieName, readCookie } from "./cookie";
import { enterStartLink, testAllowed, testRoutes, testStudios } from "./testHarness";
import { testerCode } from "./testerCode";
import { codesReady, type Deps, type TrialEnv } from "../trial/stripe";
import { checkCode, consumeCode, devCodeField, mintCode, signSession, underIpLimit, verifySessionCookie, VERIFY_PER_IP, isLocalHost } from "../../../shared/emailCode";
import { activeMember, addMember, cleanEmail, createSession, endSession, ensureSeed, listMembers, purge, recentAudit, removeMember, sessionMember, testSessionMember, setRole, SESSION_DAYS, type Role } from "./db";
import { addedMail, canSend, codeMail, sendTeamMail } from "./mail";
import { renderMarkdown } from "./markdown";
import { adminPage, docPage, FLASH_KEYS, loginPage, messagePage, newStudioPage, STUDIO_FLASH, studiosPage } from "./views";
import { checkForm, createHandover, dispatchRedeploy, editBrand, getHandover, listHandovers, LOGO_MIME, markRetry, pickAccent, readForm, readLogo, startSetup, type Handover, type HandoverEnv } from "./handover";
import { listSignups, markHandedOver, referralCounts } from "../trial/app";
import { act, audit as studioAudit, callStudio, findStudio, readUsage, recentStudioAudit, STUDIOS, type Action, type Fetcher, type StudioEntry } from "./studios";

export interface TeamDocs {
  plan: string;
  costs: string;
}

const REQUEST_PER_IP = 10;
// A limit store that fails is an outage, not "too many tries": say so (503) instead of blaming the person.
const storeDown = (e: unknown): never => {
  throw e;
};
const SAME_FAIL = "That code did not work. Check the email, or ask for a new code.";
const NOT_SENDING = "We cannot send login codes yet: the email sender for this site is not set up. Nobody can log in until it is.";
const TROUBLE = "The team login has a problem on our side. Try again in a minute.";

const HEADERS: Record<string, string> = {
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "no-store",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

function respond(body: string, status: number, extra: Record<string, string> = {}, type = "text/html; charset=utf-8"): Response {
  return new Response(body, { status, headers: { ...HEADERS, "Content-Type": type, ...extra } });
}
const json = (o: unknown, status = 200, extra: Record<string, string> = {}) => respond(JSON.stringify(o), status, extra, "application/json");
const redirect = (to: string, extra: Record<string, string> = {}) => new Response(null, { status: 303, headers: { ...HEADERS, Location: to, ...extra } });

const wantsJson = (r: Request) => (r.headers.get("content-type") ?? "").includes("application/json") || (r.headers.get("accept") ?? "").includes("application/json");

/** Cookie flags (the name is cookie.ts). */
function setCookie(local: boolean, value: string, maxAge: number): string {
  return `${cookieName(local)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${local ? "" : "; Secure"}`;
}

async function readBody(request: Request): Promise<Record<string, string> | null> {
  if (Number(request.headers.get("content-length") ?? 0) > 4096) return null;
  try {
    if ((request.headers.get("content-type") ?? "").includes("application/json")) {
      const o = (await request.json()) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(o ?? {})) if (typeof v === "string") out[k] = v;
      return out;
    }
    const f = await request.formData();
    const out: Record<string, string> = {};
    for (const [k, v] of f.entries()) if (typeof v === "string") out[k] = v;
    return out;
  } catch {
    return null;
  }
}

interface Ctx {
  request: Request;
  env: HandoverEnv & { DB: D1Database };
  url: URL;
  local: boolean;
  secret: string;
  f: Fetcher;
}

async function currentSession(c: Ctx): Promise<{ id: string; email: string; role: Role; test: boolean } | null> {
  const id = await verifySessionCookie(c.secret, readCookie(c.request, cookieName(c.local)));
  if (!id) return null;
  const member = await sessionMember(c.env.DB, id);
  const m = member ?? (await testSessionMember(c.env.DB, id));
  if (!m) return null;
  // Any session for a TEST identity is fenced (testHarness.ts testAllowed), however it was made. A proof's
  // session, or a "+test-" address, that the current DEVELOPER_EMAIL no longer vouches for (unset or
  // changed) cannot be fenced, so it is signed out, never let through as a real member.
  const test = isTestIdentity(m.email, c.env.DEVELOPER_EMAIL);
  if (!test && (!member || /\+test-[^@]*@/i.test(m.email))) return null;
  return { id, ...m, test };
}

export async function handleTeam(request: Request, env: HandoverEnv, docs: TeamDocs, f: Fetcher = fetch): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const local = isLocalHost(url.hostname);
  const db = env.DB;
  const secret = env.TEAM_SESSION_SECRET;
  if (!db || !secret || secret.length < 16) {
    console.warn("team.not_configured", !db ? "no-db" : "no-secret");
    return wantsJson(request)
      ? json({ error: "not_configured", message: "The team login is not set up yet." }, 503)
      : respond(messagePage("Not set up yet", "The team login is not set up yet. Nobody can log in until it is."), 503);
  }
  const c: Ctx = { request, env: { ...env, DB: db }, url, local, secret, f };
  try {
    return await route(c, path, docs);
  } catch (err) {
    console.warn("team.error", (err as Error)?.name ?? "unknown");
    return wantsJson(request) ? json({ error: "trouble", message: TROUBLE }, 503) : respond(messagePage("Something went wrong", TROUBLE), 503);
  }
}

async function route(c: Ctx, path: string, docs: TeamDocs): Promise<Response> {
  const { request: req } = c;
  const method = req.method;
  const cookieFor = async (id: string) => `${cookieName(c.local)}=${await signSession(c.secret, id)}`;
  // The one-time link from scripts/start-test-link.mjs: the token in it is the proof, and it works once.
  if (path === "/team/test/enter" && method === "GET") {
    const s = await enterStartLink(c.env, c.url.searchParams.get("t") ?? "");
    if (!s) return new Response("Not found.", { status: 404 });
    return redirect("/start", { "Set-Cookie": setCookie(c.local, await signSession(c.secret, s.id), TEST_TTL_MS / 1000) });
  }
  // Signed, cookie-less: it cannot be driven by another site's page, so it sits before the Origin check.
  if (path.startsWith("/team/test/")) return testRoutes(c.env, req, path, cookieFor, c.f);
  if (method === "POST") {
    // A browser always sends Origin on a cross-site or same-site POST; no Origin or another one is refused.
    if (req.headers.get("origin") !== c.url.origin) return respond(messagePage("Refused", "That request did not come from this site."), 403);
  }
  if ((await currentSession(c))?.test && !(await testAllowed(c.env.DB, req, path, readBody, c.env.DEVELOPER_EMAIL))) {
    return respond(messagePage("Refused", "A TEST session may only use TEST studios and TEST addresses."), 403);
  }
  if (method === "GET" || method === "HEAD") {
    if (path === "/team") {
      const s = await currentSession(c);
      if (s) return redirect("/team/plan");
      return respond(loginPage(canSend(c.env, c.url.hostname) ? {} : { notice: NOT_SENDING }), 200);
    }
    if (path.startsWith("/team/studios")) return studiosGet(c, path);
    if (path === "/team/new") return newGet(c);
    if (path === "/team/new/logo") return logoGet(c);
    if (path === "/team/plan" || path === "/team/costs" || path === "/team/admin") {
      const s = await currentSession(c);
      if (!s) return respond(loginPage({ notice: "Log in to read this." }), 401);
      if (path === "/team/admin") {
        if (s.role !== "owner") return respond(docPage("Owners only", "<h1>Owners only</h1><p>Only an owner can change the team. Ask one of the owners.</p>", s, "plan"), 403);
        const m = c.url.searchParams.get("m") ?? "";
        return respond(adminPage(s, await listMembers(c.env.DB), await recentAudit(c.env.DB), FLASH_KEYS.includes(m) ? m : undefined), 200);
      }
      const plan = path === "/team/plan";
      return respond(docPage(plan ? "Plan" : "Costs", renderMarkdown(plan ? docs.plan : docs.costs), s, plan ? "plan" : "costs"), 200);
    }
    return respond(messagePage("Not found", "There is nothing at this address."), 404);
  }
  if (method !== "POST") return respond(messagePage("Not allowed", "That is not allowed here."), 405, { Allow: "GET, POST" });

  if (path === "/team/request") return requestCode(c);
  if (path === "/team/verify") return verify(c);
  if (path === "/team/logout") {
    const id = await verifySessionCookie(c.secret, readCookie(req, cookieName(c.local)));
    if (id) await endSession(c.env.DB, id);
    return redirect("/team", { "Set-Cookie": setCookie(c.local, "", 0) });
  }
  if (path.startsWith("/team/admin/")) return admin(c, path);
  if (path === "/team/studios/act") return studiosAct(c);
  if (path === "/team/signups/done") return signupDone(c);
  if (path === "/team/testers/code") return makeCode(c);
  if (path === "/team/studios/brand") return studiosBrand(c);
  if (path === "/team/new") return newPost(c);
  if (path === "/team/new/retry") return newRetry(c);
  return respond(messagePage("Not found", "There is nothing at this address."), 404);
}

async function requestCode(c: Ctx): Promise<Response> {
  const { request: req, env } = c;
  const asJson = wantsJson(req);
  const body = await readBody(req);
  const fail = (status: number, message: string) => (asJson ? json({ error: message }, status) : respond(loginPage({ error: message }), status));
  if (!body) return fail(400, "That did not work. Check what you typed.");
  // One limit and one refusal for everybody: a caller cannot learn anything from which they hit.
  if (!(await underIpLimit(env.DB, "team-request", req.headers.get("cf-connecting-ip"), REQUEST_PER_IP, undefined, storeDown))) {
    return fail(429, "Too many tries. Wait a few minutes.");
  }
  // No sender: the same plain answer for every address, before anyone is looked up.
  if (!canSend(env, c.url.hostname)) return fail(503, NOT_SENDING);
  const email = cleanEmail(body.email);
  if (!email) return fail(400, "Type a full email address, like name@company.com.");
  await ensureSeed(env.DB, env.TEAM_SEED);
  let devCode: { dev_code?: string } = {};
  const member = await activeMember(env.DB, email);
  if (member) {
    const minted = await mintCode(env.DB, "team_codes", email);
    // Past the per-email limit: answer as if sent (no second code goes out).
    if (minted.ok) {
      const sent = await sendTeamMail(env, c.url.hostname, codeMail(email, minted.code));
      if (!sent.ok) return fail(sent.reason === "not_configured" ? 503 : 502, sent.reason === "not_configured" ? NOT_SENDING : "We could not send the email just now. Try again in a minute.");
      devCode = devCodeField(env.FAKE_SERVICES === "1", c.request.url, minted.code);
    }
  }
  if (asJson) return json({ ok: true, ...devCode });
  return respond(loginPage({ step: "code", email }), 200);
}

async function verify(c: Ctx): Promise<Response> {
  const { request: req, env } = c;
  const asJson = wantsJson(req);
  const body = await readBody(req);
  const email = cleanEmail(body?.email);
  const code = (body?.code ?? "").replace(/\s+/g, "");
  const fail = (status: number) => (asJson ? json({ error: SAME_FAIL }, status) : respond(loginPage({ step: "code", email: email ?? "", error: SAME_FAIL }), status));
  if (!(await underIpLimit(env.DB, "team-verify", req.headers.get("cf-connecting-ip"), VERIFY_PER_IP, undefined, storeDown))) return fail(429);
  if (!email || !/^\d{6}$/.test(code)) return fail(401);
  // Every way to fail (no member, no code, wrong, expired, too many tries) is the same answer.
  const checked = await checkCode(env.DB, "team_codes", email, code);
  if (!checked.ok) return fail(401);
  const member = await activeMember(env.DB, email);
  if (!member) return fail(401);
  if (!(await consumeCode(env.DB, "team_codes", checked.id))) return fail(401);
  const id = await createSession(env.DB, email, env.DEVELOPER_EMAIL);
  await purge(env.DB).catch((e) => console.warn("team.purge.failed", (e as Error)?.name));
  const cookie = setCookie(c.local, await signSession(c.secret, id), SESSION_DAYS * 86_400);
  return asJson ? json({ ok: true }, 200, { "Set-Cookie": cookie }) : redirect("/team/plan", { "Set-Cookie": cookie });
}

async function admin(c: Ctx, path: string): Promise<Response> {
  const { request: req, env } = c;
  const asJson = wantsJson(req);
  const s = await currentSession(c);
  if (!s) return asJson ? json({ error: "login" }, 401) : respond(loginPage({ notice: "Log in to do that." }), 401);
  if (s.role !== "owner") return asJson ? json({ error: "owners_only" }, 403) : respond(docPage("Owners only", "<h1>Owners only</h1><p>Only an owner can change the team. Ask one of the owners.</p>", s, "plan"), 403);
  const body = (await readBody(req)) ?? {};
  const done = (key: string, status = 200) => (asJson ? json({ ok: key === "added" || key === "added_nomail" || key === "role" || key === "removed", result: key }, status) : redirect(`/team/admin?m=${key}`));
  const email = cleanEmail(body.email);
  if (!email) return done("bad_email", 400);
  if (path === "/team/admin/add") {
    if (body.role !== "owner" && body.role !== "member") return done("bad_role", 400);
    const r = await addMember(env.DB, s.email, email, body.role);
    if (r !== "added") return done(r, r === "full" ? 409 : 200);
    // One notice, no link and no code: it only tells them where to log in.
    const sent = await sendTeamMail(env, c.url.hostname, addedMail(email, s.email));
    return done(sent.ok ? "added" : "added_nomail");
  }
  if (path === "/team/admin/role") {
    if (body.role !== "owner" && body.role !== "member") return done("bad_role", 400);
    const r = await setRole(env.DB, s.email, email, body.role);
    return done(r === "done" ? "role" : r === "same" ? "role" : r, r === "last_owner" ? 409 : r === "missing" ? 404 : 200);
  }
  if (path === "/team/admin/remove") {
    const r = await removeMember(env.DB, s.email, email);
    return done(r === "done" ? "removed" : r, r === "last_owner" ? 409 : r === "missing" || r === "same" ? 404 : 200);
  }
  return respond(messagePage("Not found", "There is nothing at this address."), 404);
}

const OWNERS_ONLY = "<h1>Owners only</h1><p>Only an owner can see and change the studios. Ask one of the owners.</p>";

async function owner(c: Ctx): Promise<{ s: { id: string; email: string; role: Role; test: boolean } } | Response> {
  const s = await currentSession(c);
  if (!s) return respond(loginPage({ notice: "Log in to read this." }), 401);
  if (s.role !== "owner") return respond(docPage("Owners only", OWNERS_ONLY, s, "plan"), 403);
  return { s };
}

async function studiosGet(c: Ctx, path: string): Promise<Response> {
  const o = await owner(c);
  if (o instanceof Response) return o;
  const key = c.env.TEAM_ADMIN_KEY;
  // A TEST session sees TEST studios only: no real studio, client name, sign-up, referral or teammate.
  const mine = o.s.test ? await testStudios(c.env.DB, c.env.DEVELOPER_EMAIL) : null;
  const hs = mine ?? (await listHandovers(c.env.DB));
  const all = mine ? withHandovers(hs).filter((s) => mine.some((t) => t.slug === s.slug)) : withHandovers(hs);
  if (path === "/team/studios") {
    const rows = await Promise.all(all.map(async (s) => ({ s, read: await readUsage(key, s, c.f) })));
    const m = c.url.searchParams.get("m") ?? "";
    const err = c.url.searchParams.get("err") ?? "";
    // The sign-up lists never take the studios page down: an unreadable table just shows none.
    const signups = mine ? [] : await listSignups(c.env.DB).catch(() => []);
    const referrals = mine ? [] : await referralCounts(c.env.DB).catch(() => []);
    const log = await recentStudioAudit(c.env.DB);
    const seen = mine ? log.filter((a) => isTestIdentity(a.actor, c.env.DEVELOPER_EMAIL) && mine.some((t) => t.slug === a.studio)) : log;
    return respond(studiosPage(o.s, rows, seen, err ? { key: "", err: err.slice(0, 200) } : STUDIO_FLASH.includes(m) ? { key: m } : undefined, hs, Date.now(), signups, referrals, codesReady(c.env as Ctx["env"] & TrialEnv)), 200);
  }
  const studio = findStudio(c.url.searchParams.get("slug") ?? undefined, all);
  if (!studio || !key) return respond(messagePage("Not found", "There is nothing at this address."), 404);
  if (path === "/team/studios/export") {
    const r = await callStudio(key, studio, "GET", "/export", c.f).catch(() => null);
    await studioAudit(c.env.DB, o.s.email, "export", studio.slug, Boolean(r?.ok));
    if (!r?.ok) return redirect(`/team/studios?err=${encodeURIComponent("Could not download that studio's data just now. Try again in a minute.")}`);
    const name = `${studio.slug}-data-${new Date().toISOString().slice(0, 10)}.json`;
    // Each file gets its download link here (owner login needed to open it).
    const data = (await r.json()) as { files?: { key: string; size: number; download?: string }[] };
    for (const f of data.files ?? []) f.download = `${c.url.origin}/team/studios/file?slug=${encodeURIComponent(studio.slug)}&key=${encodeURIComponent(f.key)}`;
    return new Response(JSON.stringify(data, null, 1), { status: 200, headers: { ...HEADERS, "Content-Type": "application/json", "Content-Disposition": `attachment; filename="${name}"` } });
  }
  if (path === "/team/studios/file") {
    const k = c.url.searchParams.get("key") ?? "";
    const r = await callStudio(key, studio, "GET", `/file?key=${encodeURIComponent(k)}`, c.f).catch(() => null);
    if (!r?.ok) return respond(messagePage("Not found", "That file is not there."), 404);
    return new Response(r.body, { status: 200, headers: { ...HEADERS, "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${k.split("/").pop()?.replace(/[^A-Za-z0-9._-]/g, "_") || "file"}"` } });
  }
  return respond(messagePage("Not found", "There is nothing at this address."), 404);
}

async function studiosAct(c: Ctx): Promise<Response> {
  const o = await owner(c);
  if (o instanceof Response) return o;
  const body = (await readBody(c.request)) ?? {};
  const studio = findStudio(body.slug, withHandovers(await listHandovers(c.env.DB)));
  if (!studio) return redirect("/team/studios?m=unknown");
  const action = body.action as Action;
  if (!["pause", "resume", "delete", "cancel_delete", "reset"].includes(action)) return redirect("/team/studios?m=unknown");
  if (action === "reset" && studio.demo) return redirect("/team/studios?m=unknown");
  if ((action === "delete" || action === "reset") && (body.confirm ?? "").trim() !== studio.slug) return redirect("/team/studios?m=confirm");
  const r = await act(c.env.TEAM_ADMIN_KEY, studio, action, c.f);
  await studioAudit(c.env.DB, o.s.email, action, studio.slug, r.ok);
  return redirect(r.ok ? `/team/studios?m=${action}` : `/team/studios?err=${encodeURIComponent(r.message ?? "That did not work.")}`);
}

/** Mark a self-serve sign-up as handed over (the studio is built). Owners only; it changes nothing at Stripe. */
async function signupDone(c: Ctx): Promise<Response> {
  const o = await owner(c);
  if (o instanceof Response) return o;
  const body = (await readBody(c.request)) ?? {};
  const id = /^\d{1,12}$/.test(body.id ?? "") ? Number(body.id) : 0;
  if (id) await markHandedOver(c.env.DB, id, new Date().toISOString());
  return redirect(id ? "/team/studios?m=signup_done#signups" : "/team/studios?m=unknown");
}

/** This tester's Stripe code, made now if it can be (a no-op for anyone who is not a tester). */
const codeFor = (c: Ctx, slug: string) => testerCode(c.env as Ctx["env"] & TrialEnv, { fetch: c.f as Deps["fetch"], now: () => Date.now() }, slug).catch(() => ({ ok: false as const, why: "stripe" as const }));

async function makeCode(c: Ctx): Promise<Response> {
  const o = await owner(c);
  if (o instanceof Response) return o;
  const body = (await readBody(c.request)) ?? {};
  const r = await codeFor(c, typeof body.slug === "string" ? body.slug : "");
  if (r.ok) return redirect("/team/studios?m=code_made");
  return redirect(`/team/studios?m=${r.why === "not_connected" ? "code_off" : r.why === "stripe" ? "code_fail" : "unknown"}`);
}

/** Edit brand: name and colour of ONE handed-over studio. Saved here, then that studio alone is redeployed. */
async function studiosBrand(c: Ctx): Promise<Response> {
  const o = await owner(c);
  if (o instanceof Response) return o;
  const body = (await readBody(c.request)) ?? {};
  const slug = typeof body.slug === "string" ? body.slug : "";
  // The founding-tester fields travel with a marker, so a caller that does not send them never clears a tester by accident.
  const tester = body.tester_form === "1" ? { flag: body.founding_tester, date: body.free_until } : undefined;
  const saved = await editBrand(c.env.DB, slug, body.name, pickAccent(body.accent_text, body.accent, body.use_accent), undefined, tester);
  if (!saved.ok) {
    if (saved.code === "not_found") return redirect("/team/studios?m=unknown");
    return redirect(`/team/studios?err=${encodeURIComponent(saved.message)}`);
  }
  if (tester) await codeFor(c, slug);
  const d = await dispatchRedeploy(c.env, slug, c.f);
  await studioAudit(c.env.DB, o.s.email, "brand", slug, d.ok);
  return redirect(d.ok ? "/team/studios?m=brand" : "/team/studios?m=brand_nostart");
}

/** The public registry plus every handed-over studio that is live: its pause, export and usage work like any other. */
function withHandovers(hs: Handover[]): StudioEntry[] {
  const extra = hs.filter((h) => h.d1_id && (h.status === "live" || h.status === "invited") && !STUDIOS.some((s) => s.slug === h.slug)).map((h) => ({ slug: h.slug, name: h.name, url: `https://${h.slug}.my302studio.com`, demo: false }));
  return [...STUDIOS, ...extra];
}

const newId = () => crypto.randomUUID();

async function newGet(c: Ctx): Promise<Response> {
  const o = await owner(c);
  if (o instanceof Response) return o;
  return respond(newStudioPage(o.s, newId()), 200);
}

async function newPost(c: Ctx): Promise<Response> {
  const o = await owner(c);
  if (o instanceof Response) return o;
  const form = await readForm(c.request);
  const refuse = (message: string, status: number, keep?: { name?: string; email?: string; accent?: string; tester?: boolean; freeUntil?: string }) => respond(newStudioPage(o.s, newId(), { err: message }, keep), status);
  if (!form.ok) return refuse(form.message, form.status);
  const checked = checkForm(form.input);
  const keep = { name: typeof form.input.name === "string" ? form.input.name : "", email: typeof form.input.email === "string" ? form.input.email : "", accent: typeof form.input.accent === "string" ? form.input.accent : "", tester: form.input.tester === "yes", freeUntil: typeof form.input.freeUntil === "string" ? form.input.freeUntil : "" };
  if (!checked.ok) return refuse(checked.message, checked.status, keep);
  const made = await createHandover(c.env.DB, checked, o.s.email);
  if (!made.ok) return refuse(made.message, made.status, keep);
  // A repeat of the same form (a double tap) is the same studio: no second job.
  if (made.reused) return redirect("/team/studios?m=already");
  // Before the setup job, so a tester's invite already carries their code.
  if (checked.testerUntil) await codeFor(c, made.slug);
  await startSetup(c.env, made.slug, c.f);
  return redirect("/team/studios?m=started");
}

async function newRetry(c: Ctx): Promise<Response> {
  const o = await owner(c);
  if (o instanceof Response) return o;
  const body = (await readBody(c.request)) ?? {};
  const h = body.slug ? await getHandover(c.env.DB, body.slug) : null;
  if (!h || !(await markRetry(c.env.DB, h.slug))) return redirect("/team/studios?m=noretry");
  await startSetup(c.env, h.slug, c.f);
  return redirect("/team/studios?m=retried");
}

/** The logo, for the owner's thumbnail only. Served as an inert image: no scripts, no sniffing, no framing. */
async function logoGet(c: Ctx): Promise<Response> {
  const o = await owner(c);
  if (o instanceof Response) return o;
  const slug = c.url.searchParams.get("slug") ?? "";
  const l = /^studio\d+$/.test(slug) ? await readLogo(c.env.DB, slug) : null;
  if (!l) return respond(messagePage("Not found", "There is nothing at this address."), 404);
  return new Response(l.bytes, { status: 200, headers: { ...HEADERS, "Content-Security-Policy": "default-src 'none'; sandbox", "Content-Type": LOGO_MIME[l.kind] } });
}
