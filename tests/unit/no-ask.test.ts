// A flyer post pushes nobody (her words, 1 Jan 2027): the writer is told, and a second model check
// reads what was written and rewrites any ask, including one the writer made up. No word list.
import { afterEach, describe, expect, it, vi } from "vitest";
import { harness } from "./helpers/studio-fix-env";
import { saveConnection } from "@worker/lib/connections";
import { noAsk } from "@worker/lib/noAsk";

afterEach(() => vi.unstubAllGlobals());

const says = (content: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: "stop" }] }));

/** A studio with a model key; each check call is answered by the next reply, then the last repeats. */
async function studio(...replies: (unknown | null)[]) {
  const h = await harness({ FAKE_SERVICES: "0" } as never);
  await saveConnection(h.env, "openrouter", "sk-test", "ok", {});
  const asked: string[][] = [];
  let n = 0;
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    const reply = replies[Math.min(n, replies.length - 1)];
    if (reply === null) return new Response("down", { status: 500 });
    const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
    asked.push((JSON.parse(body.messages.at(-1)!.content) as { items: string[] }).items);
    n += 1;
    return says(reply);
  }));
  return { env: h.env, asked };
}
const item = (asks: boolean, text: string) => ({ asks, text });

describe("the no-ask check on a flyer's words", () => {
  it("keeps a clean line word for word and rewrites an ask the model made up", async () => {
    const s = await studio(
      { items: [item(false, "Doors open at ten!!"), item(true, "Saturday dates are open.")] },
      { items: [item(false, "Saturday dates are open.")] },
    );
    expect(await noAsk(s.env, ["Doors open at ten.", "Message us to reserve your date today.", ""])).toEqual(["Doors open at ten.", "Saturday dates are open.", ""]);
    expect(s.asked).toEqual([["Doors open at ten.", "Message us to reserve your date today."], ["Saturday dates are open."]]);
  });

  it("drops a line whose rewrite still asks", async () => {
    const s = await studio({ items: [item(true, "Come see us soon.")] }, { items: [item(true, "Visit us.")] });
    expect(await noAsk(s.env, ["Book now."])).toEqual([""]);
  });

  it("gives nothing back when no model answers, on the first read or the second", async () => {
    expect(await noAsk((await studio(null)).env, ["Book now."])).toBeNull();
    expect(await noAsk((await studio({ items: [item(true, "Dates are open.")] }, null)).env, ["Book now."])).toBeNull();
  });

  it("does not believe an answer that skips a line", async () => {
    const s = await studio({ items: [item(false, "Doors open at ten.")] });
    expect(await noAsk(s.env, ["Doors open at ten.", "Book now."])).toBeNull();
  });
});
