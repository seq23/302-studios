// Server-rendered team pages: plain HTML forms, no script (the team CSP allows none). Every value that
// came from a person or the database goes through esc().
import type { AuditRow, Member, Role } from "./db";
import { TEAM_CAP } from "./db";
import type { Read, StudioAuditRow, StudioEntry } from "./studios";
import { isStale, realDay, STEPS, STOPS, todayChicago, type Handover } from "./handover";
import type { ReferralRow, SignupRow } from "../trial/app";

export const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export type Active = "plan" | "costs" | "admin" | "studios";

function page(title: string, body: string, user?: { email: string; role: Role }, active?: Active): string {
  const nav = user
    ? `<nav class="tnav" aria-label="Team">
<a href="/team/plan"${active === "plan" ? ' aria-current="page"' : ""}>Plan</a>
<a href="/team/costs"${active === "costs" ? ' aria-current="page"' : ""}>Costs</a>${user.role === "owner" ? `
<a href="/team/studios"${active === "studios" ? ' aria-current="page"' : ""}>Studios</a>
<a href="/team/admin"${active === "admin" ? ' aria-current="page"' : ""}>Admin</a>` : ""}
<form method="post" action="/team/logout"><button type="submit">Log out</button></form>
</nav>`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light dark">
<title>${esc(title)} · 302 Studios team</title><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/team.css"></head>
<body${user ? ' class="in"' : ""}><header class="thead"><a class="tmark" href="/team"><b>302</b> Studios team</a>${user ? `<span class="who">${esc(user.email)}</span>` : ""}</header>
<main class="tmain">${body}</main>${nav}</body></html>`;
}

const MSG: Record<string, string> = {
  added: "Added. They have an email telling them how to log in.",
  added_nomail: "Added, but we could not send them the notice email. Tell them to log in at my302studio.com/team.",
  role: "Role changed.",
  removed: "Removed. They are signed out now.",
  exists: "That email is already on the team.",
  full: `The team is full (${TEAM_CAP} people). Remove someone first.`,
  last_owner: "A team needs at least one owner. Make someone else an owner first.",
  missing: "That person is not on the team.",
  bad_email: "Type a full email address, like name@company.com.",
  bad_role: "Pick owner or member.",
};
export const FLASH_KEYS = Object.keys(MSG);

export function loginPage(opts: { error?: string; email?: string; step?: "email" | "code"; notice?: string }): string {
  const err = opts.error ? `<p class="msg err" role="alert">${esc(opts.error)}</p>` : "";
  if (opts.step === "code") {
    return page(
      "Enter your code",
      `<h1>Enter your code</h1>
<p class="lede">If ${esc(opts.email)} is on the team, a 6-digit code is on its way. It works for 10 minutes.</p>${err}
<form method="post" action="/team/verify" class="stack">
<input type="hidden" name="email" value="${esc(opts.email)}">
<label for="code">6-digit code</label>
<input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" maxlength="9" required autofocus>
<button class="btn" type="submit">Log in</button>
</form>
<p><a class="alt" href="/team">Use a different email</a></p>`,
    );
  }
  return page(
    "Log in",
    `<h1>302 Studios team</h1>
<p class="lede">Log in with your team email. We send you a 6-digit code. There is no password.</p>${opts.notice ? `<p class="msg">${esc(opts.notice)}</p>` : ""}${err}
<form method="post" action="/team/request" class="stack">
<label for="email">Your email</label>
<input id="email" name="email" type="email" inputmode="email" autocomplete="email" autocapitalize="none" required value="${esc(opts.email ?? "")}">
<button class="btn" type="submit">Send my code</button>
</form>`,
  );
}

export function docPage(title: string, html: string, user: { email: string; role: Role }, active: Active): string {
  return page(title, `<p class="note">Team login does not open client studios.</p><article class="doc">${html}</article>`, user, active);
}

export function messagePage(title: string, text: string): string {
  return page(title, `<h1>${esc(title)}</h1><p class="lede">${esc(text)}</p><p><a class="alt" href="/team">Back to log in</a></p>`);
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "America/Chicago" });
const ACTION: Record<string, string> = { seed: "started the team with", add: "added", remove: "removed", role: "changed the role of", login: "logged in" };

export function adminPage(user: { email: string; role: Role }, members: Member[], audit: AuditRow[], flashKey?: string): string {
  const owners = members.filter((m) => m.role === "owner").length;
  const flash = flashKey && MSG[flashKey] ? `<p class="msg${["added", "role", "removed", "added_nomail"].includes(flashKey) ? "" : " err"}" role="status">${esc(MSG[flashKey])}</p>` : "";
  const rows = members
    .map((m) => {
      const lastOwner = m.role === "owner" && owners <= 1;
      const other: Role = m.role === "owner" ? "member" : "owner";
      const roleBtn = `<form method="post" action="/team/admin/role"><input type="hidden" name="email" value="${esc(m.email)}"><input type="hidden" name="role" value="${other}"><button class="btn2" type="submit"${lastOwner ? " disabled" : ""}>Make ${other}</button></form>`;
      const rm = lastOwner
        ? `<button class="btn2 danger" type="button" disabled>Remove</button>`
        : `<details class="rm"><summary class="btn2 danger">Remove</summary><form method="post" action="/team/admin/remove"><p>Remove ${esc(m.email)}? They are signed out now.</p><input type="hidden" name="email" value="${esc(m.email)}"><button class="btn2 danger" type="submit">Yes, remove</button></form></details>`;
      return `<li class="row"><div class="who2"><span class="em">${esc(m.email)}${m.email === user.email ? " (you)" : ""}</span><span class="chip ${m.role}">${m.role}</span></div>
<p class="sub">Added by ${esc(m.added_by === "seed" ? "setup" : m.added_by)}, ${esc(day(m.added_at))}</p>
<div class="acts">${roleBtn}${rm}</div>${lastOwner ? `<p class="sub">A team needs at least one owner.</p>` : ""}</li>`;
    })
    .join("");
  const log = audit.length
    ? audit.map((a) => `<li>${esc(day(a.at))}: ${esc(a.actor === "seed" ? "Setup" : a.actor)} ${esc(ACTION[a.action] ?? a.action)} ${a.action === "login" ? "" : esc(a.target)}${a.action === "role" ? ` (${esc(a.old_role)} to ${esc(a.new_role)})` : a.action === "add" ? ` as ${esc(a.new_role)}` : ""}</li>`).join("")
    : "<li>Nothing yet.</li>";
  return page(
    "Admin",
    `<h1>Team</h1>${flash}
<form method="post" action="/team/admin/add" class="stack add">
<h2>Add a teammate</h2>
<label for="aemail">Email</label>
<input id="aemail" name="email" type="email" inputmode="email" autocapitalize="none" required>
<label for="arole">Role</label>
<select id="arole" name="role"><option value="member" selected>Member</option><option value="owner">Owner</option></select>
<p class="hint">A member reads Plan and Costs. An owner also manages the team.</p>
<button class="btn" type="submit">Add</button>
</form>
<h2>${members.length} of ${TEAM_CAP} on the team</h2>
<ul class="rows">${rows}</ul>
<h2>Recent activity</h2>
<ul class="log">${log}</ul>`,
    user,
    "admin",
  );
}

const STUDIO_MSG: Record<string, string> = {
  signup_done: "Marked as handed over.",
  pause: "Paused. The client sees a paused notice and nothing runs until you resume it.",
  resume: "Resumed. The studio works again.",
  delete: "Set to delete. The studio is paused now, and every file and record is deleted on the date shown.",
  cancel_delete: "Delete cancelled. The studio is still paused: resume it when you are ready.",
  reset: "Reset. The studio is back to an unclaimed slot: mint its new invite with npm run studio:invite <slug>.",
  confirm: "To delete or reset, type the studio's short name exactly as shown.",
  unknown: "That studio is not on the list.",
  code_made: "Code made. It is shown under the tester.",
  code_off: "Stripe is not connected yet. The code is made by itself once it is.",
  code_fail: "Stripe did not make the code just now. Try again in a minute; it is also tried every day.",
};


const size = (b: number | null) => (b == null ? "unknown" : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.round(b / 1e3)} KB`);
const n = (x: number | null) => (x == null ? "unknown" : String(x));
const SA: Record<string, string> = { pause: "paused", resume: "resumed", delete: "set to delete", cancel_delete: "cancelled the delete of", reset: "reset to unclaimed", export: "downloaded", brand: "edited the brand of" };

