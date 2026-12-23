#!/usr/bin/env node
// Reruns the open post-deploy form proofs (PRs #6 #18 #20 #68 #73) on the live team site and a TEST studio, as
// marked TEST submissions, without anybody typing an emailed code (docs/OPERATIONS.md, "Form proofs").
//   cd ~/GitHub/boss-os && npm run -s vault:run -- node ~/GitHub/302-studios/scripts/form-proof.mjs [--only 6,18] [--studio studio2]
// Exit 0: every proof passed. 1: a proof failed. 2: nothing could be proven (no key, or the harness did not answer).
// It prints what was expected and what was seen; never a key, cookie or code.
import { pathToFileURL } from "node:url";
import { teamSign } from "../shared/teamSign.ts";

export const PROOFS = ["6", "18", "20", "68", "73"];
const PROOF_STUDIO = "TEST Form Proof";
const FAKE_KEY = "TEST-form-proof-not-a-real-key";
// A 1x1 PNG: the logo the hand-over form is proven with.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

class Stop extends Error {}

function proof() {
  const steps = [];
  const see = (what, want, saw) => {
    const ok = saw === want;
    steps.push({ what, want: String(want), saw: String(saw), ok });
    return ok;
  };
  return { steps, see, need: (what, want, saw) => { if (!see(what, want, saw)) throw new Stop(); } };
}

