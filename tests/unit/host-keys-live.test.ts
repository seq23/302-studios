import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs without types
import { hostKeysBound } from "../../scripts/studio.mjs";

describe("guard (a), live: host keys on a client studio's Worker", () => {
  const on302 = { slug: "studio1", kind: "client", hostname: "studio1.my302studio.com" };
  const elsewhere = { slug: "sample2", kind: "client", hostname: "sample2.spryexecutiveos.com" };
  it("a 302 client may hold only the Actions-only dispatch key", () => {
    expect(hostKeysBound(on302, ["GITHUB_DISPATCH_TOKEN", "SESSION_SECRET"])).toEqual([]);
    expect(hostKeysBound(on302, ["GITHUB_DISPATCH_TOKEN", "OPENROUTER_API_KEY", "RESEND_API_KEY"])).toEqual(["OPENROUTER_API_KEY", "RESEND_API_KEY"]);
  });
  it("a client anywhere else still fails on the dispatch key", () => {
    expect(hostKeysBound(elsewhere, ["GITHUB_DISPATCH_TOKEN"])).toEqual(["GITHUB_DISPATCH_TOKEN"]);
  });
});
