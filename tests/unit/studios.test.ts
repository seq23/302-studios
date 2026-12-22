// The studio registry (studios/<slug>.json) → separate studios, each with its own Worker, D1 and
// R2 (studio brief §1). Guards (a) sample studios carry no host identifier and (b) studio
// isolation, each proven negatively here: break the input, watch the check fail, keep the repo green.
import { describe, expect, it } from "vitest";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FIXTURE_ROOT, fixtureRegistry, fixtureWrangler } from "./helpers/registry";
import { dispatchBody } from "@worker/services/github";
import { envName, studioSlug } from "@worker/env";
// @ts-expect-error plain .mjs, no types
import { DEVELOPER_EMAIL_FILE, envBlock, loadRegistry, madeStudios, parseSecretList, PLATFORM_FROM, resolveSource, secretPlan, themeFor, withUrls, wranglerConfig, loadEffectiveRegistry } from "../../scripts/studio.mjs";
// @ts-expect-error plain .mjs validator, no types
import registryNoEmails, { checkRegistryText } from "../../scripts/validators/registry-no-emails.mjs";
// @ts-expect-error plain .mjs validator, no types
import noPersonalEmails, { checkText as checkPersonalText, localSecretEmails } from "../../scripts/validators/no-personal-emails.mjs";
// @ts-expect-error plain .mjs validator, no types
import noHostBrand, { findBrand } from "../../scripts/validators/no-host-brand.mjs";
// @ts-expect-error plain .mjs validator, no types
import sampleClean, { checkStudios } from "../../scripts/validators/sample-clean.mjs";
// @ts-expect-error plain .mjs validator, no types
import studioIsolation, { checkIsolation, parseJsonc } from "../../scripts/validators/studio-isolation.mjs";
// @ts-expect-error plain .mjs validator, no types
import studiosGenerated, { checkEntries, checkHostsUnique } from "../../scripts/validators/studios-generated.mjs";
// @ts-expect-error plain .mjs, no types
import { findIdentifiers, OWNER_KEY_NAMES } from "../../scripts/lib/owner-identifiers.mjs";
// @ts-expect-error plain .mjs, no types
import { FRIEND_NAMES } from "../../scripts/lib/friend-names.mjs";
// @ts-expect-error plain .mjs, no types
import { scan } from "../../scripts/bundle-scan.mjs";

const root = path.resolve(__dirname, "../..");
const reg = fixtureRegistry();
const wranglerText = fixtureWrangler();
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

