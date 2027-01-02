# Self-serve trial: connect Stripe, then open sign-up

**Status 23 Dec 2026: connected in LIVE mode** to 302's own Stripe account (Will's, 302 Digital Advisory LLC). The ids in
`site/wrangler.jsonc` are live. Sign-up stays closed (`TRIAL_SIGNUP_ENABLED` "0") until Sequoia's go. The one-time TEST
walk of `/start` refuses while the Worker holds a live key (`site/src/trial/stripe.ts`), so the end-to-end proof is one
real sign-up with our own card, cancelled in the portal and refunded (step 4.6).

Until Stripe is connected the page `/start` shows a waitlist and **nothing can charge anyone**. Connecting is one command
with one key. Opening sign-up is one switch.

Terms of the offer (price set 22 Dec 2026: "$500 flat and $50 per month"): 14 days free with a card on file; on day 15
$500 setup + $50 first month ($550), then $50 a month until cancelled. A tester's code makes setup $250 (first charge $300).
10 referred customers who each pay 2 full months earn a tester a free year (counted on the Studios page; the grant is by hand).
**The flip waits only for Stripe's account (302 Digital Advisory LLC) being live and Sequoia added to it.** No lawyer read and no
written partner agreement: her ruling 22 Dec 2026, "we will not use a lawyer for anything here... this is a handshake deal".

## 1. Make the key (Will's Stripe account, 302 Digital Advisory LLC)

Stripe Dashboard > Developers > API keys > **Create restricted key**, with exactly these permissions:

| Resource | Permission | Used for |
|---|---|---|
| Products | Write | the two products the prices belong to |
| Prices | Write | $50 a month and $500 setup |
| Coupons | Write | the tester coupon (50% off, once) |
| Promotion Codes | Write | one code per tester |
| Webhook Endpoints | Write | telling the site about sign-ups, payments and cancellations |
| Customer portal | Write | the cancel page |
| Checkout Sessions | Write | the pay page from `/start` |
| Invoices (and Invoice Items) | Write | adding the setup fee to the day-15 invoice |
| Subscriptions | Read | checking a sign-up's trial |

Make a **test mode** key first, then a **live** one. If a permission is missing, the command stops and repeats Stripe's own
message, which names it.

## 2. Run the command (on the operator's Mac, from a clean checkout of main)

Copy the key, then:

```
pbpaste | node scripts/stripe-setup.mjs
```

(or put it in the `STRIPE_KEY` env var). Never type a key on the command line; the script refuses any argument. It needs
the 302 Cloudflare sign-in (`HOME=~/.config/302-cloudflare wrangler login`).

It makes, once each, and reuses them on a second run:

- the $50 a month price and the $500 one-time price,
- the coupon `302_TESTER_HALF`,
- the webhook endpoint `https://my302studio.com/api/stripe/webhook` (`checkout.session.completed`,
  `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`),
- the customer portal settings (cancel immediately, change card, invoices),

then puts `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` on the site Worker (stdin only) and writes the ids into
`site/wrangler.jsonc`. It prints ids, never a key.

**Commit `site/wrangler.jsonc` in a PR and merge it**, so the site is published with the ids. The test
`the shipped config has the switch at 0 and only placeholder ids` (`tests/unit/trial-signup.test.ts`) must be updated in
that same PR: it exists so ids never arrive unnoticed.

Two things only the Dashboard does: Settings > Billing > Emails: **successful-payment receipts ON** (the page promises a
receipt), and decide tax with the accountant (the code sets none).

## 3. What works as soon as the ids are published (switch still "0")

- **Will's existing Payment Link.** Someone who signs up through it gets a row under Studios > Sign-ups (marked
  "Payment Link"), the setup fee queued on their day-15 invoice ($500, or $250 with `STUDIO50` or a tester code), a studio
  built and invited, the confirmation and the day-7 and day-12 reminders. **Will stops adding the $500 by hand** from then
  on. His link page must itself state the setup fee, because the card is charged it.
  - Anything that does not look like the offer (another price, an unknown discount, money already taken at sign-up) is
    recorded and flagged on the Studios page, and **nothing extra is charged**.
  - `STUDIO50` works on his link. On `/start` only a code on the tester coupon works.
  - People who signed up before the account was connected are not picked up: handle those by hand as before.
- **Tester codes.** Every founding tester gets their own code (from their business name, e.g. `NOVA50`), shown on the
  Studios page and in their invite email. Testers added earlier get theirs on the next daily run, or with "Make code";
  they are not emailed it, so send it to them.

## 4. Open sign-up

