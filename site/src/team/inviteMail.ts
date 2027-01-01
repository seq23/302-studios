// The invite a new client gets when their studio is ready: the first thing they see from 302, so it says who
// is behind it (302 Digital, Will), what to do, what to have ready, and where the privacy and terms are.
// One place for the words, in a plain-text part and an HTML part that say the same things.
// Sender and reply-to: site/src/team/mail.ts (FROM, REPLY_TO). Test: tests/unit/invite-mail.test.ts.
import { esc, REPLY_TO, type Mail } from "./mail";

export const PRIVACY_URL = "https://my302studio.com/privacy";
export const TERMS_URL = "https://my302studio.com/terms";

const NAVY = "#0A0E1A";
const AMBER = "#F59E0B";
const GRAY = "#6B7280";
const FONT = "Inter, 'Helvetica Neue', Arial, sans-serif";

/** A founding tester's invite also carries their code. `open` = the sign-up page can take it today. */
export const inviteMail = (to: string, name: string, link: string, tester: { code: string; open: boolean } | null = null): Mail => {
  const codeLine = tester ? `Your tester code is ${tester.code}: your followers get 14 days free and half off setup when they sign up at https://my302studio.com/start and enter it.${tester.open ? "" : " Sign-up there is not open yet."}` : "";
  const n = esc(name);
  const l = esc(link);
  const text = [
    `Your ${name} studio is ready.`,
    `302 Digital set it up for you. Your contact is Will at 302 Digital. The studio takes the videos you already have, cuts them into short captioned clips and lines them up for the week. Nothing posts until you say yes.`,
    `Open your studio:\n${link}\nThe link works once and stays good for 14 days. After you open it, you log in with a code we email you. There is no password.`,
    ...(codeLine ? [codeLine] : []),
    `Have these ready:\n- A free Buffer account (buffer.com) with your Instagram and TikTok added. This is how the posts you approve go out.\n- Your channels: the Instagram, TikTok or YouTube accounts you post on.\n- Optional: your own Claude, OpenAI or Gemini key, if you want most of the studio's AI work to run on your own account. You pay that company, and you can skip it.`,
    `Questions, or not sure this is for you? Reply to this email. It goes to Will at 302 Digital.`,
    `How we handle your data: ${PRIVACY_URL}\nTerms: ${TERMS_URL}\n302 Studios is run by 302 Digital Advisory LLC.`,
  ].join("\n\n");

  const p = `margin:0 0 16px;font:16px/1.55 ${FONT};color:${NAVY}`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Your ${n} studio is ready</title></head>
<body style="margin:0;padding:0;background:#FAFAF9">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF9"><tr><td align="center" style="padding:24px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #E5E7EB;border-radius:8px"><tr><td style="padding:28px 24px">
<p style="margin:0 0 20px;font:700 14px/1 ${FONT};color:${NAVY};letter-spacing:.02em">302 Studios</p>
<h1 style="margin:0 0 16px;font:700 24px/1.25 ${FONT};color:${NAVY}">Your ${n} studio is ready</h1>
<p style="${p}">302 Digital set it up for you. Your contact is Will at 302 Digital. The studio takes the videos you already have, cuts them into short captioned clips and lines them up for the week. Nothing posts until you say yes.</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 12px"><tr><td style="background:${AMBER};border-radius:8px"><a href="${l}" style="display:inline-block;padding:14px 28px;font:700 16px/1.2 ${FONT};color:${NAVY};text-decoration:none">Open your studio</a></td></tr></table>
<p style="margin:0 0 4px;font:14px/1.5 ${FONT};color:${GRAY}">Or paste this link into your browser:</p>
<p style="margin:0 0 16px;font:14px/1.5 ${FONT};word-break:break-all"><a href="${l}" style="color:${NAVY}">${l}</a></p>
<p style="${p}">The link works once and stays good for 14 days. After you open it, you log in with a code we email you. There is no password.</p>
${codeLine ? `<p style="${p}">${esc(codeLine)}</p>` : ""}
<h2 style="margin:24px 0 8px;font:700 16px/1.3 ${FONT};color:${NAVY}">Have these ready</h2>
<ul style="margin:0 0 16px;padding-left:20px;font:16px/1.55 ${FONT};color:${NAVY}">
<li style="margin:0 0 8px">A free Buffer account (buffer.com) with your Instagram and TikTok added. This is how the posts you approve go out.</li>
<li style="margin:0 0 8px">Your channels: the Instagram, TikTok or YouTube accounts you post on.</li>
<li style="margin:0 0 8px">Optional: your own Claude, OpenAI or Gemini key, if you want most of the studio's AI work to run on your own account. You pay that company, and you can skip it.</li>
</ul>
<p style="${p}">Questions, or not sure this is for you? Reply to this email. It goes to Will at 302 Digital.</p>
<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #E5E7EB;font:13px/1.6 ${FONT};color:${GRAY}"><a href="${PRIVACY_URL}" style="color:${GRAY}">Privacy</a> &middot; <a href="${TERMS_URL}" style="color:${GRAY}">Terms</a><br>302 Studios is run by 302 Digital Advisory LLC.</p>
</td></tr></table></td></tr></table>
</body></html>`;

  return { to, subject: `Your ${name} studio is ready`, text, html, replyTo: REPLY_TO };
};
