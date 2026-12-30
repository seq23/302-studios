#!/usr/bin/env node
// Make one handed-over client studio (the Actions job behind my302studio.com/team/new). Run by
// .github/workflows/provision-studio.yml with `node scripts/provision.mjs studioN`. It reads the studio's name from the
// site through a signed call (the repo is public and never holds it), runs the same create path as
// `npm run studio:create`, and reports each step back to the site's status page. It never prints the name or the
// invite link (Actions logs are public); the invite goes to the owner by the site's own mailer.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyBrandLogo } from "./lib/brand-logo.mjs";
import { SLUG_RE, fetchPrivateRegistry, signedCall, writePrivateEntries } from "./lib/private-registry.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Every key the run reads. Missing ones are a named stop before anything is created. */
export const REQUIRED_KEYS = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "TEAM_ADMIN_KEY", "PLATFORM_OPENROUTER_API_KEY", "GITHUB_DISPATCH_TOKEN", "DEVELOPER_EMAIL", "GH_TOKEN"];
export const missingKeys = (env) => REQUIRED_KEYS.filter((k) => !(env[k] ?? "").trim());

/** The stop code a failure at this step reports (the sentences are in site/src/team/handover.ts STOPS). */
export const STOP_FOR_STEP = { storage: "STORAGE_FAILED", deploy: "DEPLOY_FAILED", secrets: "SECRETS_FAILED", checking: "CHECK_FAILED" };

/**
 * Returns {ok, stop}. Never throws, never prints the name or the link. `createFn` is studio.mjs create (injected in tests).
 */
export async function provision(slug, { env = process.env, root = ROOT, fetcher = fetch, createFn, logoTools, say = console.log, sendInvite = env.SEND_INVITE !== "false" } = {}) {
  if (!SLUG_RE.test(slug ?? "")) return { ok: false, stop: "UNEXPECTED" };
  const missing = missingKeys(env);
  if (missing.length) {
    say(`NAMED STOP PREFLIGHT_KEYS: the run has no value for ${missing.join(", ")}. Nothing was made.`);
    // The status call needs the admin key; without it nothing can be reported (the site shows "stalled" after 45 minutes).
    if (!missing.includes("TEAM_ADMIN_KEY")) await report(env, slug, { state: "failed", stop: "PREFLIGHT_KEYS" }, fetcher, say);
    return { ok: false, stop: "PREFLIGHT_KEYS" };
  }
  const key = env.TEAM_ADMIN_KEY;
  try {
    const rows = await fetchPrivateRegistry({ key, fetcher });
    writePrivateEntries(root, rows, { only: slug, env, say });
  } catch (e) {
    const cause = String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 120);
    say(`NAMED STOP REGISTRY_UNREADABLE: ${cause}`);
    await report(env, slug, { state: "failed", stop: "REGISTRY_UNREADABLE", cause, run_url: runUrlOf(env) }, fetcher, say);
    return { ok: false, stop: "REGISTRY_UNREADABLE" };
  }
  let step = "starting";
  let result;
  try {
    await report(env, slug, { state: "creating", step: "starting" }, fetcher, say);
    result = await createFn(slug, {
      quiet: true,
      onStep: async (s, extra = {}) => {
        step = s;
        if (s === "live") await report(env, slug, { state: "live", d1_id: extra.d1_id }, fetcher, say);
        else await report(env, slug, { state: "creating", step: s, ...(extra.d1_id ? { d1_id: extra.d1_id } : {}) }, fetcher, say);
      },
    });
  } catch (e) {
    const stop = STOP_FOR_STEP[step] ?? "UNEXPECTED";
    const cause = String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 160);
    say(`NAMED STOP ${stop} (step ${step}): ${cause}`);
    // The same line the public log prints goes to the status page, with the run to read.
    await report(env, slug, { state: "failed", step: step in STOP_FOR_STEP ? step : undefined, stop, cause, run_url: runUrlOf(env) }, fetcher, say);
    return { ok: false, stop };
  }
  if (sendInvite && !result?.link) {
    say("NAMED STOP INVITE_NOT_SENT: the studio is live but made no invite link");
    return { ok: false, stop: "INVITE_NOT_SENT" };
  }
  // The client's logo goes into their studio before the invite is sent, so the first thing they open already has it.
  // Never fatal: a failed copy is logged and the studio keeps its name mark.
  try {
    if (logoTools) await copyBrandLogo(slug, { key, fetcher, say, ...logoTools });
    else say(`${slug}: logo not copied (no storage tools given); the studio shows its name`);
  } catch (e) {
    say(`${slug}: logo not copied (${String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 80)}); the studio shows its name`);
  }
  // A quiet repair of a studio that stopped half made (the workflow's `invite` box unticked): no email from this run.
  if (!sendInvite) {
    say(`${slug}: live, invite held (not sent by this run)`);
    return { ok: true, stop: null };
  }
  try {
    const r = await signedCall({ key, method: "POST", pathname: `/api/team/registry/${slug}/invite`, body: { link: result.link }, fetcher });
    if (!r.ok) throw new Error(`the site answered ${r.status}`);
  } catch (e) {
    say(`NAMED STOP INVITE_NOT_SENT: ${String(e?.message ?? e).slice(0, 80)}`);
    return { ok: false, stop: "INVITE_NOT_SENT" };
  }
  say(`${slug}: live and invited`);
  return { ok: true, stop: null };
}

/** This run's page on GitHub, from the variables Actions sets; undefined off Actions. */
export const runUrlOf = (env) => (env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : undefined);

async function report(env, slug, body, fetcher, say) {
  try {
    const r = await signedCall({ key: env.TEAM_ADMIN_KEY, method: "POST", pathname: `/api/team/registry/${slug}/status`, body, fetcher });
    if (!r.ok) say(`status update not accepted (${r.status})`);
  } catch {
    // The site is the only place a status shows; a failed update never stops the build, the page shows "stalled" later.
    say("status update could not be sent");
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { create, brandLogoTools } = await import("./studio.mjs");
  // Built when first used, after create() has made the studio's storage.
  const tools = () => brandLogoTools(process.argv[2]);
  const out = await provision(process.argv[2], { createFn: create, logoTools: { put: (...a) => tools().put(...a), sql: (q) => tools().sql(q) } });
  process.exit(out.ok ? 0 : 1);
}
