#!/usr/bin/env node
// Prints a one-time link that signs this browser in as the TEST member and opens /start while sign-up is closed,
// so the whole Stripe test-mode walk can be done on the live site (docs/OPERATIONS.md, "Form proofs").
//   cd ~/GitHub/boss-os && npm run -s vault:run -- node ~/GitHub/302-studios/scripts/start-test-link.mjs [--base https://preview.example]
// Exit 0: a link that opens the sign-up. 1: the site would show the waitlist anyway. 2: no key, or no answer.
// It never prints a key or a cookie.
import { pathToFileURL } from "node:url";
import { teamSign } from "../shared/teamSign.ts";

export async function startLink({ base = "https://my302studio.com", key, fetch: f = globalThis.fetch }) {
  if (!key) return { code: 2, lines: ["TEST_HARNESS_KEY is not set (run it through the vault: see the head of this script)."] };
  const path = "/team/test/start-link";
  let out;
  try {
    const res = await f(`${base}${path}`, { method: "POST", headers: await teamSign(key, "POST", path), redirect: "manual" });
    if (res.status !== 200) return { code: 2, lines: [`The site did not hand out a link (HTTP ${res.status}).`] };
    out = await res.json();
  } catch (e) {
    return { code: 2, lines: [`The site could not be reached: ${e.message}`] };
  }
  if (typeof out?.link !== "string") return { code: 2, lines: ["The site answered without a link."] };
  if (out.opens !== true) {
    return { code: 1, lines: ["That site would still show the waitlist: its Stripe key is not a test-mode key, or a Stripe setting is missing."] };
  }
  return {
    code: 0,
    lines: [
      out.link,
      `Open it in a private window (paste it into the address bar). It works once, until ${out.expiresAt}.`,
      `On the form, start the business name with "TEST " and use ${out.email.replace("+test-member@", "+test-302@")}.`,
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf("--base");
  const r = await startLink({ base: at > 0 ? new URL(process.argv[at + 1]).origin : undefined, key: process.env.TEST_HARNESS_KEY });
  (r.code ? console.error : console.log)(r.lines.join("\n"));
  process.exit(r.code);
}
