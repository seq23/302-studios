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
