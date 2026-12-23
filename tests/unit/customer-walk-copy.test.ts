// Customer walk, 23 Dec 2026: what a visitor on a phone needs so no screen is a dead end.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { handleTrial } from "../../site/src/trial/app";
import { waitlistPage } from "../../site/src/trial/pages";

const home = readFileSync("site/public/index.html", "utf8");

// Cloudflare injects its Web Analytics beacon into every page it serves; a policy that does not name it refuses it.
describe("the page security policy on / and /start", () => {
  const directives = (csp: string) => new Map(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k!, v]));
  const served = async (path: string) => handleTrial(new Request(`https://my302studio.com${path}`), {} as never);
  const policies = async () => ({
    "/": /Content-Security-Policy: (.*)/.exec(readFileSync("site/public/_headers", "utf8"))![1]!,
    "/start": (await served("/start")).headers.get("Content-Security-Policy")!,
  });

  it("lets the Cloudflare beacon load and report, on both pages, and nothing wider", async () => {
    for (const [page, csp] of Object.entries(await policies())) {
      const d = directives(csp);
      expect(d.get("default-src"), page).toEqual(["'none'"]);
      expect(d.get("script-src"), page).toEqual(["https://static.cloudflareinsights.com"]);
      // Injected by Cloudflare it reports to this host; pasted by hand it reports to cloudflareinsights.com.
      expect(d.get("connect-src"), page).toEqual(["'self'", "https://cloudflareinsights.com"]);
    }
  });

  it("/start stays without 'unsafe-inline' and carries no inline style that would need it", async () => {
    const res = await served("/start");
    expect(directives((await policies())["/start"]).get("style-src")).toEqual(["'self'"]);
    for (const body of [await res.text(), await (await served("/start/thanks")).text()]) {
      expect(body).toContain("<h1");
      expect(body).not.toMatch(/<style\b|\sstyle=/i);
    }
  });
});

describe("the public pages give a visitor a next step", () => {
  it("every FAQ answer a visitor reads is the answer given to search engines", () => {
    const shown = [...home.matchAll(/<details><summary><h3>(.*?)<\/h3><\/summary><p>(.*?)<\/p><\/details>/g)].map((m) => [m[1], m[2]!.replace(/<[^>]+>/g, "")]);
    const ld = JSON.parse(/<script type="application\/ld\+json">(\{[^\n]*"FAQPage"[^\n]*\})<\/script>/.exec(home)![1]!) as { mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }> };
    expect(shown.length).toBeGreaterThan(3);
    expect(shown).toEqual(ld.mainEntity.map((q) => [q.name, q.acceptedAnswer.text]));
    expect(home).not.toMatch(/price each studio/i); // the price is flat: never "priced per studio"
  });

  it("each mail button shows the address too, for a phone with no mail app set up", () => {
    // Sign-up is open: the buttons go to /start and "Ask for a studio" is a text link beside the written address.
    const asks = [...home.matchAll(/<p[^>]*>(?:(?!<\/p>).)*?<a[^>]* href="mailto:[^"]*subject=[^"]*"[^>]*>(?:(?!<\/p>).)*<\/p>(?:\s*<p[^>]*>(?:(?!<\/p>).)*<\/p>)?/g)];
    expect(asks.length).toBeGreaterThan(0);
    for (const a of asks) expect(a[0]).toContain(">info@my302studio.com</a>");
    expect([...home.matchAll(/<a class="btn" href="\/start">/g)]).toHaveLength(2);
  });

  it("the closed sign-up page and its thank-you both lead to what she would get", () => {
    for (const page of [waitlistPage(), waitlistPage({ done: true })]) {
      const main = page.slice(page.indexOf("<main"), page.indexOf("</main>"));
      expect(main).toContain('href="https://demo.my302studio.com/"');
      expect(main).toContain('href="/"');
    }
  });
});

describe("the signed-in screens a client reads on her phone", () => {
  const styles = readdirSync("app/styles").filter((f) => f.endsWith(".css") && f !== "tokens.css");

  it("no screen colours text with a light-only token, which stays dark when the phone is in dark mode", () => {
    expect(styles.length).toBeGreaterThan(10);
    const bad = styles.filter((f) => /(^|[;{\s])color:\s*var\(--(ink|muted|success|danger)\b(?!-)/m.test(readFileSync(`app/styles/${f}`, "utf8")));
    expect(bad).toEqual([]);
  });

  it("success and danger text are lighter in both dark-mode blocks", () => {
    const tokens = readFileSync("app/styles/tokens.css", "utf8");
    for (const name of ["--success-ink", "--danger-ink"]) {
      expect([...tokens.matchAll(new RegExp(`${name}: #`, "g"))]).toHaveLength(2);
    }
  });

  it("a clip preview fills its card instead of sitting left of a blank strip", () => {
    const rule = /\n\.clip-media \{([^}]*)\}/.exec(readFileSync("app/styles/review.css", "utf8"))![1]!;
    expect(rule).toContain("width: 100%");
  });

  it("the weekly-email pickers are as wide as their words, so Mondays is never cut off on a small phone", () => {
    const css = readFileSync("app/styles/settings.css", "utf8");
    expect(css).toMatch(/\.set-row\[data-digest\] \.input \{\s*width: auto;/);
    expect(readFileSync("app/pages/Settings.tsx", "utf8")).toContain('<div className="set-row" data-digest>');
  });

  it("Review points at the menu item by the name the menu uses", () => {
    const label = /to: "\/photos", label: "([^"]+)"/.exec(readFileSync("app/components/Shell.tsx", "utf8"))![1]!;
    expect(readFileSync("app/pages/Review.tsx", "utf8")).toContain(`skip any one in ${label}`);
  });

  it("Connections never tells a client her keys sit in a Cloudflare account she does not have", () => {
    const connect = readFileSync("app/pages/Connect.tsx", "utf8");
    expect(connect).toContain("keys are stored encrypted");
    expect(connect).not.toContain("your Cloudflare");
  });
});
