// The site privacy page says what happens to a voice sample, to photos and to the sample studio. Each sentence is
// tied to the thing it describes, so the page cannot drift from the product (week-fixes items 4, 7 and 9).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { KEEP_ORIGINALS_DEFAULT } from "../../shared/creatorSettings";

const page = readFileSync("site/public/privacy.html", "utf8").replace(/<[^>]+>/g, "");

describe("the privacy page tells the truth about voice, photos and the sample studio", () => {
  it("names the voice sample: what, which provider, where, how long and how to delete it", () => {
    expect(page).toMatch(/about three minutes/);
    expect(page).toMatch(/Chatterbox/);
    expect(page).toMatch(/file storage at Cloudflare/);
    expect(page).toMatch(/until you delete them or your studio is closed, and then delete them within 30 days/);
    // the button she is told to press really exists on the Voice screen
    expect(readFileSync("app/pages/Voice.tsx", "utf8")).toContain("Delete my voice");
    expect(page).toContain("Delete my voice");
  });
  it("says client photos are not sent to Hugging Face, and the Worker really never builds that call for a client", () => {
    expect(page).toMatch(/not sent to Hugging Face/);
    expect(readFileSync("worker/jobs/photopack.ts", "utf8")).toMatch(/mayConnect\(env, "huggingface"\)/);
  });
  it("says the sample studio resets nightly, and the reset workflow runs every night", () => {
    expect(page).toMatch(/sample studio[\s\S]{0,200}pretend[\s\S]{0,200}every night/);
    expect(readFileSync(".github/workflows/demo-reset.yml", "utf8")).toMatch(/cron:\s*"0 3 \* \* \*"/);
  });
  it("names GitHub as the temporary computer that handles files", () => {
    expect(page).toMatch(/GitHub lends us a temporary computer/);
  });
});

describe("302's own home page", () => {
  const read = (f: string) => readFileSync(`site/public/${f}`, "utf8");

  it("How it works and the FAQ both say AI makes voice overs, hers only if she records one (panel legal floor 3)", () => {
    const html = read("index.html");
    const how = html.slice(html.indexOf("How does it work?"), html.indexOf('id="does"'));
    const faq = [...html.matchAll(/<details><summary><h3>Who handles my footage\?<\/h3><\/summary><p>(.*?)<\/p><\/details>/g)].map((m) => m[1]);
    const ld = JSON.parse(/<script type="application\/ld\+json">(\{[^\n]*"FAQPage"[^\n]*\})<\/script>/.exec(html)![1]!) as { mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }> };
    const answer = ld.mainEntity.find((q) => q.name === "Who handles my footage?")!.acceptedAnswer.text;
    expect(faq).toEqual([answer]);
    for (const part of [how, answer]) {
      expect(part).toContain("AI");
      expect(part).toMatch(/makes? (a )?voice over/);
      expect(part).toContain("from a sample of your own voice, only if you record one");
    }
  });

  it("every rule in the stylesheet closes, so none is silently dropped", () => {
    let depth = 0;
    for (const ch of read("style.css").replace(/\/\*[\s\S]*?\*\//g, "")) {
      if (ch === "{") depth++;
      if (ch === "}") depth--;
      expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
  });
});

describe("the privacy page tells the truth about her own storage", () => {
  it("says originals there are cleared only with Keep my originals off, which is on unless she turns it off", () => {
    expect(KEEP_ORIGINALS_DEFAULT).toBe(true);
    expect(page).toMatch(/still clears some of them there/);
    expect(page).toMatch(/original uploads there only if you turn off Keep my originals/);
    expect(readFileSync("app/components/CreatorSettings.tsx", "utf8")).toContain('label="Keep my originals"');
  });
});
