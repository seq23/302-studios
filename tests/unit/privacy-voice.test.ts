// The site privacy page says what happens to a voice sample, to photos and to the sample studio. Each sentence is
// tied to the thing it describes, so the page cannot drift from the product (week-fixes items 4, 7 and 9).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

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
