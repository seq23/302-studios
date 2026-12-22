// A 302 client whose cut jobs run on 302's own runner dispatches there, never in practice mode
// (studio1, 22 Dec 2026: GITHUB_REPO "" gave every dump 2-second stand-in clips and no GitHub run).
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs, no types
import { loadRegistry, secretPlan, envBlock } from "../../scripts/studio.mjs";
import { hostBase } from "@worker/lib/hostKeys";
import type { Env } from "@worker/env";

const client = (extra: Partial<Env>) => ({ STUDIO_KIND: "client", GITHUB_REPO: "", GITHUB_DISPATCH_TOKEN: "t", ...extra }) as unknown as Env;

describe("a client's cut jobs on 302's runner", () => {
  it("every studio with its job secret on the host repo gets the job repo as a secret, not a var", () => {
    const reg = loadRegistry();
    const real = reg.studios.filter((s: { jobSecretOnHostRepo?: boolean; hostname?: string }) => s.jobSecretOnHostRepo && s.hostname?.endsWith(".my302studio.com"));
    expect(real.length).toBeGreaterThan(0);
    for (const s of real) {
      expect(secretPlan(s).PLATFORM_JOB_REPO).toMatch(/^literal:[\w.-]+\/[\w.-]+$/);
      expect(JSON.stringify(envBlock(s, reg.themes))).not.toMatch(/PLATFORM_JOB_REPO/);
    }
  });
  it("hostBase lays the job repo under GITHUB_REPO on a client", () => {
    expect(hostBase(client({ PLATFORM_JOB_REPO: "a/b" })).GITHUB_REPO).toBe("a/b");
  });
  it("a repo already set wins, the demo never dispatches, and no secret means practice", () => {
    expect(hostBase(client({ PLATFORM_JOB_REPO: "a/b", GITHUB_REPO: "her/own" })).GITHUB_REPO).toBe("her/own");
    expect(hostBase(client({ PLATFORM_JOB_REPO: "a/b", DEMO_MODE: "1" })).GITHUB_REPO).toBe("");
    expect(hostBase(client({})).GITHUB_REPO).toBe("");
  });
});
