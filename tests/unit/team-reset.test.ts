// Reset to unclaimed (owner's ask 22 Dec 2026: "studio 1 needs to go back to unclaimed at the end b/c that shouold be
// a slto for a client"). A client studio used only for 302's tests goes back to exactly what a new studio holds;
// the sample studio and any studio with real use are refused and keep every row and file.
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "@worker/env";
import { FRESH_SETTINGS, realUse, resetUnclaimed, setStudioState, studioState } from "@worker/lib/studioState";
import { sqliteD1 } from "./helpers/sqlite-d1";
import { memoryR2 } from "./helpers/r2-memory";

type DB = ReturnType<typeof sqliteD1>;
const STAMP = /(_at$|^at$)/;
function contents(db: DB): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const { name } of db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]) {
    const rows = db.raw.prepare(`SELECT * FROM "${name}"`).all() as Record<string, unknown>[];
    out[name] = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !STAMP.test(k))));
  }
  return out;
}

let db: DB;
let r2: ReturnType<typeof memoryR2>;
let env: Env;
beforeEach(async () => {
  db = sqliteD1();
  r2 = memoryR2();
  env = { DB: db.DB, FILES: r2.FILES, STUDIO_SLUG: "acme", DEVELOPER_EMAIL: "dev@example.test" } as unknown as Env;
  // A 302 test run: an owner signed in, a TEST- upload with a clip, an email sent, settings changed, paused once.
  db.raw.exec(`
    INSERT INTO users (id, email, role, last_login_at) VALUES ('u1', 'owner@example.test', 'owner', '2026-12-22T10:00:00.000Z');
    INSERT INTO dumps (id, door, status) VALUES ('d1', 'new', 'ready');
    INSERT INTO assets (id, dump_id, file_name, mime_type, r2_key) VALUES ('a1', 'd1', 'TEST-10min.mp4', 'video/mp4', 'dumps/d1/a1.mp4');
    INSERT INTO emails_sent (id, kind, to_email, subject) VALUES ('e1', 'weekly_recap', 'owner@example.test', 'Weekly recap');
    UPDATE settings SET value = '["owner@example.test"]' WHERE key = 'notify_emails';
    UPDATE voice SET enabled = 1;
  `);
  await setStudioState(db.DB, { paused: true });
  await r2.FILES.put("dumps/d1/a1.mp4", new Uint8Array(1000));
  await r2.FILES.put("clips/c1.mp4", new Uint8Array(500));
});

