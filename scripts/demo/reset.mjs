// Reset the public sample studio (demo.my302studio.com, Nova Bellamy's pretend studio) to its year of
// pretend data. Local: `npm run demo:reset -- --out file.sql` or `--local`. The one remote target is
// `--remote-demo`, and only the sample studio itself: the registry entry must be `demo: true` on
// demo.my302studio.com with Worker demo302studio, D1 demo302-db and DEMO_MODE "1", and the Cloudflare
// account in CLOUDFLARE_ACCOUNT_ID must be 302's own (its hash is pinned below; the id itself is never
// committed). Anything else, and an unset account, refuses with exit 2. Never a real studio.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FRIEND_NAMES_RE } from "../lib/friend-names.mjs";
import { yearSql } from "../seed-year.mjs";
import { parseJsonc } from "../validators/studio-isolation.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const TEN_GB = 10 * 1024 ** 3;
export const ACCOUNT_SHA256 = "c1d4ac43ce78d063fef546b012c6481a595728bc672c5f88710d2d8334764e9e";
export const DEMO_HOST = "demo.my302studio.com";
export const DEMO_WORKER = "demo302studio";
export const DEMO_D1 = "demo302-db";

const sha = (s) => createHash("sha256").update(String(s)).digest("hex");

/** Why this target may not be written, or null when it is the sample studio on 302's account. Pure. */
export function checkRemoteDemoTarget({ entry, cfg, accountId }) {
  if (!entry || entry.demo !== true) return "the registry entry is not a sample studio (demo: true)";
  if (entry.hostname !== DEMO_HOST) return `the hostname is ${entry.hostname ?? "missing"}, not ${DEMO_HOST}`;
  if (entry.worker !== DEMO_WORKER) return `the Worker is ${entry.worker ?? "missing"}, not ${DEMO_WORKER}`;
  if (entry.d1?.name !== DEMO_D1) return `the database is ${entry.d1?.name ?? "missing"}, not ${DEMO_D1}`;
  const env = cfg?.env?.[entry.slug];
  if (env?.vars?.DEMO_MODE !== "1") return "the generated config does not set DEMO_MODE 1 for this studio";
  if (env?.d1_databases?.[0]?.database_name !== DEMO_D1) return "the generated config points at another database";
  if (env?.routes?.[0]?.pattern !== DEMO_HOST) return "the generated config routes another hostname";
  if (!accountId) return "CLOUDFLARE_ACCOUNT_ID is not set (the sample is written only on 302's own account)";
  if (sha(accountId) !== ACCOUNT_SHA256) return "CLOUDFLARE_ACCOUNT_ID is not 302's account";
  return null;
}

const REAL_NAMES = new RegExp(`${FRIEND_NAMES_RE.source}|porch ?(&|and)? ?party|porchandparty|salt ?(&|and) ?stone|samplestudio|sample studio`, "i");

/** Every way the persona file could leak a real name or a real contact. Pure. */
export function checkPersona(persona, manifest, media) {
  const bad = [];
  const text = JSON.stringify(persona);
  const hit = text.match(REAL_NAMES);
  if (hit) bad.push(`the persona mentions "${hit[0]}"`);
  if (!/@[a-z0-9_]+\.demo$/.test(persona.tiktok ?? "")) bad.push("the TikTok handle must end .demo");
  if (!/@homecook\.demo$/.test(persona.compHandle ?? "") && !/\.demo$/.test(persona.compHandle ?? "")) bad.push("the competitor handle must end .demo");
  for (const k of ["contactEmail", "ownerEmail"]) if (!/@example\.com$/.test(persona[k] ?? "")) bad.push(`${k} must be @example.com`);
  for (const b of persona.brands ?? []) if (!/\(demo\)$/.test(typeof b === "string" ? b : b.name ?? "")) bad.push(`brand "${typeof b === "string" ? b : b.name}" does not end (demo)`);
  if (manifest) {
    const covers = manifest.covers ?? [];
    for (const m of media ?? []) if (!covers.some((c) => m.key.startsWith(c))) bad.push(`media key ${m.key} is not covered by the media manifest`);
    for (const s of manifest.sources ?? []) if (!s.url || !s.author || !s.licence || !s.date) bad.push(`manifest source ${s.file ?? "?"} lacks url, author, licence or date`);
  }
  return bad;
}