describe("the registry", () => {
  it("the pretend registry has seven fixture studios (host-accounts and clients) at their own fixture URLs, none carrying an owner email", () => {
    const by = Object.fromEntries(reg.studios.map((s: { slug: string }) => [s.slug, s]));
    expect(Object.keys(by).sort()).toEqual(["clips", "fixfirst", "fixhost", "fixmail", "sample1", "sample2", "sample3"]);
    for (const s of reg.studios) expect(s, s.slug).toMatchObject({ hostname: `${s.slug}.fixture.example.test`, url: `https://${s.slug}.fixture.example.test` });
    // The pretend clips studio: clipping on, no D1 id yet (the way studio:create leaves a studio until it is made).
    expect(by.clips).toMatchObject({ kind: "host-accounts", theme: "slate", d1: { name: "fixture-clips-db" }, clipping: { on: true, running: true } });
    expect(by.clips.d1).not.toHaveProperty("id");
    // A host-accounts studio: the host's job runner and its three shared keys; clients carry none of that.
    expect(by.sample1).toMatchObject({ kind: "host-accounts", githubRepo: "example/fixture-host-repo", jobSecretOnHostRepo: true, hostKeys: ["OPENROUTER_API_KEY", "RESEND_API_KEY", "STUDIO_EMAIL_FROM"] });
    expect(Object.keys(by.sample1.hostSecrets).filter((k) => !k.startsWith("_")).sort()).toEqual(["GEMINI_API_KEY", "GITHUB_DISPATCH_TOKEN", "NOTIFY_EMAIL", "OPENROUTER_API_KEY", "RESEND_API_KEY", "STUDIO_EMAIL_FROM"]);
    for (const slug of ["sample2", "sample3"]) {
      expect(by[slug], slug).toMatchObject({ kind: "client", theme: "slate" });
      expect(by[slug], slug).not.toHaveProperty("githubRepo");
      expect(by[slug], slug).not.toHaveProperty("hostSecrets");
      expect(by[slug], slug).not.toHaveProperty("hostKeys");
    }
    for (const s of reg.studios) expect(s, s.slug).not.toHaveProperty("ownerEmail");
  });

  it("a studio not created yet (no D1 id) is left out of every --all run by name, never silently, and a registry with nothing made is refused", () => {
    const made = { slug: "a", d1: { name: "a-db", id: "1111" } };
    const fresh = { slug: "clips", d1: { name: "clips-db" } };
    const r = madeStudios([made, fresh]);
    expect(r.made.map((s: { slug: string }) => s.slug)).toEqual(["a"]);
    expect(r.stops).toHaveLength(1);
    expect(r.stops[0]).toMatch(/STUDIO_NOT_CREATED/);
    expect(r.stops[0]).toContain("npm run studio:create clips");
    expect(madeStudios([made]).stops).toEqual([]);
    expect(() => madeStudios([fresh])).toThrow(/Rule 0/);
    // the sample studio alone (not created yet) is a named stop, not a red main; a non-demo registry is still refused
    const demo = { slug: "demo", demo: true, d1: { name: "demo302-db" } };
    expect(madeStudios([demo]).made).toEqual([]);
    expect(madeStudios([demo]).stops[0]).toMatch(/STUDIO_NOT_CREATED/);
    // the live registry: every studio but the new clips studio has its D1
    const live = madeStudios(reg.studios);
    expect(live.made.length).toBe(reg.studios.length - live.stops.length);
    expect(live.made.map((s: { slug: string }) => s.slug)).toContain("fixhost");
  });

  it("wrangler.jsonc is exactly what the registry generates (validator studios-generated)", async () => {
    expect(wranglerText).toBe(wranglerConfig(reg));
    expect((await studiosGenerated({ root })).problems).toEqual([]);
  });

  it("each studio's env carries its own name, URL, theme and the code login; the theme names the studio", () => {
    for (const s of reg.studios) {
      const e = envBlock(s, reg.themes);
      expect(e.vars).toMatchObject({ APP_NAME: s.appName, STUDIO_SLUG: s.slug, PUBLIC_BASE_URL: s.url, FAKE_SERVICES: "0", AUTH_MODE: "code", ENV_NAME: "production" });
      // Its own hostname as a Workers Custom Domain; workers.dev kept on (it 301s); no owner email var.
      // A renamed studio keeps its old hostnames attached too (they 301 to the new one); no other route.
      expect(e.routes).toEqual([s.hostname, ...(s.previousHostnames ?? [])].map((pattern: string) => ({ pattern, custom_domain: true })));
      if (s.previousHostnames?.length) expect(e.vars.PREVIOUS_HOSTNAMES).toBe(s.previousHostnames.join(","));
      else expect(e.vars).not.toHaveProperty("PREVIOUS_HOSTNAMES");
      expect(e.workers_dev).toBe(true);
      expect(e.vars).not.toHaveProperty("OWNER_EMAIL");
      expect(JSON.parse(e.vars.STUDIO_THEME).wordmark.name).toBe(s.appName);
    }
    // Every fixture studio is on the neutral slate theme, and the theme names the studio (wordmark = its app name).
    for (const st of reg.studios) expect(themeFor(st, reg.themes).wordmark).toMatchObject({ name: st.appName });
  });

  it("job dispatches name the studio, so the workflow picks JOB_SHARED_SECRET_<SLUG>", () => {
    const b = dispatchBody({ STUDIO_SLUG: "fixhost", PUBLIC_BASE_URL: "https://fixhoststudio.example" }, "cut", { jobId: "job_1", nonce: "n", ts: 1, sig: "s" });
    expect(b.client_payload).toMatchObject({ studio: "FIXHOST", worker_url: "https://fixhoststudio.example" });
    expect(studioSlug({ STUDIO_SLUG: undefined })).toBe("dev");
    expect(envName({ ENV_NAME: "dev" })).toBe("dev");
    expect(envName({ ENV_NAME: "production" })).toBe("production");
    for (const f of ["job-cut.yml", "job-research.yml", "job-brand_finder.yml", "job-voice.yml", "job-extract.yml", "job-fullvideo.yml", "job-metrics.yml", "job-ytupload.yml", "job-sponsor.yml"]) {
      const y = readFileSync(path.join(root, ".github/workflows", f), "utf8");
      expect(y, f).toContain("secrets[format('JOB_SHARED_SECRET_{0}', (github.event.client_payload.studio || inputs.studio))]");
      expect(y, f).not.toMatch(/OPENROUTER_API_KEY: \$\{\{ secrets\.|FIRECRAWL_API_KEY: \$\{\{ secrets\./);
    }
  });
});

describe("guard (a): a client studio carries none of the host's identifiers", () => {
  it("passes on the repo", async () => {
    const r = await sampleClean({ root });
    expect(r.problems).toEqual([]);
    expect(r.items).toBeGreaterThanOrEqual(300);
  });

  it("a sample's secret plan holds only its own generated secrets, the platform sender and the 302 team's signing key", () => {
    for (const s of reg.studios.filter((x: { kind: string }) => x.kind === "client")) {
      const names = Object.keys(secretPlan(s));
      expect(names.sort()).toEqual(["DEVELOPER_EMAIL", "JOB_SHARED_SECRET", "OWNER_EMAIL", "PLATFORM_EMAIL_FROM", "PLATFORM_OPENROUTER_API_KEY", "PLATFORM_RESEND_API_KEY", "SECRETS_KEY", "SESSION_SECRET", "TEAM_ADMIN_KEY"]);
      for (const n of names) expect(OWNER_KEY_NAMES).not.toContain(n);
      // A client's owner email is optional (claimed through the invite link); its own file, never the host's.
      expect(secretPlan(s).OWNER_EMAIL).toBe("studio-file?:OWNER_EMAIL");
    }
  });

  it("negative proof: the host's email, her former business name, a friend's name, a host channel id or a host key bound as a secret each fail", async () => {
    const bad = clone(reg);
    const s3a = bad.studios.find((s: { slug: string }) => s.slug === "sample3");
    s3a.ownerEmail = `sequoia@${["we", "st", "pe", "ek"].join("")}.ventures`;
    s3a.appName = `${FRIEND_NAMES[1]}'s other studio`;
    const s3 = bad.studios.find((s: { slug: string }) => s.slug === "sample3");
    s3.hostSecrets = { YOUTUBE_API_KEY: "file:YOUTUBE_API_KEY" };
    s3.wordmark = { tag: "UC5vZFZc15DIM6IrFwFgAECg" };
    const r = await checkStudios(bad, envBlock, secretPlan);
    const text = r.problems.join("\n");
    expect(text).toMatch(/studios\/sample3\.json: the host's former business name or address/);
    expect(text).toMatch(/studios\/sample3\.json: the host's email/);
    expect(text).toMatch(/studios\/sample3\.json: another client's studio \(a friend's name\)/);
    expect(text).toMatch(/env\.sample3 would bind the host's key YOUTUBE_API_KEY as a secret/);
    expect(text).toMatch(/a host channel or account id/);
  });

  it("the bundle scan finds a planted identifier in a built file, and passes a clean one", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bundle-"));
    mkdirSync(path.join(dir, "assets"));
    writeFileSync(path.join(dir, "assets", "ok.js"), 'const a="Sample 1 Studio";');
    expect((await scan([dir])).problems).toEqual([]);
    writeFileSync(path.join(dir, "assets", "bad.js"), 'const c="seq.taylor@host.example";const id="6ab6d55c95ac053d3fefb3dc";');
    const r = await scan([dir]);
    expect(r.problems.join("\n")).toMatch(/bad\.js: the host's email/);
    expect(r.problems.join("\n")).toMatch(/bad\.js: a host channel or account id/);
    expect(findIdentifiers("nothing here, just Fixhost")).toEqual([]);
  });
});

describe("guard (b): studio A's D1 and R2 are never studio B's", () => {
  const cfg = () => parseJsonc(wranglerText);

  it("passes on the repo: every studio has its own Worker, D1, R2 and URL", async () => {
    const r = await studioIsolation({ root });
    expect(r.problems).toEqual([]);
    const repoReg = loadEffectiveRegistry(); // the real registry once a studio exists (302: studio1), else the pretend one
    expect(r.items).toBe(repoReg.studios.length);
    const all = repoReg.studios.flatMap((s: { d1: { name: string }; r2: { bucket: string } }) => [s.d1.name, s.r2.bucket]);
    expect(new Set(all).size).toBe(all.length);
  });

  it("negative proof: a shared D1, a shared bucket, a studio env pointing at another's storage, a shared Worker all fail", () => {
    const studios = clone(reg.studios);
    const at = (slug: string) => studios.find((s: { slug: string }) => s.slug === slug);
    at("sample2").d1.name = at("sample1").d1.name;
    at("sample3").r2.bucket = at("fixhost").r2.bucket;
    const c = cfg();
    c.env.sample1.d1_databases[0].database_name = reg.studios.find((s: { slug: string }) => s.slug === "fixhost").d1.name;
    c.env.sample2.r2_buckets.push({ binding: "OTHER", bucket_name: "fixture-fixhost-files" });
    const r = checkIsolation(studios, c);
    const text = r.problems.join("\n");
    expect(text).toMatch(/D1 name fixture-sample1-db is shared by sample1 and sample2/);
    expect(text).toMatch(/R2 bucket fixture-fixhost-files is shared by fixhost and sample3/);
    expect(text).toMatch(/env\.sample1: DB must bind exactly its own D1/);
    expect(text).toMatch(/env\.sample2: FILES must bind exactly its own R2/);
    const w = clone(reg.studios);
    w.find((s: { slug: string }) => s.slug === "sample1").worker = w.find((s: { slug: string }) => s.slug === "fixhost").worker;
    expect(checkIsolation(w, cfg()).problems.join("\n")).toMatch(/Worker fixhostfixture is shared by fixhost and sample1/);
  });

  it("a studio whose bucket is on another account (r2.s3) binds no R2, names exactly its own bucket, and reads its S3 keys from its own files", () => {
    const h = reg.studios.find((s: { slug: string }) => s.slug === "fixhost");
    expect(h.r2.s3).toBe(true);
    const env = cfg().env.fixhost;
    expect(env.r2_buckets).toEqual([]);
    expect(env.vars.FILES_S3_BUCKET).toBe(h.r2.bucket);
    for (const k of ["FILES_S3_ENDPOINT", "FILES_S3_ACCESS_KEY_ID", "FILES_S3_SECRET_ACCESS_KEY"]) expect(secretPlan(h)[k]).toBe(`studio-file:${k}`);
    // negative proof: pointed at another studio's bucket, given a binding back, or missing a key file
    const c = cfg();
    c.env.fixhost.vars.FILES_S3_BUCKET = "fixture-sample1-files";
    expect(checkIsolation(reg.studios, c).problems.join("\n")).toMatch(/env\.fixhost: an r2\.s3 studio binds no R2 and sets FILES_S3_BUCKET to its own/);
    const c2 = cfg();
    c2.env.fixhost.r2_buckets = [{ binding: "FILES", bucket_name: h.r2.bucket }];
    expect(checkIsolation(reg.studios, c2).problems).toHaveLength(1);
    const w = clone(reg.studios);
    delete w.find((s: { slug: string }) => s.slug === "fixhost").hostSecrets.FILES_S3_SECRET_ACCESS_KEY;
    expect(checkIsolation(w, cfg()).problems.join("\n")).toMatch(/r2\.s3 needs hostSecrets\.FILES_S3_SECRET_ACCESS_KEY/);
  });
});

describe("the owner email and the platform sender are never committed config", () => {
  it("fixhost's owner email is required from its own 0600 file; the sender is the neutral 302 sender address", () => {
    const h = reg.studios.find((s: { slug: string }) => s.slug === "fixhost");
    expect(secretPlan(h).OWNER_EMAIL).toBe("studio-file:OWNER_EMAIL");
    expect(PLATFORM_FROM).toBe("Studio sign-in <login@my302studio.com>");
    expect(secretPlan(h).PLATFORM_EMAIL_FROM).toBe(`literal:${PLATFORM_FROM}`);
  });

  it("studio-file reads <dir>/<slug>/<NAME> (0600 only) or OWNER_EMAIL_<SLUG>, and names the file when missing", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "secrets-"));
    expect(resolveSource("studio-file:OWNER_EMAIL", { slug: "fixhost", dir, env: {} }).stop).toMatch(new RegExp(`^OWNER_EMAIL: no secret file\\. create ${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/fixhost/OWNER_EMAIL .*export OWNER_EMAIL_FIXHOST$`));
    mkdirSync(path.join(dir, "fixhost"));
    writeFileSync(path.join(dir, "fixhost", "OWNER_EMAIL"), "a@b.example\n", { mode: 0o644 });
    chmodSync(path.join(dir, "fixhost", "OWNER_EMAIL"), 0o644);
    expect(resolveSource("studio-file:OWNER_EMAIL", { slug: "fixhost", dir, env: {} }).stop).toMatch(/readable by others/);
    chmodSync(path.join(dir, "fixhost", "OWNER_EMAIL"), 0o600);
    expect(resolveSource("studio-file:OWNER_EMAIL", { slug: "fixhost", dir, env: {} })).toEqual({ value: "a@b.example" });
    expect(resolveSource("studio-file:OWNER_EMAIL", { slug: "fixhost", dir, env: { OWNER_EMAIL_FIXHOST: "c@d.example" } })).toEqual({ value: "c@d.example" });
    // Another studio's file is never read.
    expect(resolveSource("studio-file:OWNER_EMAIL", { slug: "sample1", dir, env: { OWNER_EMAIL: "x@y.example" } }).stop).toMatch(/no secret file\. create .*\/sample1\/OWNER_EMAIL /);
  });

  it("every studio carries DEVELOPER_EMAIL from the shared 0600 file, a studio's own file overriding it", () => {
    for (const s of reg.studios) expect(secretPlan(s).DEVELOPER_EMAIL, s.slug).toBe(`studio-or-file:${DEVELOPER_EMAIL_FILE}`);
    expect(DEVELOPER_EMAIL_FILE).toBe("DEVELOPER_EMAIL");
    const dir = mkdtempSync(path.join(tmpdir(), "secrets-"));
    const src = "studio-or-file:DEVELOPER_EMAIL";
    // Neither file: a named stop naming the SHARED file.
    expect(resolveSource(src, { slug: "sample1", dir, env: {} }).stop).toMatch(new RegExp(`^DEVELOPER_EMAIL: no secret file\\. create ${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/DEVELOPER_EMAIL `));
    writeFileSync(path.join(dir, "DEVELOPER_EMAIL"), "dev@host.example\n", { mode: 0o600 });
    chmodSync(path.join(dir, "DEVELOPER_EMAIL"), 0o600);
    for (const slug of ["fixhost", "sample1", "sample2", "sample3"]) expect(resolveSource(src, { slug, dir, env: {} })).toEqual({ value: "dev@host.example" });
    // A studio's own file wins; a loose one is a stop, never a silent fall-back to the shared file.
    mkdirSync(path.join(dir, "sample2"));
    writeFileSync(path.join(dir, "sample2", "DEVELOPER_EMAIL"), "other@host.example", { mode: 0o600 });
    chmodSync(path.join(dir, "sample2", "DEVELOPER_EMAIL"), 0o600);
    expect(resolveSource(src, { slug: "sample2", dir, env: {} })).toEqual({ value: "other@host.example" });
    expect(resolveSource(src, { slug: "sample1", dir, env: {} })).toEqual({ value: "dev@host.example" });
    chmodSync(path.join(dir, "sample2", "DEVELOPER_EMAIL"), 0o644);
    expect(resolveSource(src, { slug: "sample2", dir, env: {} }).stop).toMatch(/readable by others/);
    // A loose shared file is refused too.
    chmodSync(path.join(dir, "DEVELOPER_EMAIL"), 0o644);
    expect(resolveSource(src, { slug: "sample1", dir, env: {} }).stop).toMatch(/readable by others/);
  });

  it("validator no-personal-emails passes on the repo and fails on a real address or a local secret's value (negative proof)", async () => {
    const r = await noPersonalEmails({ root });
    expect(r.problems).toEqual([]);
    expect(r.items).toBeGreaterThanOrEqual(400);
    expect(checkPersonalText("a.ts", 'to: "owner@studio.example", from: "login@my302studio.com", x: "a@b.test", pkg@0.16.2')).toEqual([]);
    // Built at runtime, so this file itself never carries a real-looking address for the scan to find.
    const at = (local: string, domain: string) => [local, domain].join("@");
    expect(checkPersonalText("worker/lib/auth.ts", `const DEV = "${at("someone.real", "gmail.com")}";`).join("\n")).toMatch(/worker\/lib\/auth\.ts: a real email address \(s…@gmail\.com\) is committed/);
    expect(checkPersonalText("README.md", `mail me at ${at("boss", "realclient.com")}`).join("\n")).toMatch(/README\.md: a real email address/);
    // A secret file's value is caught even in an allowed shape, and never printed.
    const hit = checkPersonalText("t.ts", 'x = "Owner@Studio.Example"', ["owner@studio.example"]);
    expect(hit).toEqual(["t.ts: contains the value of a local secret email file"]);
    const dir = mkdtempSync(path.join(tmpdir(), "secrets-"));
    mkdirSync(path.join(dir, "sample1"));
    writeFileSync(path.join(dir, "DEVELOPER_EMAIL"), "Dev@Host.example\n", { mode: 0o600 });
    writeFileSync(path.join(dir, "sample1", "OWNER_EMAIL"), "o@client.example", { mode: 0o600 });
    writeFileSync(path.join(dir, "PLATFORM_RESEND_API_KEY"), "re_notanemail", { mode: 0o600 });
    expect((await localSecretEmails(dir)).sort()).toEqual(["dev@host.example", "o@client.example"]);
  });

  it("reads secret names through wrangler's coloured warnings, and refuses to guess on output it cannot read", () => {
    const warn = "\u001b[33m▲ \u001b[43;33m[\u001b[43;30mWARNING\u001b[43;33m]\u001b[0m something\n";
    expect([...parseSecretList(`${warn}[\n  { "name": "SECRETS_KEY", "type": "secret_text" }\n]\n`)]).toEqual(["SECRETS_KEY"]);
    expect([...parseSecretList("[]")]).toEqual([]);
    // An empty list with a warning after it (9 Dec 2026, deploy:all stopped on fixhost) is still an empty list.
    expect([...parseSecretList(`[]\n${warn}\n    - FILES\n`)]).toEqual([]);
    // A warning printed AFTER the list (with its own "[WARNING]" brackets) is not part of it (22 Oct 2026).
    const after = `[\n  { "name": "SECRETS_KEY", "type": "secret_text" }\n]\n${warn}\n    - CONTENT_RULES\n`;
    expect([...parseSecretList(after)]).toEqual(["SECRETS_KEY"]);
    // An unreadable answer is never "no secrets" (that would put a new SECRETS_KEY over the live one).
    expect(() => parseSecretList(`${warn}✘ [ERROR] something went wrong`)).toThrow(/refusing to guess/);
  });

  it("validator registry-no-emails passes on the repo and fails on a committed address or an ownerEmail field (negative proof)", async () => {
    const r = await registryNoEmails({ root });
    expect(r.problems).toEqual([]);
    // The public copy has no real studios (only themes.json is left to read); the pretend registry is read the same way: seven studios and its themes.
    const f = await registryNoEmails({ root: FIXTURE_ROOT });
    expect(f.problems).toEqual([]);
    expect(f.items).toBe(reg.studios.length + 1);
    expect(checkRegistryText("x.json", '{"note":"local dev uses owner@studio.example"}')).toEqual([]);
    expect(checkRegistryText("fixhost.json", '{"note":"someone@client.example"}').join("\n")).toMatch(/fixhost\.json: an email address \(s…@client\.example\) is committed/);
    expect(checkRegistryText("fixhost.json", '{"ownerEmail":""}').join("\n")).toMatch(/an ownerEmail field/);
    expect(checkEntries([{ ...clone(reg.studios[0]), ownerEmail: "" }], reg.themes).join("\n")).toMatch(/ownerEmail is never in the public registry/);
  });

  it("a registry hostname must be a bare domain of its own, not a URL, not workers.dev, not shared", () => {
    for (const bad of ["https://a.example", "x.seq-taylor.workers.dev", "nodot", ""]) expect(checkEntries([{ ...clone(reg.studios[0]), hostname: bad }], reg.themes).join("\n"), bad).toMatch(/hostname must be/);
    expect(() => withUrls({ slug: "x", worker: "xstudio", hostname: "x.example", url: "https://x.example" })).toThrow(/derived from "hostname"/);
    // Previous hostnames (a renamed studio): bare domains, never its current one, never another studio's.
    for (const bad of ["https://a.example", "x.seq-taylor.workers.dev", "nodot"]) expect(checkEntries([{ ...clone(reg.studios[0]), previousHostnames: [bad] }], reg.themes).join("\n"), bad).toMatch(/previous hostname .* must be a domain name/);
    expect(checkEntries([{ ...clone(reg.studios[0]), previousHostnames: "a.example" }], reg.themes).join("\n")).toMatch(/previousHostnames must be a list/);
    const s0 = clone(reg.studios[0]);
    expect(checkEntries([{ ...s0, previousHostnames: [s0.hostname] }], reg.themes).join("\n")).toMatch(/is its current hostname/);
    expect(checkHostsUnique(reg.studios)).toEqual([]);
    const s1 = reg.studios.find((s: { slug: string }) => s.slug === "sample1");
    const stolen = reg.studios.map((s: { slug: string }) => (s.slug === "sample2" ? { ...clone(s), previousHostnames: [s1.hostname] } : s));
    expect(checkHostsUnique(stolen).join("\n")).toMatch(/hostname sample1\.fixture\.example\.test is used by more than one studio/);
    const reused = reg.studios.map((s: { slug: string }) => (s.slug === "sample2" ? { ...clone(s), hostname: s1.previousHostnames[0] } : s));
    expect(checkHostsUnique(reused).join("\n")).toMatch(/sample1-old\.fixture\.example\.test is used by more than one studio/);
  });
});

describe("guard: the host's former business name is nowhere in the repo", () => {
  const brand = ["We", "st ", "Pe", "ek"].join("");
  it("passes on every tracked file", async () => {
    const r = await noHostBrand({ root });
    expect(r.problems).toEqual([]);
    expect(r.items).toBeGreaterThanOrEqual(300);
  });

  it("negative proof: each spelling, in a file or a file name, fails", () => {
    for (const v of [brand, brand.replace(" ", ""), brand.replace(" ", "-").toLowerCase(), brand.replace(" ", "_").toUpperCase()]) {
      expect(findBrand([["README.md", `line one\nfrom ${v} ventures`]]), v).toEqual(["README.md:2: the host's former business name"]);
    }
    expect(findBrand([[`docs/${brand.replace(" ", "").toLowerCase()}.md`, "clean"]]).join("\n")).toMatch(/the file name carries/);
    expect(findBrand([["a.md", "the western peak, Spry Executive OS"]])).toEqual([]);
  });

  it("negative proof on disk: an untracked file carrying it reds the validator", async () => {
    const f = path.join(root, "docs", `brand-probe-${process.pid}.md`);
    writeFileSync(f, `contact login@${brand.replace(" ", "").toLowerCase()}.ventures\n`);
    try {
      expect((await noHostBrand({ root })).problems.join("\n")).toMatch(new RegExp(`docs/brand-probe-${process.pid}\.md:1`));
    } finally {
      unlinkSync(f);
    }
    expect((await noHostBrand({ root })).problems).toEqual([]);
  });
});
