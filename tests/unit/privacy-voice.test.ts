// The site privacy page says what happens to a voice sample, to photos and to the sample studio. Each sentence is
// tied to the thing it describes, so the page cannot drift from the product (week-fixes items 4, 7 and 9).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DELETE_AFTER_POSTED_DAYS, DELETE_UNAPPROVED_DAYS, storageAction, WARN_DAYS_BEFORE } from "../../worker/domain/fullVideo";
import { rawRuleWords } from "../../worker/lib/storage";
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
    // The Keep my originals promise covers clip uploads only: a full video's upload goes regardless.
    expect(page).toMatch(/Originals you upload to make clips are cleared there only if you turn off Keep my originals/);
    expect(page).not.toMatch(/original uploads there only if/);
    expect(readFileSync("app/components/CreatorSettings.tsx", "utf8")).toContain('label="Keep my originals"');
  });
});

describe("full videos for YouTube are kept for the time the code says, on every storage", () => {
  const made = "2026-03-01T00:00:00.000Z";
  const after = (days: number) => new Date(Date.parse(made) + days * 86400_000);
  const act = (status: string, posted: boolean, days: number) => storageAction({ status, created_at: made, posted_at: posted ? made : null, file_deleted_at: null }, after(days));
  const full = page.slice(page.indexOf("Full videos for YouTube"), page.indexOf("Your words, covers"));

  it("the privacy page's days are the code's days", () => {
    expect(full).toContain(`deleted ${DELETE_AFTER_POSTED_DAYS} days after it posts`);
    expect(full).toContain(`deleted ${DELETE_UNAPPROVED_DAYS} days after it is made, with a warning on Home ${WARN_DAYS_BEFORE} days before`);
    expect(full).toContain("whatever Keep my originals says");
    expect(full).toContain("The file you upload is deleted as soon as the studio has made its finished copy");
    expect(full).toContain("Once you approve it, it is kept until it posts");
  });
  it("and the rule that clears them does what those sentences say", () => {
    expect(act("approved", true, DELETE_AFTER_POSTED_DAYS - 1).do).toBe("keep");
    expect(act("approved", true, DELETE_AFTER_POSTED_DAYS).do).toBe("delete");
    expect(act("draft", false, DELETE_UNAPPROVED_DAYS - WARN_DAYS_BEFORE).do).toBe("warn");
    expect(act("draft", false, DELETE_UNAPPROVED_DAYS).do).toBe("delete");
    expect(act("approved", false, 400).do).toBe("keep");
  });
  it("the storage meter and the Keep my originals hint make no promise for a full video's upload", () => {
    for (const place of ["own", "host"] as const) {
      expect(rawRuleWords(place)).toContain("originals for clips are");
      expect(rawRuleWords(place)).toContain("A full video’s upload is deleted once its finished copy is made.");
    }
    expect(readFileSync("app/components/CreatorSettings.tsx", "utf8")).toContain("A full video for YouTube is different either way: the upload is deleted once its finished copy is made.");
  });
});

describe("the privacy page says which AI drafts a profile", () => {
  it("names what is read from her accounts and that those drafts use free models, and the route asks for them", () => {
    expect(page).toMatch(/reads the posts you sent through Buffer[\s\S]{0,200}public YouTube[\s\S]{0,120}public Instagram/);
    expect(page).toMatch(/from your connected accounts, or from large or still-processing documents, always uses free AI models/);
    expect(readFileSync("worker/routes/brain.ts", "utf8")).toMatch(/suggestFromAccounts\(await getLlm\(c\.env, undefined, \{ freeOnly: true \}\)/);
    expect(readFileSync("worker/jobs/extract.ts", "utf8")).toContain("FREE_MODEL");
  });
});
