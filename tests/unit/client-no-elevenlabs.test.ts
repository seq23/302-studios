// A 302 client (and the sample studio) cannot connect ElevenLabs (shared/connectOnly.ts), so no screen of hers
// may name it: not its health light, not the Home voice line, not its two help guides. A host studio is unchanged.
import { describe, expect, it } from "vitest";
import { homeVoiceCard } from "@worker/domain/voiceEngine";
import { listHealth, setHealth } from "@worker/lib/db";
import { searchGuides, visibleGuides } from "../../app/lib/guides";
import { sqliteD1 } from "./helpers/sqlite-d1";

const client = { STUDIO_KIND: "client" };
const host = { STUDIO_KIND: "host-accounts" };

describe("no ElevenLabs where it cannot be connected", () => {
  it("its health light is listed for a host studio and left out for a client", async () => {
    const { DB } = sqliteD1();
    await setHealth(DB, "Voice · ElevenLabs", "red", "ElevenLabs key rejected");
    await setHealth(DB, "Buffer", "green", "ok");
    expect((await listHealth(DB, host)).map((h) => h.name)).toEqual(["Buffer", "Voice · ElevenLabs"]);
    expect((await listHealth(DB, client)).map((h) => h.name)).toEqual(["Buffer"]);
  });
  it("the Home voice line offers Premium to a host studio, never to a client", () => {
    const base = { hasSample: true, engine: "built-in" as const, connection: null, problem: null };
    expect(homeVoiceCard({ ...base, canPremium: true }).line).toMatch(/Premium/);
    const line = homeVoiceCard({ ...base, canPremium: false }).line;
    expect(line).toBe("Built-in voice ready");
    expect(line).not.toMatch(/premium|eleven/i);
  });
  it("the connect guides are hidden from a client's list and search, shown to a host studio", () => {
    const slugs = (l: { slug: string }[]) => l.map((g) => g.slug);
    for (const s of ["connect-elevenlabs", "reconnect-elevenlabs"]) {
      expect(slugs(visibleGuides("open"))).toContain(s);
      expect(slugs(visibleGuides("open", true))).not.toContain(s);
    }
    expect(slugs(searchGuides("elevenlabs", "open"))).toContain("connect-elevenlabs");
    expect(slugs(searchGuides("elevenlabs", "open", true))).not.toContain("connect-elevenlabs");
  });
  it("the voice-over guide a client reads never names ElevenLabs or a premium voice", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("help/guides/make-a-voice-over.md", "utf8")).not.toMatch(/eleven|premium/i);
  });
});
