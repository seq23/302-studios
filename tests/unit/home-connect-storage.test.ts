// Home's one calm "Connect your storage" step (owner, 21 Dec 2026: every studio keeps its files on its own storage).
// It shows while no storage is connected, first, and cannot be hidden by a dismissal; it never shows once storage is
// connected, nor while the saved settings could not be read (then we do not know that nothing is connected).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import type { Env, Vars } from "@worker/env";
import { fakeServices } from "@worker/env";
import { home, connectStorageNotice, storage302Notice } from "@worker/routes/home";
import { sqliteD1 } from "./helpers/sqlite-d1";
import { memoryR2 } from "./helpers/r2-memory";
import { ownerCookie } from "./helpers/owner-session";

const BASE = "http://w.example";
const app = new Hono<{ Bindings: Env; Variables: Vars }>();
app.use("*", async (c, next) => {
  c.set("fake", fakeServices(c.env));
  c.set("user", { id: "usr_owner", email: "owner@example.com", role: "owner" } as Vars["user"]);
  await next();
});
app.route("/api/home", home);

function envWith(extra: Record<string, string>) {
  const db = sqliteD1();
  const env = { DB: db.DB, FILES: memoryR2().FILES, OWNER_EMAIL: "owner@example.com", SESSION_SECRET: "s", SECRETS_KEY: "YcLVEjArFviauClfN6thsYumeyr3wqfUT9D2VnMNTm0=", APP_NAME: "Sample Studio", FAKE_SERVICES: "1", AUTH_MODE: "code", PUBLIC_BASE_URL: BASE, GITHUB_REPO: "example/studio-jobs", ...extra } as unknown as Env;
  return { db, env };
}
async function getHome(env: Env, path = "/api/home", method = "GET", body?: unknown) {
  const res = await app.request(`${BASE}${path}`, { method, headers: { "content-type": "application/json", cookie: await ownerCookie(env) }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  return { status: res.status, json: (await res.json().catch(() => ({}))) as { notices: { items: { key: string; kind: string }[]; total: number } } };
}

describe("Home: Connect your storage", () => {
  it("pure rule: only when nothing is connected and the settings were read", () => {
    expect(connectStorageNotice({ HOST_STORAGE_GB: "0" })).toMatchObject({ kind: "connect_storage" });
    expect(connectStorageNotice({ FILES_PLACE: "none" })).toMatchObject({ kind: "connect_storage" });
    expect(connectStorageNotice({ FILES_PLACE: "own", HOST_STORAGE_GB: "0" })).toBeNull();
    expect(connectStorageNotice({ FILES_PLACE: "host", HOST_STORAGE_GB: "0" })).toBeNull(); // old host files still being read
    expect(connectStorageNotice({ FILES_PLACE: "none", FILES_UNSURE: "1" })).toBeNull(); // unreadable settings: say nothing untrue
  });

  it("the real route puts it first, keeps it through a dismissal, and drops it once storage is connected", async () => {
    const { db, env } = envWith({ HOST_STORAGE_GB: "0", FILES_PLACE: "none" });
    const first = (await getHome(env)).json.notices.items;
    expect(first[0]).toMatchObject({ kind: "connect_storage", key: "notice:connect-storage" });
    // a lying or old dismissal row does not hide it
    db.raw.exec("INSERT INTO dismissals (key) VALUES ('notice:connect-storage')");
    expect((await getHome(env)).json.notices.items[0]?.kind).toBe("connect_storage");
    const own = envWith({ FILES_PLACE: "own", HOST_STORAGE_GB: "0" });
    expect((await getHome(own.env)).json.notices.items.map((n) => n.kind)).not.toContain("connect_storage");
    const unsure = envWith({ FILES_PLACE: "none", FILES_UNSURE: "1", HOST_STORAGE_GB: "0" });
    expect((await getHome(unsure.env)).json.notices.items.map((n) => n.kind)).not.toContain("connect_storage");
  });

  it("the card cannot be hidden on the screen and sends her to the Storage screen", () => {
    const src = readFileSync("app/pages/Home.tsx", "utf8");
    expect(src).toMatch(/n\.kind === "connect_storage" \? null : <DismissButton/);
    expect(src).toMatch(/to="\/settings#own-storage"/);
  });
});

// 302 stores the client's files (owner of 302 Studios, 30 Dec 2026): Home says so once, in place of the step.
describe("Home: 302 stores your files", () => {
  const GiB = 1024 ** 3;
  it("pure rule: only on 302's storage with a share and readable settings", () => {
    expect(storage302Notice({ HOST_STORAGE_GB: "40" })).toEqual({ key: "notice:storage-302", kind: "storage_302", share_bytes: 40 * GiB });
    expect(storage302Notice({ HOST_STORAGE_GB: "0" })).toBeNull();
    expect(storage302Notice({ FILES_PLACE: "own", HOST_STORAGE_GB: "40" })).toBeNull(); // her own storage wins
    expect(storage302Notice({ FILES_PLACE: "none", HOST_STORAGE_GB: "40" })).toBeNull();
    expect(storage302Notice({ HOST_STORAGE_GB: "40", FILES_UNSURE: "1" })).toBeNull(); // unreadable settings: say nothing untrue
    expect(storage302Notice({})).toBeNull(); // a studio with no share var is not on 302's storage
  });

  // Home shows one notice at a time (HOME_CAPS.notices), so a brand-new studio sees the profile card first.
  it("the real route never shows the storage step on 302's storage; the note follows the profile card and a dismissal hides it", async () => {
    const { env } = envWith({ HOST_STORAGE_GB: "40" });
    const home = async () => (await getHome(env)).json.notices;
    const kinds = async () => (await home()).items.map((n) => n.kind);
    const dismiss = async (key: string) => expect((await getHome(env, "/api/home/dismiss", "POST", { key })).status).toBe(200);
    expect(await kinds()).toEqual(["profile"]);
    expect((await home()).total).toBe(2); // the profile card and the 302 note, never a storage step
    await dismiss("notice:profile");
    expect(await kinds()).toEqual(["storage_302"]);
    await dismiss("notice:storage-302");
    expect(await kinds()).toEqual([]);
  });
});
