// The nightly sample-studio reset (.github/workflows/demo-reset.yml). Main was red from 23 Dec 2026: wrangler was
// called without the deploy config, so it used the committed placeholder account. These run the real script in a
// throwaway copy of the repo with a stand-in `npx` that records what wrangler would have been asked to do.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..", "..");
const FAKE_ACCOUNT = "0123456789abcdef0123456789abcdef";
const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A copy of what the script reads. The account pin is by hash, so the copy pins the made-up test account. */
function copy({ d1Id = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "demo-reset-test-"));
  made.push(dir);
  for (const rel of ["scripts", "studios", "engine/never-use.json"]) cpSync(path.join(ROOT, rel), path.join(dir, rel), { recursive: true });
  const script = path.join(dir, "scripts", "demo", "reset.mjs");
  const src = readFileSync(script, "utf8");
  const pinned = src.replace(/(ACCOUNT_SHA256 = ")[0-9a-f]{64}/, `$1${createHash("sha256").update(FAKE_ACCOUNT).digest("hex")}`);
  expect(pinned).not.toBe(src);
  writeFileSync(script, pinned);
  if (!d1Id) {
    const file = path.join(dir, "studios", "demo.json");
    const demo = JSON.parse(readFileSync(file, "utf8"));
    delete demo.d1.id;
    writeFileSync(file, JSON.stringify(demo));
  }
  mkdirSync(path.join(dir, "bin"));
  writeFileSync(path.join(dir, "bin", "npx"), `#!/bin/sh\necho "$@" >> "${dir}/npx.log"\necho "wrangler says no" >&2\nexit \${NPX_EXIT:-0}\n`);
  chmodSync(path.join(dir, "bin", "npx"), 0o755);
  return dir;
}

function reset(dir: string, { account = FAKE_ACCOUNT, npxExit = 0 } = {}) {
  const env: Record<string, string> = { PATH: `${path.join(dir, "bin")}:${process.env.PATH}`, HOME: dir, NPX_EXIT: String(npxExit) };
  if (account) env.CLOUDFLARE_ACCOUNT_ID = account;
  const run = spawnSync(process.execPath, [path.join(dir, "scripts", "demo", "reset.mjs"), "--remote-demo"], { env: env as NodeJS.ProcessEnv, encoding: "utf8" });
  const log = path.join(dir, "npx.log");
  return { code: run.status, out: run.stdout, err: run.stderr, npx: existsSync(log) ? readFileSync(log, "utf8") : "" };
}

describe("demo reset: the named stop stops", () => {
  it("no demo D1 yet: a warning, exit 0, wrangler never called", () => {
    const run = reset(copy({ d1Id: false }));
    expect(run.out).toMatch(/^::warning::NAMED STOP \[DEMO_NOT_CREATED\]/m);
    expect(run.code).toBe(0);
    expect(run.npx).toBe("");
  });
  it("no account id: a warning, exit 0, wrangler never called", () => {
    const run = reset(copy(), { account: "" });
    expect(run.out).toMatch(/^::warning::NAMED STOP \[DEMO_ACCOUNT_NOT_SET\]/m);
    expect(run.code).toBe(0);
    expect(run.npx).toBe("");
  });
});

describe("demo reset: with the D1 and the account", () => {
  it("wrangler reads the deploy config that names that account, on the demo database only", () => {
    const dir = copy();
    const run = reset(dir);
    expect(run.err).toBe("");
    expect(run.code).toBe(0);
    expect(run.npx).toMatch(/^wrangler d1 execute demo302-db --remote --env demo --file \S+demo\.sql --config wrangler\.deploy\.jsonc$/m);
    expect(readFileSync(path.join(dir, "wrangler.deploy.jsonc"), "utf8")).toContain(`"${FAKE_ACCOUNT}"`);
  });
  it("a reset that errors fails the run and shows wrangler's words", () => {
    const run = reset(copy(), { npxExit: 1 });
    expect(run.npx).toContain("d1 execute");
    expect(run.code).toBe(1);
    expect(run.out + run.err).not.toContain("NAMED STOP");
    expect(run.err).toContain("Command failed");
  });
  it("another account is still refused, loudly, before wrangler", () => {
    const run = reset(copy(), { account: "f".repeat(32) });
    expect(run.code).toBe(2);
    expect(run.err).toContain("not 302's account");
    expect(run.npx).toBe("");
  });
});
