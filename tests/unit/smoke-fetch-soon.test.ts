import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script
import { fetchSoon } from "../../scripts/studio.mjs";

describe("fetchSoon (studio2's first hand-over: a new hostname failed to resolve for a minute)", () => {
  it("retries while the network fails, then returns the answer", async () => {
    let n = 0;
    const fetcher = async () => {
      n++;
      if (n < 3) throw new TypeError("fetch failed");
      return new Response("ok", { status: 200 });
    };
    const r = await fetchSoon("https://x.test/", undefined, { tries: 5, waitMs: 1, fetcher });
    expect(r.status).toBe(200);
    expect(n).toBe(3);
  });
  it("returns an HTTP error at once, never retrying it away", async () => {
    let n = 0;
    const fetcher = async () => { n++; return new Response("no", { status: 500 }); };
    const r = await fetchSoon("https://x.test/", undefined, { tries: 5, waitMs: 1, fetcher });
    expect(r.status).toBe(500);
    expect(n).toBe(1);
  });
  it("gives up with a named reason when it never answers", async () => {
    const fetcher = async () => { throw new TypeError("fetch failed"); };
    await expect(fetchSoon("https://x.test/", undefined, { tries: 3, waitMs: 1, fetcher })).rejects.toThrow(/after 3 tries/);
  });
});
