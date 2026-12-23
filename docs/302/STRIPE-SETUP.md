# Self-serve trial: the Stripe setup and the flip

Built 22 Dec 2026 in Stripe TEST shape with placeholders (`site/src/trial/`). Until every step below is done the page
`/start` shows a waitlist and **nothing can charge anyone**. The switch is `TRIAL_SIGNUP_ENABLED` in `site/wrangler.jsonc`
(`"0"`); the ids there are `PLACEHOLDER` values and the code treats a placeholder as "not ready".

Terms of the offer (her price 22 Dec 2026: "$500 flat and $50 per month"; trial and tester discount kept): 14 days free with a card on file; on day 15 we charge $500 setup + $50 first month
($550), then $50 a month until cancelled. A tester's code makes setup $250 (first charge $300). 10 referred customers who each
pay 2 full months earn a tester a free year (counted on the Studios page; the grant is by hand).
**The flip waits only for Stripe's account (302 Digital Advisory LLC) being live and Sequoia added to it.** No lawyer read and no
written partner agreement: her ruling 22 Dec 2026, "we will not use a lawyer for anything here... this is a handshake deal".

## 1. In Stripe (TEST mode first, then the same again in live mode)

1. **Product "302 Studios monthly"**: recurring price, $50.00 USD, every 1 month. Copy its `price_...` id.
2. **Product "302 Studios setup"**: one-time price, $500.00 USD. Copy its `price_...` id. The code checks both amounts at
   Stripe before every sign-up and refuses if either differs (a fat-fingered price cannot go live).
3. **Coupon "Tester setup half off"**: 50% off, duration once. Copy its coupon id (set the id yourself, e.g. `TESTER_HALF`).
4. **One promotion code per tester** on that coupon (e.g. `NOVA50`), with metadata `tester_email` = that tester's email
   (used for the referral count and to refuse self-referral). Leave Stripe's own "first-time customers" and expiry as wanted.
   Note: we apply the coupon ourselves, so Stripe's own "times redeemed" does not move; the Studios page counts redemptions.
5. **Webhook endpoint** `https://my302studio.com/api/stripe/webhook`, events: `checkout.session.completed`,
   `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`. Copy its signing secret.
6. **Customer portal**: turn on "cancel subscription" (immediately), payment-method update and invoice history. This is the
   "cancel in two taps" the page promises.
7. **Emails**: Settings > Billing > Emails: successful-payment receipts ON (the page promises a receipt). Trial-ending
   reminders from Stripe are optional; we send our own on day 7 and day 12.
8. **Tax**: decide with the accountant before live (the code sets no tax; `automatic_tax` is not on).

## 2. Paste, never in the repo

Worker secrets (value on stdin, never on a command line), from `site/`:

```
wrangler secret put STRIPE_SECRET_KEY      # a restricted key (Checkout Sessions, Prices, Promotion Codes, Coupons,
                                           # Subscriptions, Invoice Items write; Billing Portal write), not the full secret key
wrangler secret put STRIPE_WEBHOOK_SECRET  # the whsec_ from step 1.5
```

Then in `site/wrangler.jsonc` `vars`, replace the three PLACEHOLDER values: `STRIPE_PRICE_MONTHLY`, `STRIPE_PRICE_SETUP`,
`STRIPE_TESTER_COUPON`. (`TEAM_SESSION_SECRET` already exists; the cancel links are signed with it.) Test keys first: run a
whole sign-up with Stripe's test card, watch the webhook arrive, check the pending setup item on the customer in Stripe, then use
a test clock to jump past the trial and confirm ONE invoice of $550 (or $300 with a code).

## 3. The flip (only after the three waits above)

1. Set `TRIAL_SIGNUP_ENABLED` to `"1"` and deploy. Open `/start`: it must show "Start my free 14 days", not the waitlist.
2. Replace the live terms with the trial terms (`TERMS-TRIAL-DRAFT.md`) (`site/public/terms.html`), and add Stripe to the privacy page "Who else
   handles it" (`site/public/privacy.html`; deliberately not there while sign-up is off).
3. Change the `join-the-signup-waitlist` journey in `journeys.json` to walk the open page (never press the pay button).
4. Home page link to `/start`, add `/start` to `site/public/sitemap.xml`, then Search Console + Bing/IndexNow
   (a new public page is submitted the day it ships).
5. Email the waitlist once (`SELECT email FROM waitlist`), then delete those rows.
6. Prove it live: `post-land-check`, then one sign-up with a real card of ours (Stripe's test cards do not work in live mode),
   cancel in the portal and refund it.

## 4. Running it

- A sign-up arrives as a row under **Studios > Sign-ups (pending hand-over)**. Build the studio from the Team page as today,
  then press "Mark handed over". The row shows the setup-fee state: if it says it was NOT queued, add the $500 (or $250)
  invoice item to that customer in Stripe by hand before day 15.
- Cancel before day 14: the trial ends with no charge. Cancel after: pause the studio, 30 days to download, then delete.
- Stripe down at sign-up: the page shows the waitlist message and nothing is charged. Stripe down for a webhook: Stripe retries.
- Daily cron (16:00 UTC) sends the day-7 and day-12 reminders (`site/wrangler.jsonc` `triggers.crons`).