/** The sample's SQL: persona, sample media, baseline, and file sizes scaled so storage reads about `pct` of 10 GB. */
export function demoSql(now, persona, { ceiling = TEN_GB } = {}) {
  const probe = yearSql(now, { sample: true, persona, ceiling, fileScale: 1 });
  const want = (persona.storagePct ?? 41) / 100 * ceiling;
  const scale = probe.stats.bytes > 0 ? want / probe.stats.bytes / (ceiling / TEN_GB) : 1;
  return yearSql(now, { sample: true, persona, ceiling, fileScale: scale, baseline: true });
}

export function loadPersona(root = ROOT) {
  return JSON.parse(readFileSync(path.join(root, "scripts", "demo", "persona-nova.json"), "utf8"));
}
export function loadManifest(root = ROOT) {
  return JSON.parse(readFileSync(path.join(root, "scripts", "demo", "media-manifest.json"), "utf8"));
}

/** Why there is nothing to reset yet, as [code, words]; null when the reset can run. Not a failure: a person's step is open. */
export function remoteDemoNotReady({ entry, accountId }) {
  if (entry && !entry.d1?.id) return ["DEMO_NOT_CREATED", "the sample studio has no D1 yet, so nothing is reset; run npm run studio:create demo with 302's login"];
  if (!accountId) return ["DEMO_ACCOUNT_NOT_SET", "CLOUDFLARE_ACCOUNT_ID is not set, so nothing is reset"];
  return null;
}

function refuse(msg) {
  process.stderr.write(`demo:reset: ${msg}\n`);
  process.exit(2);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a === "--remote" || a === "--remote-sample" || a.startsWith("--env"))) refuse("only --out, --local or --remote-demo; never a real studio.");
  const persona = loadPersona();
  const { sql, stats, media } = demoSql(new Date(), persona);
  const problems = checkPersona(persona, loadManifest(), media);
  if (problems.length) refuse(`the persona failed its checks:\n - ${problems.join("\n - ")}`);
  const outIdx = args.indexOf("--out");
  if (outIdx >= 0) writeFileSync(args[outIdx + 1], sql);
  let target = null;
  let config = [];
  if (args.includes("--remote-demo")) {
    const studio = await import(pathToFileURL(path.join(ROOT, "scripts", "studio.mjs")).href);
    const reg = studio.loadRegistry(ROOT);
    const entry = reg.studios.find((s) => s.demo === true);
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    const notReady = remoteDemoNotReady({ entry, accountId });
    if (notReady) {
      process.stdout.write(`::warning::NAMED STOP [${notReady[0]}]: ${notReady[1]}\n`);
      return;
    }
    const why = checkRemoteDemoTarget({ entry, cfg: parseJsonc(studio.demoWranglerText(ROOT) ?? "{}"), accountId });
    if (why) refuse(`refusing --remote-demo: ${why}.`);
    // The committed wrangler.jsonc holds a public placeholder account that wins over the env (Cloudflare 7003):
    // wrangler reads the gitignored deploy config with 302's real account instead, as studio.mjs does.
    studio.writeDeployConfig(studio.loadAllRegistry(ROOT), ROOT, accountId);
    config = ["--config", studio.DEPLOY_CONFIG];
    target = ["--remote", "--env", entry.slug];
  } else if (args.includes("--local")) target = ["--local"];
  if (target) {
    const dir = mkdtempSync(path.join(tmpdir(), "demo-reset-"));
    const file = path.join(dir, "demo.sql");
    writeFileSync(file, sql);
    const db = target[0] === "--local" ? "creator-studios-dev-db" : DEMO_D1;
    execFileSync("npx", ["wrangler", "d1", "execute", db, ...target, "--file", file, ...config], { cwd: ROOT, stdio: "pipe", env: { ...process.env, CI: "1" } });
  }
  process.stdout.write(`${JSON.stringify({ ...stats, media: media.length, wrote: target ? target[0].slice(2) : "nothing" })}\n`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("demo/reset.mjs")) await main();