const HANDOVER_MSG: Record<string, string> = {
  started: "Started. The studio is being made now. This page shows each step; the invite goes to the owner when it is live.",
  retried: "Started again.",
  already: "That studio was already started. It is shown below.",
  noretry: "That studio cannot be started again from here.",
  brand: "Saved. The studio is updating with its name and colour: about 3 minutes.",
  brand_nostart: "Saved, but the update did not start (GitHub did not accept it). Press Edit brand and Save again in a minute.",
};
export const STUDIO_FLASH = [...Object.keys(STUDIO_MSG), ...Object.keys(HANDOVER_MSG)];

/** One line per handed-over studio: a chip for creating / live / invited, the step it is on, a named stop, a Retry. */
/** One plain line for a founding tester's free period; nothing at all for an ordinary studio. */
export function testerLine(until: string | null | undefined, at: number): string {
  const d = realDay(until);
  if (!d) return "";
  const text = new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const over = d < todayChicago(at);
  return `<p class="sub tester"><b>Founding tester</b> · ${over ? `free period ended ${esc(text)}` : `free until ${esc(text)}`}</p>`;
}

/** A tester's own code and how it is doing, next to their name. */
function codeLine(h: Handover, refs: ReferralRow[], connected: boolean): string {
  if (h.tester_code) {
    const r = refs.find((x) => x.code === h.tester_code);
    return `<p class="sub">Code <b>${esc(h.tester_code)}</b> · ${r?.signups ?? 0} signed up · <b>${r?.qualified ?? 0} of 10</b> still paying after 2 paid months</p>`;
  }
  if (!h.tester_free_until) return "";
  if (!connected) return `<p class="sub">Their code is made when Stripe is connected.</p>`;
  return `<p class="sub">No code yet.</p><div class="acts"><form method="post" action="/team/testers/code"><input type="hidden" name="slug" value="${esc(h.slug)}"><button class="btn2" type="submit">Make code</button></form></div>`;
}

