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

/** The second model's answer, when this call is the no-ask check; null for the writer's call. */
function checked(init: RequestInit | undefined, judge: (text: string) => { asks: boolean; text: string }): Response | null {
  const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
  if (!body.messages[0]!.content.startsWith("You check the words")) return null;
  const { items } = JSON.parse(body.messages.at(-1)!.content) as { items: string[] };
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items: items.map(judge) }) }, finish_reason: "stop" }] }));
}

const ASK = "Message us to reserve your date today.";

async function flyerClip() {
  const h = await harness({ FAKE_SERVICES: "0" } as never);
  await saveConnection(h.env, "openrouter", "sk-test", "ok", {});
  await h.dumpWith("dmp_f", [{ id: "ast_flyer", name: "flyer.png", mime: "image/png" }]);
  h.db.raw.exec(`UPDATE assets SET shot_sheet = '{"shots":[{"start":0,"end":5,"words":true}]}' WHERE id = 'ast_flyer'`);
  h.db.raw.exec(`INSERT INTO clips (id, asset_id, dump_id, number, start_s, end_s, recipe, hook_text, caption, hashtags, platforms, score, r2_key, status, words_pending, files_used)
    VALUES ('clp_ffffffff01', 'ast_flyer', 'dmp_f', 2, 0, 5, 'montage', '', '', '', '["tiktok"]', 80, 'clips/dmp_f/1.mp4', 'draft', 1, '["ast_flyer"]')`);
  const writer: string[] = [];
  const wrote = (init?: RequestInit) => {
    writer.push(String(init?.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ hook: "Saturday morning, sorted", caption: `Doors open at ten. ${ASK}`, hashtags: ["#open"], voice: "Doors open at ten." }) }, finish_reason: "stop" }] }));
  };
  const row = () => h.one<{ caption: string; words_pending: number }>("SELECT caption, words_pending FROM clips WHERE id = 'clp_ffffffff01'");
  return { h, writer, wrote, row };
}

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
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => checked(init, (t) => ({ asks: false, text: t })) ?? answer(hooks[n++ % 2]!)));
    expect((await wordsPass(h.env, new Date("2026-10-24T04:30:00Z"))).written).toBe(2);
    const caption = (id: string) => h.one<{ caption: string }>(`SELECT caption FROM clips WHERE id = '${id}'`).caption;
    expect(caption("clp_ffffffff01")).toContain("Doors open at ten.");
    expect(caption("clp_ffffffff01")).not.toMatch(/Book a TEST call|example\.com|Send this/);
    expect(caption("clp_ffffffff02")).toContain("Book a TEST call");
    expect(caption("clp_ffffffff02")).toContain("Send this");
  });

  it("rewrites an ask the model put in a flyer's caption itself", async () => {
    const c = await flyerClip();
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) =>
      checked(init, (t) => (t.includes(ASK) ? { asks: true, text: "Doors open at ten." } : { asks: false, text: t })) ?? c.wrote(init)));
    expect((await wordsPass(c.h.env, new Date("2026-10-24T04:30:00Z"))).written).toBe(1);
    expect(c.row().caption).toContain("Doors open at ten.");
    expect(c.row().caption).not.toContain(ASK);
    expect(c.writer[0]).toContain("Never add a call to action");
  });

  it("tells the writer what the owner said about the flyer, and lets the caption say what it announces", async () => {
    const c = await flyerClip();
    c.h.db.raw.exec(`UPDATE dumps SET notes = 'TEST rooftop supper on Saturday' WHERE id = 'dmp_f'`);
    c.h.db.raw.exec(`UPDATE clips SET on_screen = 'A flyer for a rooftop supper with lantern lights' WHERE id = 'clp_ffffffff01'`);
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      const ok = checked(init, (t) => ({ asks: false, text: t }));
      if (ok) return ok;
      asked.push(String(init?.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ hook: "Saturday has plans", caption: "Rooftop supper under lantern lights.", hashtags: ["#supper"] }) }, finish_reason: "stop" }] }));
    }));
    expect((await wordsPass(c.h.env, new Date("2026-10-24T04:30:00Z"))).written).toBe(1);
    expect(c.row().caption).toContain("Rooftop supper under lantern lights.");
    expect(asked[0]).toContain("TEST rooftop supper on Saturday");
    expect(asked[0]).toContain("Never invent an occasion");
  });

  const drafted = (more: Record<string, unknown>) =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ hook: "Saturday has plans", caption: "Doors open at ten.", ...more }) }, finish_reason: "stop" }] }));

  it("keeps on-screen lines whole when the writer gives them as one string", async () => {
    const c = await flyerClip();
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) =>
      checked(init, (t) => ({ asks: false, text: t })) ?? drafted({ beats: "For your weekend|No planning needed" })));
    expect((await wordsPass(c.h.env, new Date("2026-10-24T04:30:00Z"))).written).toBe(1);
    expect(JSON.parse(c.h.one<{ text_beats: string }>("SELECT text_beats FROM clips WHERE id = 'clp_ffffffff01'").text_beats)).toEqual(["For your weekend", "No planning needed"]);
  });

  it("drops a hashtag that asks and keeps the others", async () => {
    const c = await flyerClip();
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) =>
      checked(init, (t) => (t === "#booknow" ? { asks: true, text: "#saturday" } : { asks: false, text: t })) ?? drafted({ hashtags: ["#booknow", "#open"] })));
    expect((await wordsPass(c.h.env, new Date("2026-10-24T04:30:00Z"))).written).toBe(1);
    expect(c.h.one<{ hashtags: string }>("SELECT hashtags FROM clips WHERE id = 'clp_ffffffff01'").hashtags).toBe("#open");
  });

  it("writes nothing on a flyer when the check cannot be read: the clip waits", async () => {
    const c = await flyerClip();
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => (String(init?.body).includes("You check the words") ? new Response("down", { status: 500 }) : c.wrote(init))));
    expect((await wordsPass(c.h.env, new Date("2026-10-24T04:30:00Z"))).written).toBe(0);
    expect(c.row()).toEqual({ caption: "", words_pending: 1 });
  });
});
