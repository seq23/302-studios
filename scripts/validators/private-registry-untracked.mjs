// A client studio handed over at my302studio.com/team/new keeps its name, owner and logo in the team database only;
// at deploy time it is written to studios/.private/<slug>.json and wrangler.deploy.jsonc (both carry the name). This
// repo is public, so both must be gitignored and nothing under them may be tracked.
import { execSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

const NEEDED = ["studios/.private/", "wrangler.deploy.jsonc"];

/** Problems for a .gitignore text and a list of tracked paths. Pure. */
export function checkPrivate(gitignore, tracked) {
  const problems = [];
  const lines = gitignore.split("\n").map((l) => l.trim());
  for (const n of NEEDED) if (!lines.includes(n)) problems.push(`.gitignore does not list ${n}: a handed-over client's name would be committed`);
  for (const f of tracked) if (f.startsWith("studios/.private/") || f === "wrangler.deploy.jsonc") problems.push(`${f} is tracked: it holds a handed-over client's name`);
  return problems;
}

export default async function ({ root }) {
  const gitignore = await readFile(path.join(root, ".gitignore"), "utf8").catch(() => "");
  const tracked = execSync("git ls-files", { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
  return { items: NEEDED.length, problems: checkPrivate(gitignore, tracked) };
}
