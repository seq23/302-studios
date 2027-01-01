---
title: "Use your own Claude (Anthropic) API key for the AI (optional)"
group: getting_started
screen: connect
last_checked: 2026-12-22
keywords: anthropic, claude, api key, own ai, captions, writing
fix: reconnect-anthropic
---

By default 302's AI account writes your captions and research. If you have your own Claude (Anthropic) account you can paste its API key instead, and most of your AI work is sent to Claude (Anthropic) under your account and its terms. Some work doesn't use your key: profile drafts from your accounts or from large documents use free AI models, and research and brand finding stay on OpenRouter. This is an API key, not a sign-in: you paste a key, you do not log in with Claude. It is optional, and Claude (Anthropic) bills you for what it uses.

## Get a key from Claude (Anthropic)

![Step 1](/help/screenshots/connect-anthropic-1.png)
<!-- mock: anthropic-keys -->
<!-- shared -->

Open platform.claude.com and find API keys. Tap **Create Key**, name it {{studio}}, and copy the key. It starts with sk-ant- and is usually shown only once.

## Paste it and tap Check key

![Step 2](/help/screenshots/connect-anthropic-2.png)
<!-- target: input[aria-label="Your own AI · Claude key"] -->
<!-- shared -->

In the dashboard open **Settings**, then **Connect accounts**, and find **Use your own AI account (optional)**. Paste the key under **Claude (Anthropic)** and tap **Check key**. The card turns green, and from now on the studio asks Claude (Anthropic) first, on its cheapest capable model. If the key ever fails (wrong key, out of credit), 302's AI answers instead, so nothing stops, and the card turns red and says why.

## Did this work?

If not, tap **No** below and we'll email your helper.
