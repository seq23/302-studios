// The one email-code module both logins use (studio Worker and my302studio.com/team).
import { describe, expect, it } from "vitest";
import { CODES_PER_EMAIL, MAX_ATTEMPTS, checkCode, consumeCode, devCodeField, mintCode, underIpLimit } from "../../shared/emailCode";
import { sqliteD1 } from "./helpers/sqlite-d1";

const team = () => sqliteD1("../../../site/migrations");

describe("emailCode", () => {
  it("dev_code only when fakes are on AND the host is loopback", () => {
    expect(devCodeField(true, "http://localhost/x", "123456")).toEqual({ dev_code: "123456" });
    expect(devCodeField(true, "http://127.0.0.1:8787/x", "123456")).toEqual({ dev_code: "123456" });
    expect(devCodeField(true, "https://my302studio.com/x", "123456")).toEqual({});
    expect(devCodeField(true, "https://localhost.evil.example/x", "123456")).toEqual({});
    expect(devCodeField(false, "http://localhost/x", "123456")).toEqual({});
    expect(devCodeField(true, "not a url", "123456")).toEqual({});
  });

  it("works the same on both code tables, stores only a hash, and refuses a table it does not know", async () => {
    for (const [mk, t] of [[() => team(), "team_codes"], [() => sqliteD1(), "login_codes"]] as const) {
      const d = mk();
      const m = await mintCode(d.DB, t, "a@example.test");
      if (!m.ok) throw new Error("mint");
      const stored = JSON.stringify(d.raw.prepare(`SELECT * FROM ${t}`).all());
      expect(stored).not.toContain(m.code);
      const c = await checkCode(d.DB, t, "a@example.test", m.code);
      expect(c.ok).toBe(true);
      if (c.ok) {
        expect(await consumeCode(d.DB, t, c.id)).toBe(true);
        expect(await consumeCode(d.DB, t, c.id)).toBe(false);
      }
    }
    await expect(mintCode(team().DB, "users; DROP TABLE x" as never, "a@example.test")).rejects.toThrow();
  });

  it("takes the try before the compare: the 6th check never happens, even with the right code", async () => {
    const d = team();
    const m = await mintCode(d.DB, "team_codes", "a@example.test");
    if (!m.ok) throw new Error("mint");
    const wrong = m.code === "000000" ? "111111" : "000000";
    for (let i = 0; i < MAX_ATTEMPTS; i++) expect((await checkCode(d.DB, "team_codes", "a@example.test", wrong)).ok).toBe(false);
    const r = await checkCode(d.DB, "team_codes", "a@example.test", m.code);
    expect(r).toMatchObject({ ok: false, status: 429 });
  });

  it("an expired or missing code is refused", async () => {
    const d = team();
    expect(await checkCode(d.DB, "team_codes", "a@example.test", "123456")).toMatchObject({ ok: false, status: 401 });
    const m = await mintCode(d.DB, "team_codes", "a@example.test");
    if (!m.ok) throw new Error("mint");
    d.raw.exec("UPDATE team_codes SET expires_at = '2000-01-01T00:00:00.000Z'");
    expect(await checkCode(d.DB, "team_codes", "a@example.test", m.code)).toMatchObject({ ok: false, status: 401 });
  });

  it("a sixth code in 15 minutes for one email is refused", async () => {
    const d = team();
    for (let i = 0; i < CODES_PER_EMAIL; i++) expect((await mintCode(d.DB, "team_codes", "a@example.test")).ok).toBe(true);
    expect(await mintCode(d.DB, "team_codes", "a@example.test")).toEqual({ ok: false, reason: "too_many" });
  });

  it("the per-connection limit counts atomically, and a failing store is a refusal", async () => {
    const d = team();
    const r = await Promise.all(Array.from({ length: 5 }, () => underIpLimit(d.DB, "t", "203.0.113.1", 3)));
    expect(r.filter(Boolean)).toHaveLength(3);
    const broken = { prepare() { throw new Error("down"); } } as never;
    expect(await underIpLimit(broken, "t", "203.0.113.1", 3)).toBe(false);
  });
});
