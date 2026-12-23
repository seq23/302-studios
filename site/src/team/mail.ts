// The team's sender, behind one small service so tests and local dev use a fake. Real sending is
// Cloudflare Email Service (Workers binding `EMAIL`, from login@my302studio.com). No binding or a
// failed send is a plain refusal, never a pretend success. The fake only runs on localhost.
import { isTestIdentity } from "../../../shared/testIdentity";
import { isLocalHost } from "../../../shared/emailCode";

export const FROM = { email: "login@my302studio.com", name: "302 Studios" };
/** Where a client's reply goes: info@ forwards to Will at 302 Digital (login@ has no mailbox). One value, used everywhere. */
export const REPLY_TO = "info@my302studio.com";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  /** The HTML part. Without it the text becomes plain paragraphs. */
  html?: string;
  /** Where a reply goes. Without it, nowhere is promised. */
  replyTo?: string;
}
export type MailResult = { ok: true } | { ok: false; reason: "not_configured" | "failed" };

export interface TeamEnv {
  DB?: D1Database;
  EMAIL?: { send(m: { to: string; from: { email: string; name: string }; subject: string; text: string; html: string; replyTo?: string }): Promise<unknown> };
  TEAM_SEED?: string;
  TEAM_SESSION_SECRET?: string;
  /** Shared with every studio (worker/routes/team.ts): signs /team/studios calls. Unset = the list says "Not linked". */
  TEAM_ADMIN_KEY?: string;
  /** Signs /team/test/* (testHarness.ts): TEST sessions for post-deploy form proofs. Unset = 404. */
  TEST_HARNESS_KEY?: string;
  /** The developer inbox (deploy-time secret, never committed): the only base of a TEST identity. */
  DEVELOPER_EMAIL?: string;
  FAKE_SERVICES?: string;
}

/** Mail the fake "sent" (localhost only), newest last, for tests and local dev. */
export const outbox: Mail[] = [];

export const fakeOn = (env: TeamEnv, hostname: string): boolean => env.FAKE_SERVICES === "1" && isLocalHost(hostname);
export const canSend = (env: TeamEnv, hostname: string): boolean => fakeOn(env, hostname) || typeof env.EMAIL?.send === "function";

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export async function sendTeamMail(env: TeamEnv, hostname: string, message: Mail): Promise<MailResult> {
  // Anything sent to a TEST identity (a form proof) says so in its subject.
  const mail = isTestIdentity(message.to, env.DEVELOPER_EMAIL) ? { ...message, subject: `TEST: ${message.subject}` } : message;
  if (fakeOn(env, hostname)) {
    outbox.push(mail);
    return { ok: true };
  }
  if (typeof env.EMAIL?.send !== "function") return { ok: false, reason: "not_configured" };
  try {
    await env.EMAIL.send({ to: mail.to, from: FROM, subject: mail.subject, text: mail.text, html: mail.html ?? `<p>${esc(mail.text).replace(/\n\n/g, "</p><p>").replace(/\n/g, "<br>")}</p>`, ...(mail.replyTo ? { replyTo: mail.replyTo } : {}) });
    return { ok: true };
  } catch (err) {
    console.warn("team.mail.failed", (err as { code?: string })?.code ?? "unknown");
    return { ok: false, reason: "failed" };
  }
}

export const codeMail = (to: string, code: string): Mail => ({
  to,
  subject: `${code} is your 302 Studios team code`,
  text: `Your 302 Studios team code is ${code}.\n\nIt works for 10 minutes. If you did not ask for it, ignore this email.`,
});

export const addedMail = (to: string, by: string): Mail => ({
  to,
  subject: "You were added to the 302 Studios team",
  text: `${by} added you to the 302 Studios team.\n\nLog in at https://my302studio.com/team with this email. We will send you a code each time; there is no password.`,
});
