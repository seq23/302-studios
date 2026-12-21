// Publish the front page (site/) to 302's own Cloudflare account, from committed main only.
// Uses the separate 302 sign-in (~/.config/302-cloudflare), never the developer's default one.
import { spawnSync } from "node:child_process";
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
const env = { ...process.env, HOME: path.join(homedir(), ".config", "302-cloudflare"), CLOUDFLARE_ACCOUNT_ID: ACCOUNT };
delete env.CLOUDFLARE_API_TOKEN;
const bin = process.env.WRANGLER || path.resolve("node_modules/.bin/wrangler");
if (!run(bin, ["whoami"], { env }).stdout?.includes(ACCOUNT)) stop("the 302 Cloudflare sign-in is missing; run wrangler login with HOME=~/.config/302-cloudflare");
const d = run(bin, ["deploy"], { env, cwd: "site", stdio: "inherit" });
if (d.status !== 0) stop("the deploy failed");
const want = { "/": 200, "/privacy": 200, "/terms": 200, "/not-a-page": 404 };
for (let i = 0; i < 12; i++) {
  const got = await Promise.all(Object.keys(want).map((p) => fetch(HOST + p).then((r) => r.status).catch(() => 0)));
  if (Object.values(want).every((s, n) => s === got[n])) { console.log(`LIVE: ${HOST}`); process.exit(0); }
  await new Promise((r) => setTimeout(r, 5000));
}
stop("deployed, but the live pages did not all answer; check the domain in Cloudflare");