export async function runProofs({ base = "https://my302studio.com", key, only = PROOFS, studio, fetch: f = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now() }) {
  if (!key) return { available: false, why: "TEST_HARNESS_KEY is not set (run it through the vault: see the head of this script).", proofs: [] };
  const origin = new URL(base).origin;
  const signed = async (method, path) => f(`${base}${path}`, { method, headers: await teamSign(key, method, path), redirect: "manual" });
  const send = (method, url, headers = {}, body) => f(url, { method, headers, body, redirect: "manual" });
  // The site's forms are posted as a browser posts them: urlencoded, with this site's Origin.
  const form = (path, fields, cookie = "") => send("POST", `${base}${path}`, { origin, "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}) }, new URLSearchParams(fields).toString());
  const page = (path, cookie) => send("GET", `${base}${path}`, { cookie });
  const where = (r) => `${r.status} ${r.headers.get("location") ?? ""}`.trim();
  const cookieOf = (r) => (r.headers.get("set-cookie") ?? "").split(";")[0];
  // The TEST addresses come from the site (they are built on a deploy-time secret, so never written here).
  const harness = async () => {
    const r = await signed("GET", "/team/test/studios");
    return r.status === 200 ? await r.json() : null;
  };
  const studios = async () => (await harness())?.studios ?? null;

  let found = null;
  try {
    found = await harness();
  } catch {
    /* reported below */
  }
  if (!found) return { available: false, why: "The test harness did not answer (not deployed yet, or the key on the site differs, or it has no DEVELOPER_EMAIL). Nothing was submitted.", proofs: [] };

  const { studios: list, owner: ownerAddress, member: memberAddress } = found;
  const session = async (p, role) => {
    const r = await signed("POST", `/team/test/session?role=${role}`);
    p.need(`TEST ${role} session`, 200, r.status);
    return (await r.json()).cookie;
  };
  const freeUntil = new Date(now + 60 * 86_400_000).toISOString().slice(0, 10);
  const online = list.filter((s) => s.status === "live" || s.status === "invited");
  const target = studio ? online.find((s) => s.slug === studio) : online.find((s) => s.name !== PROOF_STUDIO);
  const needStudio = (p) => p.need("a TEST studio that is online", true, !!target);

  // #6: the team login and the admin forms, on the TEST member only.
  async function p6(p) {
    const owner = await session(p, "owner");
    const admin = (path, fields) => form(`/team/admin/${path}`, fields, owner);
    try {
      p.see("a real-person target is refused (nobody@example.com)", 403, (await admin("role", { email: "nobody@example.com", role: "member" })).status);
      await admin("remove", { email: memberAddress }); // left over from a run that stopped half way
      p.need("admin add", "303 /team/admin?m=added", where(await admin("add", { email: memberAddress, role: "member" })));
      p.need("admin role to owner", "303 /team/admin?m=role", where(await admin("role", { email: memberAddress, role: "owner" })));
      p.need("admin role to member", "303 /team/admin?m=role", where(await admin("role", { email: memberAddress, role: "member" })));
      const asked = await form("/team/request", { email: memberAddress });
      p.need("request a login code (form asks for it)", "200 code step", `${asked.status} ${(await asked.text()).includes('name="code"') ? "code step" : "no code step"}`);
      const got = await signed("POST", "/team/test/code");
      p.need("TEST code for the verify form", 200, got.status);
      const verified = await form("/team/verify", { email: memberAddress, code: (await got.json()).code });
      p.need("verify the code", "303 /team/plan", where(verified));
      const member = cookieOf(verified);
      p.need("signed in: /team/plan", 200, (await page("/team/plan", member)).status);
      p.need("admin remove", "303 /team/admin?m=removed", where(await admin("remove", { email: memberAddress })));
      p.see("the removed member is signed out", 401, (await page("/team/plan", member)).status);
    } finally {
      await admin("remove", { email: memberAddress });
      p.see("owner logout", "303 /team", where(await form("/team/logout", {}, owner)));
    }
  }

  // #18: pause, resume, delete (30 days away) and cancel on a TEST studio, read back on the studio itself.
  async function p18(p) {
    needStudio(p);
    const owner = await session(p, "owner");
    // /api/me with no cookie: 401 when open, 423 when paused. The studio caches that for up to 30 seconds.
    const me = async () => (await send("GET", `${target.url}/api/me`)).status;
    const settles = async (what, want) => {
      let saw = await me();
      for (let i = 0; i < 15 && saw !== want; i++) {
        await sleep(5000);
        saw = await me();
      }
      p.need(`${target.slug} ${what}: /api/me`, want, saw);
    };
    const act = async (action, extra = {}) => p.need(`${action} ${target.slug}`, `303 /team/studios?m=${action}`, where(await form("/team/studios/act", { slug: target.slug, action, ...extra }, owner)));
    p.see("a real studio action is refused (the demo)", 403, (await form("/team/studios/act", { slug: "demo", action: "resume" }, owner)).status);
    p.need(`${target.slug} is open before we start (a paused studio is left alone)`, 401, await me());
    let restored = false;
    try {
      await act("pause");
      await settles("paused", 423);
      await act("resume");
      await settles("resumed", 401);
      await act("delete", { confirm: target.slug });
      await settles("set to delete", 423);
      await act("cancel_delete");
      await act("resume");
      await settles("resumed after cancel", 401);
      restored = true;
    } finally {
      if (!restored) {
        await form("/team/studios/act", { slug: target.slug, action: "cancel_delete" }, owner);
        p.see("cleanup: resume after a stopped run", "303 /team/studios?m=resume", where(await form("/team/studios/act", { slug: target.slug, action: "resume" }, owner)));
      }
    }
  }

  // #20: the Setup and Connect key forms, with a key that is not real, so nothing is ever stored.
  async function p20(p) {
    needStudio(p);
    const r = await signed("POST", `/team/test/studio-session?slug=${target.slug}`);
    p.need("TEST studio session", 200, r.status);
    const { cookie, url } = await r.json();
    const get = (path) => send("GET", `${url}${path}`, { cookie });
    const post = (path, body) => send("POST", `${url}${path}`, { cookie, origin: url, "content-type": "application/json" }, JSON.stringify(body));
    const buffer = async () => {
      const c = await get("/api/connections");
      if (c.status !== 200) return `HTTP ${c.status}`;
      const rows = await c.json();
      return (Array.isArray(rows) ? rows : (rows.connections ?? [])).find((x) => x.service === "buffer")?.status ?? "none";
    };
    p.need("signed in: /api/me", 200, (await get("/api/me")).status);
    const before = await buffer();
    p.need("no Buffer key already there (a saved one, working or not, is left alone)", true, before === "none" || before === "disconnected");
    try {
      p.see("Connect key form, a fake key", 422, (await post("/api/connections/buffer/key", { key: FAKE_KEY })).status);
      p.see("Setup test form, a fake key", 422, (await post("/api/setup/buffer/test", { fields: { key: FAKE_KEY } })).status);
      p.see("Setup save form, a fake key", 422, (await post("/api/setup/buffer/save", { fields: { key: FAKE_KEY } })).status);
      p.see("an AI-costing route is refused", 403, (await post("/api/setup/brief/retry", {})).status);
    } finally {
      p.see("Setup remove form", 200, (await post("/api/setup/buffer/remove", {})).status);
      p.see("Buffer left not connected", "disconnected", await buffer());
      await post("/api/auth/logout", {});
    }
  }

  // /team/new, once per run: the one TEST studio, with colour, logo, rights tick and founding tester.
  let handedOver = null;
  function newStudio() {
    handedOver ??= (async () => {
      const p = proof();
      try {
        const owner = await session(p, "owner");
        const d = new FormData();
        for (const [k, v] of Object.entries({ name: PROOF_STUDIO, email: ownerAddress, request_id: "test-form-proof-v1", accent_text: "#1a73e8", founding_tester: "yes", free_until: freeUntil, logo_rights: "yes" })) d.set(k, v);
        d.set("logo", new Blob([Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0))], { type: "image/png" }), "TEST-logo.png");
        const encoded = new Response(d);
        const body = new Uint8Array(await encoded.arrayBuffer());
        const r = await send("POST", `${base}/team/new`, { origin, cookie: owner, "content-type": encoded.headers.get("content-type"), "content-length": String(body.length) }, body);
        const at = where(r);
        p.need("/team/new accepted (a repeat is the same studio)", true, at === "303 /team/studios?m=started" || at === "303 /team/studios?m=already");
        const made = (await studios())?.find((s) => s.name === PROOF_STUDIO);
        p.need("the TEST studio is listed", true, !!made);
        p.see("its brand colour was saved", "#1a73e8", made.accent);
        p.see("its founding-tester date was saved", true, /^\d{4}-\d{2}-\d{2}$/.test(made.freeUntil ?? ""));
      } catch (e) {
        if (!(e instanceof Stop)) p.see("/team/new ran", "no error", e.message);
      }
      return p.steps;
    })();
    return handedOver;
  }

  // #68: the colour and rights fields on /team/new, and Edit brand on a TEST studio (put back afterwards).
  async function p68(p) {
    p.steps.push(...(await newStudio()));
    needStudio(p);
    const owner = await session(p, "owner");
    const brand = (accent, until) => form("/team/studios/brand", { slug: target.slug, name: target.name, accent_text: accent, tester_form: "1", founding_tester: until ? "yes" : "", free_until: until }, owner);
    const read = async () => (await studios())?.find((s) => s.slug === target.slug);
    try {
      p.need("Edit brand saved and its redeploy started", "303 /team/studios?m=brand", where(await brand("#2255aa", freeUntil)));
      const after = await read();
      p.see("the new colour is stored", "#2255aa", after?.accent);
      p.see("the tester date is stored", freeUntil, after?.freeUntil);
    } finally {
      await brand(target.accent ?? "", target.freeUntil ?? "");
      const back = await read();
      p.see("the studio's colour is put back", target.accent ?? null, back?.accent ?? null);
      p.see("its tester date is put back", target.freeUntil ?? null, back?.freeUntil ?? null);
    }
  }

  // #73: the founding-tester fields on /team/new.
  async function p73(p) {
    p.steps.push(...(await newStudio()));
  }

  const run = { 6: p6, 18: p18, 20: p20, 68: p68, 73: p73 };
  const proofs = [];
  for (const id of only) {
    const p = proof();
    try {
      if (!run[id]) p.need("a known proof", true, false);
      await run[id](p);
    } catch (e) {
      if (!(e instanceof Stop)) p.see("the proof ran", "no error", e.message);
    }
    proofs.push({ pr: id, pass: p.steps.length > 0 && p.steps.every((s) => s.ok), steps: p.steps });
  }
  return { available: true, studio: target?.slug ?? null, to: [memberAddress, ownerAddress], proofs };
}

export function report(out) {
  if (!out.available) return `NOT PROVEN: ${out.why}`;
  const lines = [];
  for (const p of out.proofs) {
    lines.push(`PR #${p.pr}: ${p.pass ? "PASS" : "FAIL"}`);
    for (const s of p.steps) lines.push(`  ${s.ok ? "ok  " : "FAIL"} ${s.what}: expected ${s.want}, saw ${s.saw}`);
  }
  if (out.proofs.some((p) => p.pr === "68")) lines.push("Then for #68: gh run list -R seq23/302-studios --workflow redeploy-studio.yml --limit 2");
  lines.push(`TEST emails go to ${out.to.join(" and ")} (subjects start "TEST:").`);
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const out = await runProofs({ base: arg("base") ?? "https://my302studio.com", key: process.env.TEST_HARNESS_KEY, only: arg("only")?.split(",") ?? PROOFS, studio: arg("studio") });
  console.log(report(out));
  process.exit(!out.available ? 2 : out.proofs.every((p) => p.pass) ? 0 : 1);
}