function handoverRows(hs: Handover[], at: number, refs: ReferralRow[], connected: boolean): string {
  if (!hs.length) return "";
  const items = hs
    .map((h) => {
      const stale = isStale(h, at);
      const chip = h.status === "failed" ? "Stopped" : h.status === "invited" ? "Invited" : h.status === "live" ? (h.stop ? "Live, not invited" : "Live") : stale ? "Stalled" : "Creating";
      const line =
        h.status === "failed" || (h.status === "live" && h.stop)
          ? `<p class="sub err">${esc(STOPS[h.stop ?? ""] ?? STOPS.UNEXPECTED)}</p>${h.stop_cause ? `<p class="sub">Cause: <code>${esc(h.stop_cause)}</code></p>` : ""}${h.stop_run_url ? `<p class="sub"><a href="${esc(h.stop_run_url)}" rel="noopener" target="_blank">Open the setup run</a></p>` : ""}`
          : stale
            ? `<p class="sub err">The setup has not moved for a while. Start it again.</p>`
            : h.status === "invited"
              ? `<p class="sub">Live. The owner has her invite.</p>`
              : h.status === "live"
                ? `<p class="sub">Live. Sending the invite.</p>`
                : `<p class="sub">${esc(STEPS[h.step] ?? STEPS.queued)}…</p>`;
      const retry = h.status === "failed" || h.status === "live" || stale ? `<div class="acts"><form method="post" action="/team/new/retry"><input type="hidden" name="slug" value="${esc(h.slug)}"><button class="btn2" type="submit">${h.status === "live" ? "Send the invite again" : "Try again"}</button></form></div>` : "";
      const edit =
        h.status === "live" || h.status === "invited"
          ? `<details class="rm"><summary class="btn2">Edit brand</summary><form class="add" method="post" action="/team/studios/brand"><input type="hidden" name="slug" value="${esc(h.slug)}"><label for="bn-${esc(h.slug)}">Business name</label><input id="bn-${esc(h.slug)}" name="name" required minlength="2" maxlength="80" autocomplete="off" value="${esc(h.name)}"><label for="ba-${esc(h.slug)}">Brand colour</label><span class="colour"><input id="ba-${esc(h.slug)}" name="accent" type="color" value="${esc(h.brand_accent ?? "#1a73e8")}"><label class="check" for="bu-${esc(h.slug)}"><input id="bu-${esc(h.slug)}" name="use_accent" type="checkbox" value="yes"${h.brand_accent ? " checked" : ""}> Use this colour</label></span><label for="bt-${esc(h.slug)}">Or type the colour code</label><input id="bt-${esc(h.slug)}" name="accent_text" type="text" autocapitalize="none" autocomplete="off" maxlength="7" size="9" placeholder="#1a73e8" value=""><input type="hidden" name="tester_form" value="1"><label class="check" for="bf-${esc(h.slug)}"><input id="bf-${esc(h.slug)}" name="founding_tester" type="checkbox" value="yes"${h.tester_free_until ? " checked" : ""}> Founding tester</label><label for="bd-${esc(h.slug)}">Free until</label><input id="bd-${esc(h.slug)}" name="free_until" type="date" value="${esc(h.tester_free_until ?? "")}"><p class="hint">Only the name, colour and founding-tester day change. The logo, the email and her data stay as they are. The name and colour take about 3 minutes to show; the free-until day shows here at once. Untick Founding tester to remove it.</p><button class="btn" type="submit">Save and update the studio</button></form></details>`
          : "";
      const logo = h.logo_type ? `<img class="logo" src="/team/new/logo?slug=${encodeURIComponent(h.slug)}" alt="" width="40" height="40">` : "";
      return `<li class="row"><div class="who2"><span class="em">${logo}${esc(h.name)}</span><span class="chip st-${esc(h.status)}">${chip}</span></div><p class="sub">${esc(h.slug)} · started ${esc(day(h.created_at))}</p>${testerLine(h.tester_free_until, at)}${codeLine(h, refs, connected)}${line}${retry}${edit}</li>`;
    })
    .join("");
  return `<h2>Handing over</h2><ul class="rows">${items}</ul>`;
}

