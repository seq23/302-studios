#!/usr/bin/env node
// Proves that a failed setup report with a cause on a TEST hand-over shows "Cause:" on /team/studios (PR #91), on a
// LOCAL team site only: a fresh D1 in a temp folder, keys made up for this one run, no credential read, never the live site.
//   node scripts/cause-proof.mjs          (docs/OPERATIONS.md, "Form proofs"; CI: selftest-team-cause.yml)
// It goes the repo's own way: a TEST owner session (team/testHarness.ts), "TEST Form Proof" made at /team/new (no GitHub
// key locally, so nothing is started), the setup job's signed failed report, then the page itself.
// Exit 0: the "Cause:" line was on the page. 1: it was not. 2: the local site did not start.
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { teamSign } from "../shared/teamSign.ts";

const STUDIO = "TEST Form Proof";
export const CAUSE = "TEST cause: storage said no [code: 10000]";

class Stop extends Error {}
const need = (ok, why) => {
  if (!ok) throw new Stop(why);
};

export async function causeProof({ base, harnessKey, adminKey, fetch: f = globalThis.fetch }) {
  try {
    const { protocol, hostname, origin } = new URL(base);
    need(["localhost", "127.0.0.1"].includes(hostname) && /^https?:$/.test(protocol), "Only a local site: this writes a failed report, so it never runs against a real one.");
    const signed = async (key, method, p, body) => f(`${origin}${p}`, { method, headers: await teamSign(key, method, p), body, redirect: "manual" });

    const session = await signed(harnessKey, "POST", "/team/test/session?role=owner");
    need(session.status === 200, `No TEST owner session (HTTP ${session.status}).`);
    const { cookie } = await session.json();
    const harness = async () => {
      const r = await signed(harnessKey, "GET", "/team/test/studios");
      need(r.status === 200, `The test harness did not answer (HTTP ${r.status}).`);
      return r.json();
    };

    const form = new FormData();
    for (const [k, v] of Object.entries({ name: STUDIO, email: (await harness()).owner, request_id: "test-cause-proof-v1" })) form.set(k, v);
    const encoded = new Response(form);
    const bytes = new Uint8Array(await encoded.arrayBuffer());
    const made = await f(`${origin}/team/new`, { method: "POST", headers: { origin, cookie, "content-type": encoded.headers.get("content-type"), "content-length": String(bytes.length) }, body: bytes, redirect: "manual" });
    need(made.status === 303, `/team/new did not take the TEST studio (HTTP ${made.status}).`);
    const studio = (await harness()).studios.find((s) => s.name === STUDIO);
    need(studio, "The TEST studio is not listed.");

    const page = async () => {
      const r = await f(`${origin}/team/studios`, { headers: { cookie }, redirect: "manual" });
      need(r.status === 200, `/team/studios did not open (HTTP ${r.status}).`);
      return r.text();
    };
    need(!(await page()).includes("Cause:"), "The page already says Cause: before any report, so it would prove nothing.");

    const report = JSON.stringify({ state: "failed", step: "deploy", stop: "DEPLOY_FAILED", cause: CAUSE });
    const hash = createHash("sha256").update(report).digest("hex");
    const took = await signed(adminKey, "POST", `/api/team/registry/${studio.slug}/status?h=${hash}`, report);
    need(took.status === 200, `The failed report was refused (HTTP ${took.status}).`);

    const line = /<p class="sub">Cause: <code>([^<]*)<\/code><\/p>/.exec(await page());
    need(line?.[1] === CAUSE, `No "Cause:" line with the reported cause on /team/studios for ${studio.slug}.`);
    return { code: 0, lines: [`CAUSE-ON-PAGE Cause: ${line[1]}`, `(${studio.slug} "${STUDIO}", local /team/studios, TEST owner session)`] };
  } catch (e) {
    return { code: 1, lines: [`CAUSE-NOT-PROVEN ${e instanceof Stop ? e.message : `the proof broke: ${e.message}`}`] };
  }
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer().on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const tmp = mkdtempSync(path.join(tmpdir(), "cause-proof-"));
  const wrangler = path.join(root, "node_modules/.bin/wrangler");
  const config = ["--config", path.join(root, "site/wrangler.jsonc")];
  // No Cloudflare sign-in of any kind: everything below is local.
  const env = { PATH: process.env.PATH, HOME: tmp, WRANGLER_SEND_METRICS: "false", CI: "1" };
  let server;
  let log = "";
  try {
    const migrated = spawnSync(wrangler, ["d1", "migrations", "apply", "my302studio-team", "--local", "--persist-to", tmp, ...config], { env, encoding: "utf8", timeout: 120_000 });
    if (migrated.status !== 0) return { code: 2, lines: ["CAUSE-NOT-PROVEN the local database did not migrate:", `${migrated.stdout}${migrated.stderr}`.slice(-2000)] };
    const keys = { TEST_HARNESS_KEY: randomBytes(32).toString("hex"), TEAM_ADMIN_KEY: randomBytes(32).toString("hex"), TEAM_SESSION_SECRET: randomBytes(32).toString("hex") };
    const vars = { ...keys, DEVELOPER_EMAIL: "dev@example.test", TEAM_SEED: "owner@example.test", FAKE_SERVICES: "1" };
    const envFile = path.join(tmp, "vars.env");
    writeFileSync(envFile, Object.entries(vars).map(([k, v]) => `${k}=${v}\n`).join(""), { mode: 0o600 });
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    // --local-upstream: without it wrangler dev hands the Worker the live route's hostname.
    server = spawn(wrangler, ["dev", ...config, "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(await freePort()), "--local-upstream", `127.0.0.1:${port}`, "--persist-to", tmp, "--env-file", envFile], { env, detached: true });
    for (const s of [server.stdout, server.stderr]) s.on("data", (d) => (log += d));
    for (let i = 0; i < 90; i++) {
      if (server.exitCode !== null) break;
      if (await fetch(`${base}/team`).then((r) => r.status === 200, () => false)) return await causeProof({ base, harnessKey: keys.TEST_HARNESS_KEY, adminKey: keys.TEAM_ADMIN_KEY });
      await new Promise((r) => setTimeout(r, 1000));
    }
    return { code: 2, lines: ["CAUSE-NOT-PROVEN the local team site did not start:", log.slice(-2000)] };
  } finally {
    // The whole group: wrangler runs workerd as its own child.
    if (server?.pid && server.exitCode === null) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = await main();
  console.log(r.lines.join("\n"));
  // A notice is readable on the run without a sign-in.
  if (process.env.GITHUB_ACTIONS === "true" && r.code === 0) console.log(`::notice title=CAUSE-ON-PAGE::${r.lines[0]}`);
  process.exit(r.code);
}