Test run first, with a test key: run the command above and publish those ids, leaving `TRIAL_SIGNUP_ENABLED` at `"0"`.
Open `/start` with the one-time TEST link (`docs/OPERATIONS.md`, "Walking the sign-up while it is closed"); the public
still sees the waitlist. Sign up with Stripe's test card and a business name that starts with TEST (it builds a real
studio: delete it afterwards). Check that the webhook was delivered in the Dashboard and that the setup item is pending
on the customer, then end the trial early on the subscription and confirm ONE invoice of $550 (or $300 with a code).
Then run the command again with the **live** key and publish the new ids.

1. Set `TRIAL_SIGNUP_ENABLED` to `"1"` and deploy. Open `/start`: it must show "Start my free 14 days", not the waitlist.
2. Replace the live terms with the trial terms (`TERMS-TRIAL-DRAFT.md`) (`site/public/terms.html`), and add Stripe to the privacy page "Who else
   handles it" (`site/public/privacy.html`; deliberately not there while sign-up is off).
3. Change the `join-the-signup-waitlist` journey in `journeys.json` to walk the open page (never press the pay button).
4. Home page link to `/start`, add `/start` to `site/public/sitemap.xml`, then Search Console + Bing/IndexNow
   (a new public page is submitted the day it ships).
5. Email the waitlist once (`SELECT email FROM waitlist`), then delete those rows.
6. Prove it live: `post-land-check`, then one sign-up with a real card of ours (Stripe's test cards do not work in live mode),
   cancel in the portal and refund it.

## 5. Running it

- **Nothing to press.** A sign-up appears under **Studios > Sign-ups**, its studio is built under the business name and
  the owner is invited; it is marked handed over by itself. The studio starts with no logo and the default colour: the
  owner adds a logo in Settings; name and colour change with "Edit brand".
- **When something needs a person** (a studio that did not start, a setup fee not added, a plan that is not ours), one
  email per sign-up goes to info@my302studio.com. A studio that did not start is tried again every day. "Mark handed over"
  stays for doing it by hand.
- The row shows the setup-fee state: if it says it was NOT added, add the $500 (or $250) invoice item to that customer in
  Stripe by hand before day 15.
- Un-marking a tester does not switch their code off in Stripe; do that in the Dashboard.
- **The trial** ends 14 days and 1 to 3 hours after sign-up, so Stripe's page says "14 days free" and the first charge
  lands on the date our pages and emails name.
- **Cancel pauses automatically.** When Stripe ends a subscription (cancelled before or after the first charge, or
  dropped for non-payment) the studio is paused as if you pressed Pause, and info@my302studio.com gets one "cancelled"
  email. The email says what to do next: a paused studio cannot download its own files, so send them with "Download
  data" within 30 days, and press "Delete" (nothing is deleted by itself; Delete removes everything 30 days later).
- **It does not pause by itself** when no studio was built, when another sign-up that is not cancelled uses the same
  studio, or when the team made the studio and that sign-up never paid. The email says which and why. A pause that did
  not go through is tried again by Stripe and every day.
- **Signing up again** after a cancel does not switch the studio back on: press Resume.
- Stripe down at sign-up: the page shows the waitlist message and nothing is charged. Stripe down for a webhook: Stripe retries.
- Daily cron (16:00 UTC): day-7 and day-12 reminders, missing tester codes, studios that did not start, cancels not finished.

## 6. Checkout health

After every deploy from main, the deploy run asks `https://my302studio.com/api/checkout/health` (bearer
`TEAM_ADMIN_KEY`) whether a sign-up could start a trial. The site Worker checks that the key, price ids and webhook
secret are set, both prices are active at $50 and $500, the coupon `302_TESTER_HALF` is valid at 50% off and promotion
codes can be read, then opens two live Checkout Sessions (one with the coupon), expires each at once and reads it back.
Each must ask for nothing today (`amount_total` 0), which is how a free trial shows on an open session
(`trialSessions: 2`; a session that would charge today is `session: trial_not_applied` or
`tester_session: trial_not_applied`). Stripe puts no trial end or length on a Checkout Session, so this does not prove
the trial is 14 days: the date sent to Stripe is pinned by the unit tests.
No card is entered and nothing is charged; a session nobody completes makes no customer and no subscription. It works
with sign-up closed and does not open it. A red run lists what failed under `problems` in its log (`not_configured`,
`price_amounts`, `monthlyActive: inactive`, `coupon: ...`, `promo_codes: ...`, `session: ...`, `tester_session: ...` including `trial_not_applied`, `not_livemode`): fix that in Stripe or
in the site's secrets, then run the deploy workflow again. `401` means the Worker's `TEAM_ADMIN_KEY` differs from the
repo secret. By hand:
`printf 'Authorization: Bearer %s' "$(cat ~/.config/302-studios/secrets/TEAM_ADMIN_KEY)" | curl -sS -H @- https://my302studio.com/api/checkout/health`