export function newStudioPage(user: { email: string; role: Role }, requestId: string, flash?: { err: string }, keep: { name?: string; email?: string; accent?: string; tester?: boolean; freeUntil?: string } = {}): string {
  const err = flash ? `<p class="msg err" role="alert">${esc(flash.err)}</p>` : "";
  return page(
    "New studio",
    `<h1>New studio</h1>${err}
<p class="lede">Sign a client in under a minute. She gets her invite by email as soon as her studio is live. Nothing you type here goes into the public code.</p>
<form class="add" method="post" action="/team/new" enctype="multipart/form-data">
<input type="hidden" name="request_id" value="${esc(requestId)}">
<label for="nname">Business name</label>
<input id="nname" name="name" required minlength="2" maxlength="80" autocomplete="off" value="${esc(keep.name ?? "")}">
<label for="nemail">Owner's email</label>
<input id="nemail" name="email" type="email" inputmode="email" autocapitalize="none" autocomplete="off" required value="${esc(keep.email ?? "")}">
<label for="nlogo">Logo (optional)</label>
<input id="nlogo" name="logo" type="file" accept="image/svg+xml,image/png,image/jpeg,image/webp,.svg,.png,.jpg,.jpeg,.webp">
<p class="hint">SVG, PNG, JPEG or WebP, up to 2 MB. We check the file itself, not its name. It shows beside her business name inside her studio.</p>
<label class="check" for="nrights"><input id="nrights" name="logo_rights" type="checkbox" value="yes"> The client gave us this logo to use in her studio</label>
<p class="hint">Needed only when you attach a logo.</p>
<label for="naccent">Brand colour (optional)</label>
<span class="colour"><input id="naccent" name="accent" type="color" value="${esc(keep.accent || "#1a73e8")}" aria-describedby="naccenth"><label class="check" for="nuse"><input id="nuse" name="use_accent" type="checkbox" value="yes"${keep.accent ? " checked" : ""}> Use this colour</label></span>
<label for="naccenttext">Or type the colour code</label>
<input id="naccenttext" name="accent_text" type="text" inputmode="text" autocapitalize="none" autocomplete="off" maxlength="7" size="9" placeholder="#1a73e8" value="">
<p class="hint" id="naccenth">Her buttons, links and highlights use it, and the text on them is set to stay readable. Leave both alone to keep the standard look. A typed code wins over the picker.</p>
<label class="check" for="ntester"><input id="ntester" name="founding_tester" type="checkbox" value="yes"${keep.tester ? " checked" : ""}> Founding tester: free for 3 months, no card</label>
<label for="nuntil">Free until (optional)</label>
<input id="nuntil" name="free_until" type="date" value="${esc(keep.freeUntil ?? "")}" aria-describedby="nuntilh">
<p class="hint" id="nuntilh">Only for someone who signed the tester agreement. Leave the day empty for three months from today. It shows on the Studios page and nothing is charged or sent.</p>
<button class="btn" type="submit">Create the studio</button>
</form>
<p class="sub"><a href="/team/studios">Back to Studios</a></p>`,
    user,
    "studios",
  );
}


