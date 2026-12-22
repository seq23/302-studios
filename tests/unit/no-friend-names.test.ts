import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs, no types
import { FRIEND_NAMES, FRIEND_NAMES_RE, friendNameIn } from "../../scripts/lib/friend-names.mjs";
// @ts-expect-error plain .mjs, no types
import guard, { findFriendNames } from "../../scripts/validators/no-friend-names.mjs";

// This public repo must hold no friend's or host's first name in a current file. The guard reads its list from
// scripts/lib/friend-names.mjs (stored reversed); the tests below build every name from that list, never type one.
describe("no friend names in tracked files", () => {
  it("the list holds the five names and the old domain, none spelled in this file", () => {
    expect(FRIEND_NAMES).toHaveLength(6);
    expect(FRIEND_NAMES.filter((n: string) => n.includes("."))).toEqual([]);
    for (const n of FRIEND_NAMES) expect(friendNameIn(`a line about ${n.toUpperCase()}'s studio`)?.toLowerCase()).toBe(n);
    expect(friendNameIn("host1, legacya, studios.example, a client studio")).toBeNull();
  });

  it("the list is exactly the six names (pinned by sha256, so a dropped or edited name goes red without this file spelling it)", () => {
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    expect(FRIEND_NAMES.map(sha).sort()).toEqual([
      "63fb6da3b4fc5bf2f9a134b2f8a767e53509da861a67052bd137266a4748afc7",
      "8d20e19b8fc57df7cf425bb96337dd498403f13124ffc22bcd1cba5d9e8445d2",
      "917ebb3396b2ff2e27b75e3fe421b1edc07b998f74350472f3abc5c6620a68db",
      "a2114e464a6b56701ee1ac601abd50b761c30c1a17a5313395089feaf9304812",
      "b8a83fad2b69c5a23e46d785a9f7d0d36931e33c2b57f5633b4cc07d459e8978",
      "e19f854bc9721a55f1055c06df7acc5a9f004aa3dc86eab1fa80dcb7088652b7",
    ]);
  });

  it("a name in a line, a path or a hostname fails; the report never prints the name", () => {
    for (const n of FRIEND_NAMES) {
      const found = findFriendNames([
        { path: "docs/a.md", text: `fine\nhello ${n}\n` },
        { path: `site/${n}-logo.png`, text: null },
        { path: "x.ts", text: `const u = "https://${n}.studios.example"` },
      ]);
      expect(found).toEqual(["docs/a.md:2: a friend's name or the host's old domain", `site/${n}-logo.png: the file's own path carries a friend's name`, "x.ts:1: a friend's name or the host's old domain"]);
      expect(found.filter((p: string) => p.startsWith("docs") || p.startsWith("x.ts")).join("")).not.toMatch(FRIEND_NAMES_RE);
    }
  });

  it("clean text and an empty list pass", () => {
    expect(findFriendNames([{ path: "a.md", text: "a host-run studio, the original studio\nstudio1, demo" }])).toEqual([]);
    expect(findFriendNames([])).toEqual([]);
  });

  it("the real tree: every tracked file is clean, and the check really read files", async () => {
    const r = await guard({ root: path.resolve(__dirname, "../..") });
    expect(r.items).toBeGreaterThan(500);
    expect(r.problems).toEqual([]);
  });

  it("a planted name in a real git checkout turns the validator red (file:line only)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friend-names-"));
    const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
    git("init", "-q");
    mkdirSync(path.join(dir, "docs"));
    writeFileSync(path.join(dir, "docs", "ok.md"), "nothing here\n");
    writeFileSync(path.join(dir, "docs", "bad.md"), `line one\nthanks to ${FRIEND_NAMES[0]}\n`);
    git("add", "-A");
    const r = await guard({ root: dir });
    expect(r.items).toBe(2);
    expect(r.problems).toEqual(["docs/bad.md:2: a friend's name or the host's old domain"]);
  });
});
