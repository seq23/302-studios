// Guard (c), studio brief §4 + §6: every studio logs in with the email one-time code, with ONE exception
// (owner's word 21 Dec 2026, "a sample studio needs to be open so anyone with a link can see it"): the sample
// studio (registry `demo: true`, DEMO_MODE "1", worker/lib/demo.ts). A non-demo config says AUTH_MODE "code" and
// no DEMO_MODE; the only way authMode() says "open" is DEMO_MODE "1"; and a demo config must be a studio that can
// reach nothing: fakes on, host demo.*, no key or secret var, no AI binding, no GitHub, no host keys, no own-account
// storage, one hourly cron. Neither the session middleware nor the login routes test for "open" anywhere else.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseJsonc } from "./studio-isolation.mjs";

const KEYISH = /(KEY|SECRET|TOKEN|PASSWORD|DISPATCH)/i;
const EMAILISH = /^(OWNER_EMAIL|DEVELOPER_EMAIL|NOTIFY_EMAIL|RESEND_FROM|STUDIO_EMAIL_FROM|PLATFORM_EMAIL_FROM)$/;

/** What a sample studio's block must look like. Returns problems. Pure. */
export function checkDemoBlock(where, block) {
  const problems = [];
  const v = block.vars ?? {};
  const host = (u) => {
    try {
      return new URL(u).hostname;
    } catch {
      return "";
    }
  };
  if (v.DEMO_MODE !== "1") problems.push(`${where}: a sample studio needs DEMO_MODE "1"`);
  if (v.AUTH_MODE !== "open") problems.push(`${where}: a sample studio's AUTH_MODE is "open" (is ${JSON.stringify(v.AUTH_MODE)})`);
  if (v.FAKE_SERVICES !== "1") problems.push(`${where}: a sample studio runs on fakes (FAKE_SERVICES "1")`);
  if (!/^demo\./.test(host(v.PUBLIC_BASE_URL ?? ""))) problems.push(`${where}: a sample studio lives only on a demo.* hostname (is ${JSON.stringify(v.PUBLIC_BASE_URL)})`);
  for (const r of block.routes ?? []) if (!/^demo\./.test(r.pattern ?? "")) problems.push(`${where}: route ${JSON.stringify(r.pattern)} is not demo.*`);
  if (block.ai) problems.push(`${where}: a sample studio has no AI binding`);
  if (v.GITHUB_REPO) problems.push(`${where}: a sample studio dispatches nothing (GITHUB_REPO must be "")`);
  if (v.HOST_KEYS) problems.push(`${where}: a sample studio reads no host key (HOST_KEYS)`);
  for (const [k, val] of Object.entries(v)) {
    if (KEYISH.test(k) && val) problems.push(`${where}: ${k} is a key-like var in a sample studio`);
    if (EMAILISH.test(k) && val) problems.push(`${where}: ${k} is set in a sample studio (nothing is sent)`);
  }
  const crons = block.triggers?.crons ?? [];
  if (crons.length !== 1 || crons[0] !== "0 * * * *") problems.push(`${where}: a sample studio runs one hourly reset cron (is ${JSON.stringify(crons)})`);
  return problems;
}

export function checkLogin(cfg, sources) {
  const problems = [];
  let items = 0;
  const blocks = [["top level", cfg.vars ?? {}], ...Object.entries(cfg.env ?? {}).map(([k, v]) => [`env.${k}`, v.vars ?? {}])];
  if (blocks.length < 2) problems.push("no studio envs to check (Rule 0)");
  for (const [where, vars] of blocks) {
    items++;
    if (vars.DEMO_MODE !== undefined) {
      problems.push(...checkDemoBlock(where, where === "top level" ? { vars } : cfg.env[where.replace("env.", "")]));
      continue;
    }
    if (vars.AUTH_MODE !== "code") problems.push(`${where}: AUTH_MODE must be "code" (is ${JSON.stringify(vars.AUTH_MODE)})`);
  }
  for (const [file, text] of Object.entries(sources)) {
    items++;
    if (/AUTH_MODE\s*[=:]\s*"?open/i.test(text)) problems.push(`${file}: sets AUTH_MODE open`);
    if (/=== ?"open"/.test(text) && /worker\//.test(file)) problems.push(`${file}: has an "open" login branch`);
  }
  const env = sources["worker/env.ts"] ?? "";
  if (!/export const authMode = \(env\?: Pick<Env, "DEMO_MODE">\): "code" \| "open" => \(env\?\.DEMO_MODE === "1" \? "open" : "code"\);/.test(env)) problems.push('worker/env.ts: authMode() must be "open" only when DEMO_MODE is "1", else "code"');
  return { items, problems };
}

export default async function ({ root }) {
  const studio = await import(pathToFileURL(path.join(root, "scripts", "studio.mjs")).href);
  const cfg = parseJsonc(studio.effectiveWranglerText(root));
  const files = ["worker/env.ts", "worker/lib/auth.ts", "worker/routes/auth.ts", ".dev.vars.example", "tests/e2e/serve.sh", "playwright.config.ts", ".github/workflows/e2e.yml", ".github/workflows/deploy.yml", ".github/workflows/check.yml"];
  const sources = {};
  for (const f of files) sources[f] = await readFile(path.join(root, f), "utf8").catch(() => "");
  const res = checkLogin(cfg, sources);
  // the sample studio is never in the pretend registry: its own generated block is checked beside it
  const demoText = studio.demoWranglerText(root);
  if (demoText) {
    const d = checkLogin(parseJsonc(demoText), sources);
    res.items += d.items;
    res.problems.push(...d.problems.filter((p) => !res.problems.includes(p)));
  }
  return res;
}
