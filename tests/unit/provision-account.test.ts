import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs, no types
import { accountProblem } from "../../scripts/studio.mjs";

// studio2's first hand-over (22 Dec 2026) stopped at storage: wrangler read the committed config's placeholder
// account and Cloudflare answered 7003. create() now writes the real config first and refuses the placeholder.
describe("the storage step never calls Cloudflare with the placeholder account", () => {
  it("the committed wrangler.jsonc is refused with a sentence that says what to set", () => {
    expect(accountProblem(readFileSync("wrangler.jsonc", "utf8"))).toMatch(/no Cloudflare account: set CLOUDFLARE_ACCOUNT_ID/);
  });
  it("a config with a real account passes", () => {
    expect(accountProblem('{ "account_id": "0123456789abcdef0123456789abcdef" }')).toBeNull();
  });
  it("create writes the handed-over config before its first storage call", () => {
    const src = readFileSync("scripts/studio.mjs", "utf8");
    const body = src.slice(src.indexOf("export async function create("));
    expect(body.indexOf("writeDeployConfig(loadAllRegistry())")).toBeGreaterThan(-1);
    expect(body.indexOf("writeDeployConfig(loadAllRegistry())")).toBeLessThan(body.indexOf("provisionStorage(s)"));
  });
});

// 22 Dec 2026: a studio deploy with CLOUDFLARE_ACCOUNT_ID set wrote the real account into the committed
// wrangler.jsonc (this repo is public). The committed file keeps the placeholder; only the gitignored deploy config
// gets the real account.
describe("the real Cloudflare account never lands in the committed wrangler.jsonc", () => {
  it("gen with CLOUDFLARE_ACCOUNT_ID set still writes the placeholder", async () => {
    const { execFileSync } = await import("node:child_process");
    execFileSync("node", ["scripts/studio.mjs", "gen"], { env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef" }, stdio: "ignore" });
    const text = readFileSync("wrangler.jsonc", "utf8");
    expect(text).not.toContain("0123456789abcdef0123456789abcdef");
    expect(accountProblem(text)).toMatch(/no Cloudflare account/);
  });
  it("the deploy config is written with the real account, 0600, and wrangler reads it", async () => {
    const { mkdtempSync, cpSync, statSync, existsSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    // @ts-expect-error plain .mjs, no types
    const { writeDeployConfig, loadRegistry, DEPLOY_CONFIG } = await import("../../scripts/studio.mjs");
    const root = mkdtempSync(path.join(tmpdir(), "acct-"));
    cpSync("studios", path.join(root, "studios"), { recursive: true });
    writeDeployConfig(loadRegistry(root), root, "0123456789abcdef0123456789abcdef");
    const file = path.join(root, DEPLOY_CONFIG);
    expect(readFileSync(file, "utf8")).toContain('"account_id": "0123456789abcdef0123456789abcdef"');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    writeDeployConfig(loadRegistry(root), root, "SET_302_ACCOUNT_ID");
    expect(existsSync(file)).toBe(false);
  });
});
