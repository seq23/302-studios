// The team site goes out from deploy.yml on every main push (it used to wait for a hand deploy from the Mac,
// so landed team-page fixes were not live). On GitHub it uses the repo's 302 token; on the Mac, the 302 sign-in.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

describe("team site deploys from GitHub", () => {
  it("deploy.yml runs deploy:site after every studio, with the 302 token, in reviewed-main", () => {
    const y = read(".github/workflows/deploy.yml");
    expect(y).toContain("environment: reviewed-main");
    const all = y.indexOf("npm run deploy:all");
    const site = y.indexOf("npm run deploy:site");
    expect(all).toBeGreaterThan(-1);
    expect(site).toBeGreaterThan(all);
    expect(y.slice(site)).toContain("CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}");
  });
  it("deploy-site keeps the token only on GitHub, and still needs the Mac sign-in elsewhere", () => {
    const s = read("scripts/deploy-site.mjs");
    expect(s).toMatch(/GITHUB_ACTIONS === "true"/);
    expect(s).toMatch(/if \(!ci\) delete env\.CLOUDFLARE_API_TOKEN/);
    expect(s).toMatch(/if \(!ci && !run\(bin, \["whoami"\]/);
  });
});
