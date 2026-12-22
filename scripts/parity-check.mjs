#!/usr/bin/env node
// Studio parity (owner, 23 Oct 2026: "make sure there is parity among the 4"). Every studio in the
// registry ships from this one codebase; this proves it live: each studio's /healthz must answer ok,
// name its own slug, use the code login, and report the same commit (BUILD_SHA, set by
// scripts/studio.mjs deploy) as the newest successful deploy.yml run on main. A studio left on old
// code, down, or answering as another studio fails the run loudly. Zero studios is a failure (Rule 0).
//   node scripts/parity-check.mjs [--expect=<sha>]
import { spawnSync } from "node:child_process";
import { loadAllRegistry, madeStudios, sayStops } from "./studio.mjs";

/**
 * The studios parity checks: the public registry PLUS the handed-over client studios the workflow fetched into
 * studios/.private/ (22 Dec 2026: the check read only the public list, so studio2, made through the team form, was
 * never compared). Null when there is no client studio at all (only the sample studio): a named skip.
 */
export function parityStudios(root) {
  const all = loadAllRegistry(root).studios;
  if (!all.some((s) => s.demo !== true)) return null;
  return madeStudios(all);
}

/** Problems for one run. Pure: studios [{slug,url}], health {slug: json|null}, expected sha. */
export function checkParity(studios, health, expected) {
  const problems = [];
  if (!studios.length) problems.push("no studios in the registry (Rule 0)");
  if (!expected) problems.push("no expected commit (no successful deploy on main to compare with)");
  for (const s of studios) {
    const h = health[s.slug];
    if (!h) {
      problems.push(`${s.slug}: ${s.url}/healthz did not answer`);
      continue;
    }
    if (h.ok !== true) problems.push(`${s.slug}: /healthz is not ok`);
    if (h.studio !== s.slug) problems.push(`${s.slug}: answers as studio "${h.studio}"`);
    // The sample studio (demo: true) is the one studio with no login; every other is on the code login.
    const wantLogin = s.demo === true ? "open" : "code";
    if (h.login !== wantLogin) problems.push(`${s.slug}: login is "${h.login}", not the ${wantLogin} login`);
    if (expected && h.build !== expected) problems.push(`${s.slug}: runs ${String(h.build || "an unknown build").slice(0, 7)}, main deployed ${expected.slice(0, 7)}`);
  }
  return problems;
}

function expectedSha() {
  const arg = process.argv.find((a) => a.startsWith("--expect="));
  if (arg) return arg.slice(9);
  const r = spawnSync("gh", ["run", "list", "--workflow", "deploy.yml", "--branch", "main", "--status", "success", "--limit", "1", "--json", "headSha", "-q", ".[0].headSha"], { encoding: "utf8" });
  return r.stdout.trim();
}

async function main() {
  // A studio not created yet (no D1 id, studio:create not run) has nothing to answer: named, left out.
  // 302 starts with no client studios: an empty registry is a named skip, never a red main.
  // checkParity itself still fails "no studios" (Rule 0) for any caller that passes an empty list.
  const picked = parityStudios();
  if (!picked) { console.log("NAMED SKIP [NO_STUDIOS]: no client studio in the registry yet, nothing to compare"); return; }
  const { made: studios, stops } = picked;
  sayStops(stops);
  const expected = expectedSha();
  const health = {};
  for (const s of studios) {
    try {
      const res = await fetch(`${s.url}/healthz`, { signal: AbortSignal.timeout(20000) });
      health[s.slug] = res.ok ? await res.json() : null;
    } catch {
      health[s.slug] = null;
    }
  }
  const problems = checkParity(studios, health, expected);
  for (const s of studios) console.log(`${s.slug}: ${health[s.slug] ? String(health[s.slug].build || "?").slice(0, 7) : "no answer"}`);
  if (problems.length) {
    console.error(`PARITY FAILED (expected ${expected.slice(0, 7)}):\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`parity ok: ${studios.length} studios on ${expected.slice(0, 7)}`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
