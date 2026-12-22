import { describe, expect, it } from "vitest";
import { act, ACTION_TIMEOUT_MS } from "../../site/src/team/studios";

const studio = { slug: "studio9", name: "Test", url: "https://studio9.example.test" } as Parameters<typeof act>[1];

describe("team page reset waits for a slow wipe (studio2, 22 Dec 2026)", () => {
  it("gives a reset a minute, other actions stay quick", () => {
    expect(ACTION_TIMEOUT_MS.reset).toBeGreaterThanOrEqual(60_000);
    expect(ACTION_TIMEOUT_MS.pause).toBeLessThan(ACTION_TIMEOUT_MS.reset);
  });
  it("a timeout never claims nothing changed", async () => {
    const f = async () => { throw Object.assign(new Error("aborted"), { name: "TimeoutError" }); };
    const r = await act("k", studio, "reset", f);
    expect(r.ok).toBe(false);
    expect(r.message).not.toMatch(/Nothing changed/);
  });
  it("an unreachable studio still says nothing changed", async () => {
    const f = async () => { throw new TypeError("fetch failed"); };
    const r = await act("k", studio, "pause", f);
    expect(r.message).toMatch(/Nothing changed/);
  });
});
