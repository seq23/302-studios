# Costs, and who signs up for what

Last checked: 31 Dec 2026. List prices were read that week on each company's own pricing page.
Lines marked *estimate* are ours until studio1 runs real videos. This file is the one source: the team
page on my302studio.com (see `PLAN.md`, step 6) shows this text, never a second copy.

**302 pays $5 a month with the studios empty, and about $20 to $24 with all ten busy and full.** A customer can
start at $0.

## What 302 pays, for all ten studios together

| Item | Cost | Price it comes from |
| --- | --- | --- |
| Cloudflare base: hosting, databases, 3,000 emails | $5 a month | [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [email](https://developers.cloudflare.com/email-service/platform/pricing/): more email is $0.35 per 1,000 |
| File storage, up to 40 GB per client | Up to about $7 a month | [R2](https://developers.cloudflare.com/r2/pricing/): 10 GB free, then $0.0185 per GB a month from 2027 ($0.015 before), so a full 40 GB client is about 74 cents |
| Video cutting, at 4 uploads per client | $4 to $8 a month (*estimate*) | [Containers](https://developers.cloudflare.com/containers/pricing/): about 10 to 20 cents a video |
| AI that can't train on client footage | About $4 a month (*estimate*) | About 10 cents an upload |
| OpenRouter credit | $10 once, plus a 5.5% fee | [OpenRouter](https://openrouter.ai/pricing): lifts free AI from 50 to 1,000 requests a day |

The studios warn 302 when the month reaches $20 (to be built, `PLAN.md` gap 4).

## Who signs up for what

| Platform | 302 | Customer |
| --- | --- | --- |
| Cloudflare | Has the account; needs the $5 plan and file storage turned on | Nothing |
| OpenRouter (AI) | One account | Nothing |
| Google (YouTube uploads and numbers) | Nothing new: the existing Google web client is shared by every studio (PLAN.md item 8) | Clicks "Connect YouTube" |
| Firecrawl and Hunter (brand research) | One free account each, shared by all ten | Nothing |
| Stripe (self-serve sign-up and billing, not live yet) | One account in the name of 302 Digital Advisory LLC; no monthly fee, Stripe's standard card fee comes out of each payment (check stripe.com/pricing at flip). Setup: `STRIPE-SETUP.md` | Pays by card: $50 a month, $500 setup on day 15 ($250 with a tester code) |
| Meta and Pinterest (extra stats, direct posting) | Later: one free app each; both need approval | Clicks "Connect" |
| Buffer (posting) | Nothing | **Required.** Free for 3 channels with 10 scheduled posts each, then $5 a month per channel |
| Their social accounts | Nothing | Their own; YouTube needs phone verification for videos over 15 minutes |
| ElevenLabs (their cloned voice) | Nothing | Optional, from $6 a month |
| Higgsfield (moving photos) | Nothing | Optional, from $19 a month |

So a customer needs only Buffer and their own channels. A busy client on three paid Buffer channels pays
Buffer $15 a month.

**Not used for clients:** Resend (Cloudflare sends the email), GitHub Actions (its terms bar running a
commercial service on the free machines) and Hugging Face (photo videos use the slow zoom instead).

## Know before you quote a client

- **Not built yet:** today's setup screen still asks each studio for up to 14 services. `PLAN.md` gap 5
  moves most of them to 302.
- **Tightest limit:** Hunter's free plan is 50 credits a month, about 5 per studio. The next plan is $49 a
  month, so we stay on free. Firecrawl's free plan is 1,000 credits a month, also shared.
- Recheck the prices, and the date at the top, before quoting anyone.
