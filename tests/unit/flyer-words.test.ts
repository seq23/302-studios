// A flyer whose words were still waiting at cut time gets them from the hourly words pass. Its call to
// action is the one printed on it: the pass adds neither the studio's line nor a "send this to" line.
import { afterEach, describe, expect, it, vi } from "vitest";
import { harness } from "./helpers/studio-fix-env";
import { saveConnection } from "@worker/lib/connections";
import { setSetting } from "@worker/lib/db";
import { saidNoWords } from "@worker/lib/flyer";
import { wordsPass } from "@worker/lib/wordsPass";

afterEach(() => vi.unstubAllGlobals());

const answer = (hook: string) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ hook, caption: "Doors open at ten.", hashtags: ["#open"], voice: "Doors open at ten." }) }, finish_reason: "stop" }] }), { status: 200 });

describe("words written later for a flyer", () => {
  it("only a plain no on every shot says a picture has no words", () => {
    expect(saidNoWords(JSON.stringify({ shots: [{ words: false }] }))).toBe(true);
    for (const unsure of [null, "", "{}", JSON.stringify({ shots: [] }), JSON.stringify({ shots: [{}] }), JSON.stringify({ shots: [{ words: false }, { words: true }] })]) expect(saidNoWords(unsure)).toBe(false);
  });

  it("adds no call to action to the flyer, and still adds the studio's to a plain photo", async () => {
    const h = await harness({ FAKE_SERVICES: "0" } as never);
    await saveConnection(h.env, "openrouter", "sk-test", "ok", {});
    await setSetting(h.env.DB, "studio_rules", { cta_phrases: ["Book a TEST call"], cta_link: "https://example.com/test" });
    await h.dumpWith("dmp_f", [{ id: "ast_flyer", name: "flyer.png", mime: "image/png" }, { id: "ast_plain", name: "room.png", mime: "image/png" }]);
    h.db.raw.exec(`UPDATE assets SET shot_sheet = '{"shots":[{"start":0,"end":5,"words":true}]}' WHERE id = 'ast_flyer'`);
    h.db.raw.exec(`UPDATE assets SET shot_sheet = '{"shots":[{"start":0,"end":5,"words":false}]}' WHERE id = 'ast_plain'`);
    // Numbers 2 and 5: both take a "send this to" turn.
    h.db.raw.exec(`INSERT INTO clips (id, asset_id, dump_id, number, start_s, end_s, recipe, hook_text, caption, hashtags, platforms, score, r2_key, status, words_pending, files_used)
      VALUES ('clp_ffffffff01', 'ast_flyer', 'dmp_f', 2, 0, 5, 'montage', '', '', '', '["tiktok"]', 80, 'clips/dmp_f/1.mp4', 'draft', 1, '["ast_flyer"]'),
             ('clp_ffffffff02', 'ast_plain', 'dmp_f', 5, 0, 5, 'montage', '', '', '', '["tiktok"]', 80, 'clips/dmp_f/2.mp4', 'draft', 1, '["ast_plain"]')`);
    const hooks = ["Saturday morning, sorted", "Your weekend plan"];
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => answer(hooks[n++ % 2]!)));
    expect((await wordsPass(h.env, new Date("2026-10-24T04:30:00Z"))).written).toBe(2);
    const caption = (id: string) => h.one<{ caption: string }>(`SELECT caption FROM clips WHERE id = '${id}'`).caption;
    expect(caption("clp_ffffffff01")).toContain("Doors open at ten.");
    expect(caption("clp_ffffffff01")).not.toMatch(/Book a TEST call|example\.com|Send this/);
    expect(caption("clp_ffffffff02")).toContain("Book a TEST call");
    expect(caption("clp_ffffffff02")).toContain("Send this");
  });
});
