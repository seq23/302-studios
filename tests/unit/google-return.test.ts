// One Google return address for every 302 studio: the studio sends Google to my302studio.com with
// its host label in the state, and the site forwards the answer to that studio's own callback.
import { describe, expect, it } from "vitest";
import { googleRedirectUri, googleState } from "@worker/lib/googleReturn";
import { relayGoogle, RELAY_PATH } from "../../site/src/oauthRelay";
import { readFileSync } from "node:fs";
import path from "node:path";

const studio = { PUBLIC_BASE_URL: "https://studio1.my302studio.com", OAUTH_RETURN_BASE: "https://my302studio.com" };
const host = { PUBLIC_BASE_URL: "https://hadiyah-studio.spryexecutiveos.com/" };

describe("studio side", () => {
  it("a 302 studio sends Google to the one site address, with its label first in the state", () => {
    expect(googleRedirectUri(studio)).toBe("https://my302studio.com/api/oauth/google/callback");
    expect(googleState(studio, "st_abc123def456")).toBe("studio1~st_abc123def456");
  });
  it("a studio without the relay keeps its own address and a bare state", () => {
    expect(googleRedirectUri(host)).toBe("https://hadiyah-studio.spryexecutiveos.com/api/oauth/google/callback");
    expect(googleState(host, "st_abc123def456")).toBe("st_abc123def456");
  });
});

describe("site relay", () => {
  const at = (q: string) => relayGoogle(new URL(`https://my302studio.com${RELAY_PATH}?${q}`));
  it("forwards Google's whole answer to the studio named in the state", () => {
    const r = at("state=studio1~st_abc123def456&code=4%2F0Ab&scope=x");
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("https://studio1.my302studio.com/api/oauth/google/callback?state=studio1~st_abc123def456&code=4%2F0Ab&scope=x");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
  it("forwards a refusal too, so the studio shows its own message", () => {
    expect(at("state=demo~st_abc123def456&error=access_denied").headers.get("location")).toContain("https://demo.my302studio.com/api/oauth/google/callback?");
  });
  it.each([
    ["no state", "code=x"],
    ["a bare state", "state=st_abc123def456&code=x"],
    ["another host smuggled in", "state=evil.com%2Fx~st_abc123def456&code=x"],
    ["a dotted label", "state=a.b~st_abc123def456&code=x"],
    ["the www name", "state=www~st_abc123def456&code=x"],
    ["an upper-case label", "state=Studio1~st_abc123def456&code=x"],
  ])("refuses %s and never redirects", (_why, q) => {
    const r = at(q);
    expect(r.status).toBe(400);
    expect(r.headers.get("location")).toBeNull();
  });
  it("the site worker sends the address to the relay before static files and /team", () => {
    const src = readFileSync(path.resolve(__dirname, "../../site/src/index.ts"), "utf8");
    const relay = src.indexOf("if (url.pathname === RELAY_PATH) return relayGoogle(url);");
    expect(relay).toBeGreaterThan(src.indexOf("Response.redirect(url.toString(), 301)"));
    expect(relay).toBeLessThan(src.indexOf("return env.ASSETS.fetch(request)"));
  });
});
