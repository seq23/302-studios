// Publish the front page (site/) to 302's own Cloudflare account, from committed main only.
// Uses the separate 302 sign-in (~/.config/302-cloudflare), never the developer's default one.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
const ACCOUNT = "a1810250cfca42bb1d203099bf7f286c";
const HOST = "https://my302studio.com";
const stop = (m) => { console.error(`NAMED STOP: ${m}`); process.exit(1); };
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: "utf8", ...opts });
const git = (...a) => run("git", a).stdout.trim();
if (git("status", "--porcelain")) stop("uncommitted changes; commit and merge first");
git("fetch", "-q", "origin", "main");
if (git("rev-parse", "HEAD") !== git("rev-parse", "origin/main")) stop("not on the latest main; only merged code is published");
// On GitHub (deploy.yml, reviewed-main) the repo's 302 deploy token is used; on the Mac, the separate 302 sign-in.
const onCi = (e = process.env) => e.GITHUB_ACTIONS === "true" && Boolean((e.CLOUDFLARE_API_TOKEN ?? "").trim());
const ci = onCi();
const env = ci ? { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT } : { ...process.env, HOME: path.join(homedir(), ".config", "302-cloudflare"), CLOUDFLARE_ACCOUNT_ID: ACCOUNT };
if (!ci) delete env.CLOUDFLARE_API_TOKEN;
const bin = process.env.WRANGLER || path.resolve("node_modules/.bin/wrangler");
if (!ci && !run(bin, ["whoami"], { env }).stdout?.includes(ACCOUNT)) stop("the 302 Cloudflare sign-in is missing; run wrangler login with HOME=~/.config/302-cloudflare");
// The team login needs its own D1 and two secrets on 302's account; none of them is created here.
if (readFileSync("site/wrangler.jsonc", "utf8").includes("TEAM_D1_NOT_CREATED")) stop("[TEAM_D1_NOT_CREATED] the team database does not exist yet; RUNBOOK \"Named stops\" has the create command, then put its id in site/wrangler.jsonc");
const have = run(bin, ["secret", "list", "--format", "json"], { env, cwd: "site" });
for (const name of ["TEAM_SESSION_SECRET", "TEAM_SEED"]) if (!(have.stdout || "").includes(`"${name}"`)) stop(`[TEAM_SECRET_MISSING] ${name} is not set on the site Worker; RUNBOOK "Named stops" has the command`);
// The hand-over form (/team/new) needs two more; without them the form says "cannot start setups yet" and the signed
// registry is closed, so the deploy still goes out (the team login must not wait on them) but says so, by name.
for (const name of ["TEAM_ADMIN_KEY", "PROVISION_DISPATCH_TOKEN"]) if (!(have.stdout || "").includes(`"${name}"`)) console.warn(`NAMED STOP [HANDOVER_SECRET_MISSING] ${name} is not set on the site Worker: /team/new cannot create studios until it is (RUNBOOK "Named stops")`);
const mig = run(bin, ["d1", "migrations", "apply", "my302studio-team", "--remote"], { env, cwd: "site", stdio: "inherit" });
if (mig.status !== 0) stop("the team database migrations did not apply; nothing was deployed");
const d = run(bin, ["deploy"], { env, cwd: "site", stdio: "inherit" });
if (d.status !== 0) stop("the deploy failed");
// /team answers with its login; the docs and admin never answer without a session (401); robots keeps /team out of search.
const want = { "/": 200, "/privacy": 200, "/terms": 200, "/not-a-page": 404, "/team": 200, "/team/plan": 401, "/team/costs": 401, "/team/admin": 401, "/team/studios": 401, "/team/new": 401, "/api/team/registry": 401 };
for (let i = 0; i < 12; i++) {
  const got = await Promise.all(Object.keys(want).map((p) => fetch(HOST + p).then((r) => r.status).catch(() => 0)));
  if (Object.values(want).every((s, n) => s === got[n])) { console.log(`LIVE: ${HOST}`); process.exit(0); }
  await new Promise((r) => setTimeout(r, 5000));
}
stop("deployed, but the live pages did not all answer; check the domain in Cloudflare");
