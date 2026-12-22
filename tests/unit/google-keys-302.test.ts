// 302 client studios hold the owner's ONE shared Google web client (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) and the
// Actions-only job key, as Worker secrets from the host's 0600 files, and nothing else of the host's. The sample
// studio holds nothing. Proven on the real registry (studios/*.json) and on every place that refuses a key.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
// @ts-expect-error plain .mjs without types
import { envBlock, loadRegistry, secretPlan, hostKeysBound } from "../../scripts/studio.mjs";
// @ts-expect-error plain .mjs without types
import { checkStudios } from "../../scripts/validators/sample-clean.mjs";
// @ts-expect-error plain .mjs without types
import { KEYS_ON_302_CLIENT, refusedHostKeys } from "../../scripts/lib/owner-identifiers.mjs";

const root = path.resolve(__dirname, "../..");
const reg = loadRegistry(root);
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const studio1 = reg.studios.find((s: { slug: string }) => s.slug === "studio1");
const demo = reg.studios.find((s: { demo?: boolean }) => s.demo === true);
const THREE = ["GITHUB_DISPATCH_TOKEN", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"];
const withSecrets = (s: any, extra: Record<string, string>) => ({ ...clone(s), hostSecrets: { ...(s.hostSecrets ?? {}), ...extra } });
const regWith = (s: any) => ({ ...reg, studios: reg.studios.map((x: any) => (x.slug === s.slug ? s : x)) });

describe("studio1 (a 302 client) carries the Google app", () => {
  it("its registry names the two Google secrets as host files, and the plan carries them from those files", () => {
    expect(studio1.hostSecrets).toMatchObject({ GOOGLE_CLIENT_ID: "file:GOOGLE_CLIENT_ID", GOOGLE_CLIENT_SECRET: "file:GOOGLE_CLIENT_SECRET" });
    const plan = secretPlan(studio1);
    expect(plan.GOOGLE_CLIENT_ID).toBe("file:GOOGLE_CLIENT_ID");
    expect(plan.GOOGLE_CLIENT_SECRET).toBe("file:GOOGLE_CLIENT_SECRET");
    expect(Object.keys(plan).filter((n) => refusedHostKeys(studio1, [n]).length)).toEqual([]);
  });
  it("the allowed list is exactly the dispatch key and the two Google secrets", () => {
    expect([...KEYS_ON_302_CLIENT].sort()).toEqual(THREE);
  });
  it("the registry check passes on the real registry", async () => {
    const r = await checkStudios({ studios: reg.studios, themes: reg.themes }, envBlock, secretPlan);
    expect(r.problems).toEqual([]);
    expect(r.items).toBeGreaterThan(0);
  });
});

describe("everything else stays refused", () => {
  it("a 302 client's live Worker may not hold any other host key", () => {
    expect(hostKeysBound(studio1, [...THREE, "SESSION_SECRET"])).toEqual([]);
    for (const n of ["OPENROUTER_API_KEY", "RESEND_API_KEY", "YOUTUBE_API_KEY", "META_APP_ID", "META_APP_SECRET", "FIRECRAWL_API_KEY"]) {
      expect(hostKeysBound(studio1, [...THREE, n]), n).toEqual([n]);
    }
  });
  it("the Google secrets are refused on a client anywhere else", () => {
    const elsewhere = { slug: "sample2", kind: "client", hostname: "sample2.spryexecutiveos.com" };
    expect(hostKeysBound(elsewhere, THREE).sort()).toEqual(THREE);
  });
  it("the sample studio holds none: not on its live Worker, not in its registry entry", () => {
    expect(demo.hostname).toMatch(/\.my302studio\.com$/);
    expect(hostKeysBound(demo, THREE).sort()).toEqual(THREE);
    expect(secretPlan(demo)).toEqual({});
    expect(() => envBlock(withSecrets(demo, { GOOGLE_CLIENT_ID: "file:GOOGLE_CLIENT_ID" }), reg.themes)).toThrow(/sample studio/);
  });
  it("the registry check fails a 302 client that adds another host key, and a host key that is not even a host fallback", async () => {
    const yt = await checkStudios(regWith(withSecrets(studio1, { YOUTUBE_API_KEY: "file:YOUTUBE_API_KEY" })), envBlock, secretPlan);
    expect(yt.problems.join("\n")).toMatch(/env\.studio1 would bind the host's key YOUTUBE_API_KEY as a secret/);
    const meta = await checkStudios(regWith(withSecrets(studio1, { META_APP_SECRET: "file:META_APP_SECRET" })), envBlock, secretPlan);
    expect(meta.problems.join("\n")).toMatch(/would bind the host's key META_APP_SECRET/);
  });
  it("the plan itself refuses the host's OpenRouter key on a client", () => {
    expect(() => secretPlan(withSecrets(studio1, { OPENROUTER_API_KEY: "file:OPENROUTER_API_KEY" }))).toThrow(/host's own key/);
  });
  it("the registry check fails the Google secrets on a client that is not on my302studio.com", async () => {
    const off = { ...clone(studio1), hostname: "studio1.example.test", url: "https://studio1.example.test" };
    const r = await checkStudios(regWith(off), envBlock, secretPlan);
    const text = r.problems.join("\n");
    expect(text).toMatch(/would bind the host's key GOOGLE_CLIENT_ID/);
    expect(text).toMatch(/would bind the host's key GOOGLE_CLIENT_SECRET/);
  });
});
