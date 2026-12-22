#!/usr/bin/env node
// Before a deploy: read the handed-over client studios from my302studio.com (signed call) and write
// studios/.private/<slug>.json (gitignored). No TEAM_ADMIN_KEY is a named skip (nothing handed over can exist
// without the same key on the site); a key that is set but a fetch that fails is RED: a deploy that silently left
// out the client studios would later look like they were "not in the registry".
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchPrivateRegistry, writePrivateEntries } from "./lib/private-registry.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function fetchAndWrite({ env = process.env, root = ROOT, fetcher = fetch, say = console.log } = {}) {
  const key = (env.TEAM_ADMIN_KEY ?? "").trim();
  if (!key) {
    say("::warning::NAMED SKIP [NO_TEAM_ADMIN_KEY]: no TEAM_ADMIN_KEY in the reviewed-main environment, so handed-over client studios are not deployed (put it with the setup in docs/302/PLAN.md step 10)");
    return { skipped: true, written: [] };
  }
  const rows = await fetchPrivateRegistry({ key, fetcher });
  const written = writePrivateEntries(root, rows, { env, say });
  say(`handed-over studios: ${written.length}`);
  return { skipped: false, written };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  fetchAndWrite().catch((e) => {
    console.log(`::error::NAMED STOP [REGISTRY_UNREADABLE]: ${String(e?.message ?? e).slice(0, 160)}`);
    process.exit(1);
  });
}