describe("reset to unclaimed", () => {
  it("leaves exactly what a new studio holds: no owner, no rows, no files, not paused", async () => {
    expect(await realUse(env)).toBeNull();
    const r = await resetUnclaimed(env);
    expect(r).toMatchObject({ ok: true, files: 2, leftTables: [] });
    expect(contents(db)).toEqual(contents(sqliteD1()));
    expect((await r2.FILES.list({})).objects).toHaveLength(0);
    expect(await studioState(db.DB, Date.now() + 60_000)).toEqual({ paused: false, deleteAt: null, deletedAt: null });
  });
  it("counts a renamed re-upload (TEST2-) as a 302 test file", async () => {
    db.raw.exec("INSERT INTO assets (id, dump_id, file_name, mime_type, r2_key) VALUES ('a3', 'd1', 'TEST2-10min.mp4', 'video/mp4', 'k3')");
    expect(await realUse(env)).toBeNull();
  });
  it("its seed list matches the migrations' own seeds", () => {
    const fresh = sqliteD1().raw.prepare("SELECT key, value FROM settings ORDER BY key").all() as { key: string; value: string }[];
    expect(fresh.map((x) => [x.key, x.value])).toEqual([...FRESH_SETTINGS].sort((a, b) => a[0].localeCompare(b[0])));
  });
  const claim = (email: string) => void db.raw.prepare("INSERT INTO settings (key, value) VALUES ('owner_email', ?)").run(JSON.stringify(email));
  it.each(["dev@example.test", "dev+studio1@example.test"])("still resets a studio 302 claimed itself for testing (%s)", async (email) => {
    claim(email);
    expect(await resetUnclaimed(env)).toMatchObject({ ok: true, files: 2 });
    expect(contents(db)).toEqual(contents(sqliteD1()));
  });
  it("never resets when the claim cannot be read", async () => {
    db.raw.exec("INSERT INTO settings (key, value) VALUES ('owner_email', 'not json')");
    const before = contents(db);
    await expect(resetUnclaimed(env)).rejects.toThrow();
    expect(contents(db)).toEqual(before);
    expect((await r2.FILES.list({})).objects).toHaveLength(2);
  });
  const theirs = /owner who is not 302/;
  const refused: [string, () => void | Promise<void>, RegExp][] = [
    ["a client who claimed it and has uploaded nothing", () => void (db.raw.exec("DELETE FROM assets"), claim("client@example.test")), theirs],
    ["a client who only recorded their voice", () => void (db.raw.exec("DELETE FROM assets; UPDATE voice SET sample_r2_key = 'voice/sample.webm'"), claim("client@example.test")), theirs],
    ["a studio handed to a client by its OWNER_EMAIL secret", () => void ((env as { OWNER_EMAIL?: string }).OWNER_EMAIL = "client@example.test"), theirs],
    ["a claimed studio when the developer address is not set", () => void (delete (env as { DEVELOPER_EMAIL?: string }).DEVELOPER_EMAIL, claim("dev@example.test")), theirs],
    ["the sample studio", () => void ((env as { DEMO_MODE?: string }).DEMO_MODE = "1"), /sample studio/],
    ["a studio on the client's own storage", () => void ((env as { FILES_PLACE?: string }).FILES_PLACE = "own"), /own storage/],
    ["a client's own upload", () => void db.raw.exec("INSERT INTO assets (id, dump_id, file_name, mime_type, r2_key) VALUES ('a2', 'd1', 'my-talk.mp4', 'video/mp4', 'k')"), /not 302 test files/],
    ["a client's file that only looks numbered", () => void db.raw.exec("INSERT INTO assets (id, dump_id, file_name, mime_type, r2_key) VALUES ('a2', 'd1', 'TESTIMONY-2.mp4', 'video/mp4', 'k')"), /not 302 test files/],
    ["a client's photo", () => void db.raw.exec("INSERT INTO brand_docs (id, file_name, mime_type, r2_key) VALUES ('b1', 'logo.png', 'image/png', 'k')"), /not 302 test files/],
    ["a post that went out", () => void db.raw.exec("INSERT INTO clips (id, asset_id, dump_id, start_s, end_s, recipe, r2_key) VALUES ('c1', 'a1', 'd1', 0, 30, 'story', 'clips/c1.mp4'); INSERT INTO posts (id, clip_id, platform, scheduled_at, status) VALUES ('p1', 'c1', 'tiktok', '2026-12-22T17:00:00Z', 'posted')"), /posted/],
    ["a connected account", () => void db.raw.exec("INSERT INTO connections (service, status) VALUES ('buffer', 'ok')"), /connected account/],
  ];
  for (const [name, arrange, why] of refused) {
    it(`refuses ${name} and changes nothing`, async () => {
      await arrange();
      const before = contents(db);
      const r = await resetUnclaimed(env);
      expect(r.ok).toBe(false);
      expect(r.why).toMatch(why);
      expect(contents(db)).toEqual(before);
      expect((await r2.FILES.list({})).objects).toHaveLength(2);
    });
  }
});

describe("reset when storage or the database fails", () => {
  const down = async () => {
    throw new Error("unavailable");
  };
  it.each(["list", "delete"] as const)("a failed files %s is never ok, keeps every row, and a rerun finishes", async (op) => {
    const before = contents(db);
    await expect(resetUnclaimed({ ...env, FILES: { ...r2.FILES, [op]: down } as unknown as R2Bucket })).rejects.toThrow("unavailable");
    expect(contents(db)).toEqual(before);
    expect(await resetUnclaimed(env)).toMatchObject({ ok: true, files: 2 });
    expect(contents(db)).toEqual(contents(sqliteD1()));
  });
  it("a table that will not empty is never ok, and a rerun finishes", async () => {
    db.raw.exec("CREATE TRIGGER stuck BEFORE DELETE ON emails_sent BEGIN SELECT RAISE(ABORT, 'unavailable'); END");
    expect(await resetUnclaimed(env)).toMatchObject({ ok: false, leftTables: ["emails_sent"] });
    db.raw.exec("DROP TRIGGER stuck");
    expect(await resetUnclaimed(env)).toMatchObject({ ok: true, leftTables: [] });
    expect(contents(db)).toEqual(contents(sqliteD1()));
  });
});
