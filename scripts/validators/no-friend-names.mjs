// Public repo: no friend's or host's first name (and not the host's old sending domain) in any tracked file, path or
// text. The names live once in scripts/lib/friend-names.mjs (stored reversed, so this file is clean too). The report
// says file:line only; it never prints the name it found.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { FRIEND_NAMES_RE } from "../lib/friend-names.mjs";

/** Problems for [{ path, text }] (text null = a binary file, whose path is still checked). Pure. */
export function findFriendNames(entries) {
  const problems = [];
  for (const e of entries) {
    if (FRIEND_NAMES_RE.test(e.path)) problems.push(`${e.path}: the file's own path carries a friend's name`);
    if (e.text == null) continue;
    const lines = e.text.split("\n");
    for (let i = 0; i < lines.length; i++) if (FRIEND_NAMES_RE.test(lines[i])) problems.push(`${e.path}:${i + 1}: a friend's name or the host's old domain`);
  }
  return problems;
}

/** Tracked files, text read as UTF-8; a file with a NUL byte is binary (path only). A tracked file that is missing from disk (deleted, not yet committed) is skipped. */
export async function readTracked(root) {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 }).split("\0").filter(Boolean);
  const out = [];
  for (const f of tracked) {
    let buf;
    try { buf = await readFile(path.join(root, f)); } catch { continue; }
    out.push({ path: f, text: buf.includes(0) ? null : buf.toString("utf8") });
  }
  return out;
}

export default async function ({ root }) {
  const entries = await readTracked(root);
  return { items: entries.length, problems: findFriendNames(entries) };
}