const SETUP_WORDS: Record<string, string> = {
  queued: "setup fee queued for day 15",
  pending: "setup fee not queued yet",
  failed: "setup fee NOT queued: add it by hand in Stripe before day 15",
  manual: "setup fee NOT added: read the note, and add it by hand in Stripe before day 15",
  not_ours: "not the $50 a month plan: nothing was added",
};

/** Where this sign-up's studio is, in one line. */
function studioLine(r: SignupRow): string {
  if (r.setup_state === "not_ours") return "";
  if (!r.studio_slug || !r.studio_status) return `<p class="sub err">${esc(r.studio_note ?? "studio not started yet")}</p>`;
  const stop = STOPS[r.studio_stop ?? ""] ?? STOPS.UNEXPECTED;
  const bad = r.studio_status === "failed" || (r.studio_status === "live" && !!r.studio_stop);
  const words = r.studio_status === "invited" ? "invite sent" : bad ? `${r.studio_status === "live" ? "live, invite not sent" : "not started"}: ${stop}` : r.studio_status === "live" ? "live, sending the invite" : "being made";
  return `<p class="sub${bad ? " err" : ""}">Studio ${esc(r.studio_slug)}: ${esc(words)}</p>`;
}
/** Self-serve sign-ups waiting for a person to build the studio, and how many paying referrals each tester code has. */
function signupRows(list: SignupRow[], refs: ReferralRow[]): string {
  if (!list.length && !refs.length) return "";
  const items = list
    .map((r) => {
      const done = r.handed_over_at ? `<p class="sub">Handed over ${esc(day(r.handed_over_at))}.</p>` : `<div class="acts"><form method="post" action="/team/signups/done"><input type="hidden" name="id" value="${r.id}"><button class="btn2" type="submit">Mark handed over</button></form></div>`;
      const bad = r.setup_state !== "queued" ? " err" : "";
      const flag = r.flag ? `<p class="sub err">Check: ${esc(r.flag)}</p>` : "";
      const fee = r.setup_cents ? ` ($${(r.setup_cents / 100).toFixed(0)})` : "";
      return `<li class="row"><div class="who2"><span class="em">${esc(r.business)}</span><span class="chip">${esc(r.handed_over_at ? "Handed over" : "Pending hand-over")}</span></div>
<p class="sub">${esc(r.email)} · signed up ${esc(day(r.created_at))} · ${esc(r.status)}${r.promo_code ? ` · code ${esc(r.promo_code)}` : ""}${r.source === "payment_link" ? " · Payment Link" : ""} · ${r.paid_months} paid month${r.paid_months === 1 ? "" : "s"}</p>
<p class="sub${bad}">${esc(SETUP_WORDS[r.setup_state] ?? r.setup_state)}${fee}</p>${studioLine(r)}${flag}${done}</li>`;
    })
    .join("");
  const codes = refs
    .map((r) => `<li class="row"><div class="who2"><span class="em">${esc(r.code)}</span></div><p class="sub">${r.referrer ? esc(r.referrer) : "tester not recorded"} · ${r.signups} signed up · <b>${r.qualified} of 10</b> still paying after 2 paid months</p></li>`)
    .join("");
  return `<h2 id="signups">Sign-ups (pending hand-over)</h2><ul class="rows">${items || "<li>None yet.</li>"}</ul>${codes ? `<h2>Tester codes</h2><ul class="rows">${codes}</ul>` : ""}`;
}

