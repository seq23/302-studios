// Customer walk, 23 Dec 2026: what a visitor on a phone needs so no screen is a dead end.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { waitlistPage } from "../../site/src/trial/pages";

const home = readFileSync("site/public/index.html", "utf8");

describe("the public pages give a visitor a next step", () => {
  it("every FAQ answer a visitor reads is the answer given to search engines", () => {
    const shown = [...home.matchAll(/<details><summary><h3>(.*?)<\/h3><\/summary><p>(.*?)<\/p><\/details>/g)].map((m) => [m[1], m[2]!.replace(/<[^>]+>/g, "")]);
    const ld = JSON.parse(/<script type="application\/ld\+json">(\{[^\n]*"FAQPage"[^\n]*\})<\/script>/.exec(home)![1]!) as { mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }> };
    expect(shown.length).toBeGreaterThan(3);
    expect(shown).toEqual(ld.mainEntity.map((q) => [q.name, q.acceptedAnswer.text]));
  });

  it("each mail button shows the address too, for a phone with no mail app set up", () => {
    const buttons = [...home.matchAll(/<a class="btn" href="mailto:[^"]+">[^<]*<\/a><\/p>\s*(<p[^>]*>.*?<\/p>)?/g)];
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect(b[1] ?? "").toContain(">info@my302studio.com</a>");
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

  it("no screen colours text with --ink, which stays dark when the phone is in dark mode", () => {
    expect(styles.length).toBeGreaterThan(10);
    const bad = styles.filter((f) => /(^|[;{\s])color:\s*var\(--ink/m.test(readFileSync(`app/styles/${f}`, "utf8")));
    expect(bad).toEqual([]);
  });

  it("a clip preview fills its card instead of sitting left of a blank strip", () => {
    const rule = /\n\.clip-media \{([^}]*)\}/.exec(readFileSync("app/styles/review.css", "utf8"))![1]!;
    expect(rule).toContain("width: 100%");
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
