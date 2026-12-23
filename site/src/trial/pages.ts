// The public sign-up pages. Open: the price, the first-charge date, the day-15 total and how to cancel sit beside the
// button. Closed: a calm waitlist. Every sentence is a promise, so each one is built from the same constants the
// server charges with (stripe.ts), never typed twice.
import { esc } from "../team/mail";
import { MONTHLY_CENTS, SETUP_CENTS, TESTER_SETUP_CENTS, TRIAL_DAYS, chargeLine, dayKey, dayLabel, dollars, trialEndMs } from "./stripe";

const HEAD = (title: string, robots: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><meta name="robots" content="${robots}"><meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#0A0E1A"><link rel="canonical" href="https://my302studio.com/start">
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/start.css"></head>
<body class="inner start"><a class="skip" href="#main">Skip to the page</a>
<header class="top"><a class="mark" href="/" aria-label="302 Studios home"><img src="/brand/302-avatar.svg" alt="" width="36" height="36"><span><b>302</b> Studios</span></a></header>
<main id="main"><article class="doc">`;
const FOOT = `</article></main>
<footer><p><b>302</b> Studios, by 302 Digital</p><nav aria-label="Footer"><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="mailto:info@my302studio.com">info@my302studio.com</a></nav><p class="small">© 2026 302 Digital Advisory LLC</p></footer></body></html>`;

export interface OpenForm {
  now: number;
  business?: string;
  email?: string;
  code?: string;
  error?: string;
  /** The date the visitor was shown, when the form comes back. */
  shown?: string;
}

/** What the card is charged on the first day, with and without a tester code. */
export const firstCharge = (tester: boolean) => (tester ? TESTER_SETUP_CENTS : SETUP_CENTS) + MONTHLY_CENTS;

export function startPage(f: OpenForm): string {
  const end = dayLabel(trialEndMs(f.now));
  const code = (f.code ?? "").slice(0, 40);
  const err = f.error ? `<p class="msg err" role="alert">${esc(f.error)}</p>` : "";
  return `${HEAD("Start your free 14 days · 302 Studios", "index,follow")}<h1>Start your studio</h1>
<p class="lede">Free for ${TRIAL_DAYS} days. Then ${dollars(MONTHLY_CENTS)} a month. Cancel in two taps.</p>
${err}
<section class="terms" aria-labelledby="t-h"><h2 id="t-h">What you pay, and when</h2>
<p class="big"><b>${esc(chargeLine(f.now, false))}</b></p>
<p>The ${dollars(SETUP_CENTS)} is a one-time setup fee: we build your studio under your business name and set it up with you; you can add your logo in Settings. It is charged on ${esc(end)} with your first month. <b>Nothing is charged today.</b></p>
<p>With a tester code, setup is half off (${dollars(TESTER_SETUP_CENTS)}), so you would be charged ${dollars(firstCharge(true))} on ${esc(end)}.</p>
<p>We email you a confirmation with a cancel link right away, a reminder on day 7 and day 12, and a receipt on ${esc(end)}. Cancel online any time, with the link in those emails. Cancelling before ${esc(end)} costs nothing. Cancelling pauses your studio, you have 30 days to download your files, then everything in it is deleted.</p></section>
<form method="post" action="/start/go" class="signup">
<input type="hidden" name="ends" value="${esc(dayKey(trialEndMs(f.now)))}">
<label for="b">Your business name</label><input id="b" name="business" required maxlength="80" autocomplete="organization" value="${esc(f.business ?? "")}">
<label for="e">Your email</label><input id="e" name="email" type="email" required maxlength="200" autocomplete="email" inputmode="email" value="${esc(f.email ?? "")}">
<label for="c">Tester code <span class="opt">(optional)</span></label><input id="c" name="code" maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${esc(code)}">
${code ? `<p class="small">We check this code with our payment provider when you press the button.</p>` : ""}
<p class="agree"><input id="a" type="checkbox" name="agree" value="yes" required><label for="a">I am 18 or older and I agree to the <a href="/terms">Terms</a> and the <a href="/privacy">Privacy policy</a>.</label></p>
<button class="btn" type="submit">Start my free ${TRIAL_DAYS} days</button>
<p class="fine">You add your card on the next screen, with Stripe. ${esc(chargeLine(f.now, false))}</p>
</form>${FOOT}`;
}

export function waitlistPage(opts: { done?: boolean; error?: string } = {}): string {
  const body = opts.done
    ? `<h1>You are on the list</h1><p class="lede">Thank you. We will write once, the day sign-up opens, and not before.</p><p><a href="https://demo.my302studio.com/">Look around the sample studio</a></p><p><a href="/">Back to 302 Studios</a></p>`
    : `<h1>Not open yet</h1><p class="lede">Self-serve sign-up is not open yet. When it opens: ${TRIAL_DAYS} days free with a card on file. Then a one-time ${dollars(SETUP_CENTS)} setup fee (${dollars(TESTER_SETUP_CENTS)} with a tester code), charged with your first month, and ${dollars(MONTHLY_CENTS)} a month. Leave your email and we will write once, the day it opens.</p>
${opts.error ? `<p class="msg err" role="alert">${esc(opts.error)}</p>` : ""}
<form method="post" action="/start/waitlist" class="signup"><label for="w">Your email</label><input id="w" name="email" type="email" required maxlength="200" autocomplete="email" inputmode="email">
<p class="small">Only this one email, about this. We do not charge anything.</p><button class="btn" type="submit">Join the waitlist</button></form>
<p>Not sure what you would get? <a href="/">See how it works</a> or <a href="https://demo.my302studio.com/">look around the sample studio</a>.</p>`;
  return `${HEAD("Sign-up not open yet · 302 Studios", "noindex,nofollow")}${body}${FOOT}`;
}

export function messagePage(title: string, text: string): string {
  return `${HEAD(`${title} · 302 Studios`, "noindex,nofollow")}<h1>${esc(title)}</h1><p class="lede">${esc(text)}</p><p><a href="/start">Back</a> · <a href="mailto:info@my302studio.com">info@my302studio.com</a></p>${FOOT}`;
}

export const thanksPage = () =>
  messagePage("You are in", "Your card is saved and nothing has been charged. A confirmation email with your cancel link is on its way. If it has not come in a few minutes, write to info@my302studio.com and we will sort it out.");