export function studiosPage(user: { email: string; role: Role }, rows: { s: StudioEntry; read: Read }[], audit: StudioAuditRow[], flash?: { key: string; err?: string }, handovers: Handover[] = [], at = Date.now(), signups: SignupRow[] = [], referrals: ReferralRow[] = [], stripeConnected = false): string {
  const msg = flash?.err ? `<p class="msg err" role="alert">${esc(flash.err)}</p>` : flash && (STUDIO_MSG[flash.key] ?? HANDOVER_MSG[flash.key]) ? `<p class="msg${["confirm", "unknown", "noretry", "brand_nostart"].includes(flash.key) ? " err" : ""}" role="status">${esc(STUDIO_MSG[flash.key] ?? HANDOVER_MSG[flash.key])}</p>` : "";
  const items = rows
    .map(({ s, read }) => {
      const head = `<div class="who2"><span class="em">${esc(s.name)}</span><span class="chip">${esc(s.slug)}</span></div><p class="sub"><a href="${esc(s.url)}">${esc(s.url.replace(/^https:\/\//, ""))}</a></p>${testerLine(handovers.find((h) => h.slug === s.slug)?.tester_free_until, at)}`;
      if (!read.ok) return `<li class="row">${head}<p class="sub">${esc(read.why)}</p></li>`;
      const u = read.usage;
      const st = u.state.deletedAt ? `Deleted ${esc(day(u.state.deletedAt))}` : u.state.deleteAt ? `Paused, deleting on ${esc(day(u.state.deleteAt))}` : u.state.paused ? "Paused" : "Running";
      const facts = `<p class="sub"><b>${st}</b> · ${n(u.dumps)} dumps · ${n(u.clips)} clips · ${n(u.posts)} posts · ${n(u.files)}${u.filesMore ? "+" : ""} files, ${size(u.bytes)}${u.filesMore ? "+" : ""} · last login ${u.lastLogin ? esc(day(u.lastLogin)) : "never"}</p>`;
      const hidden = `<input type="hidden" name="slug" value="${esc(s.slug)}">`;
      const btn = (action: string, label: string, danger = false) => `<form method="post" action="/team/studios/act">${hidden}<input type="hidden" name="action" value="${action}"><button class="btn2${danger ? " danger" : ""}" type="submit">${label}</button></form>`;
      const acts: string[] = [];
      if (!u.state.deletedAt) {
        acts.push(`<a class="btn2" href="/team/studios/export?slug=${encodeURIComponent(s.slug)}">Download data</a>`);
        if (u.state.deleteAt) acts.push(btn("cancel_delete", "Cancel delete"));
        else {
          acts.push(u.state.paused ? btn("resume", "Resume") : btn("pause", "Pause"));
          acts.push(`<details class="rm"><summary class="btn2 danger">Delete</summary><form method="post" action="/team/studios/act">${hidden}<input type="hidden" name="action" value="delete"><p>The studio is paused now. In 30 days every file and record in it is deleted for good. You can cancel until then. Download its data first.</p><label for="c-${esc(s.slug)}">Type <b>${esc(s.slug)}</b> to confirm</label><input id="c-${esc(s.slug)}" name="confirm" autocapitalize="none" autocomplete="off" required><button class="btn2 danger" type="submit">Delete in 30 days</button></form></details>`);
          if (!s.demo)
            acts.push(`<details class="rm"><summary class="btn2 danger">Reset to unclaimed</summary><form method="post" action="/team/studios/act">${hidden}<input type="hidden" name="action" value="reset"><p>Only for a studio 302 used for its own tests: its owner, logins and every test video, clip and email are deleted now, and it waits for a new client's invite. A studio somebody else has claimed, or one used for real, is refused.</p><label for="r-${esc(s.slug)}">Type <b>${esc(s.slug)}</b> to confirm</label><input id="r-${esc(s.slug)}" name="confirm" autocapitalize="none" autocomplete="off" required><button class="btn2 danger" type="submit">Reset now</button></form></details>`);
        }
      }
      return `<li class="row">${head}${facts}<div class="acts">${acts.join("")}</div></li>`;
    })
    .join("");
  const log = audit.length ? audit.map((a) => `<li>${esc(day(a.at))}: ${esc(a.actor)} ${esc(SA[a.action] ?? a.action)} ${esc(a.studio)}${a.ok ? "" : " (did not work)"}</li>`).join("") : "<li>Nothing yet.</li>";
  return page(
    "Studios",
    `<h1>Studios</h1>${msg}
<p class="lede">Every 302 studio, read live. Team login does not open client studios.</p>
<p><a class="btn" href="/team/new">New studio</a></p>${handoverRows(handovers, at, referrals, stripeConnected)}${signupRows(signups, referrals)}
<ul class="rows">${items || "<li>No studios yet.</li>"}</ul>
<h2>Recent activity</h2>
<ul class="log">${log}</ul>`,
    user,
    "studios",
  );
}
