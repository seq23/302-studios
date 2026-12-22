// Every job type has a GitHub Actions workflow with `repository_dispatch: types: [<type>]`, and every job-<type>.yml
// lets its jobs run on workflow_dispatch, the way the Worker starts them (worker/services/github.ts): a job `if:`
// that allows only repository_dispatch skipped every studio1 cut on 22 Dec 2026.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export default async function ({ root }) {
  // The jobs.type CHECK as the LAST migration that defines it leaves it (0015 rebuilt the table
  // to add 'fullvideo'; reading only 0001 would miss a new type).
  const dir0 = path.join(root, "migrations");
  let m = null;
  for (const f of (await readdir(dir0)).filter((x) => x.endsWith(".sql")).sort()) {
    const all = [...(await readFile(path.join(dir0, f), "utf8")).matchAll(/type TEXT NOT NULL CHECK \(type IN \(([^)]+)\)\)/g)];
    if (all.length) m = all[all.length - 1];
  }
  if (!m) throw new Error("jobs.type CHECK not found in migrations/");
  const types = [...m[1].matchAll(/'(\w+)'/g)].map((x) => x[1]);
  const dir = path.join(root, ".github", "workflows");
  const files = (await readdir(dir)).filter((f) => /\.ya?ml$/.test(f));
  const listened = new Set();
  for (const f of files) {
    const y = await readFile(path.join(dir, f), "utf8");
    const block = y.match(/repository_dispatch:\s*\n\s*types:\s*\[([^\]]+)\]/);
    if (block) for (const t of block[1].split(",")) listened.add(t.trim().replace(/['"]/g, ""));
  }
  const problems = types.filter((t) => !listened.has(t)).map((t) => `job type '${t}' has no workflow listening for repository_dispatch '${t}'`);
  for (const t of types) {
    const f = path.join(dir, `job-${t}.yml`);
    const y = await readFile(f, "utf8").catch(() => null);
    if (y === null) continue;
    if (!/^\s*workflow_dispatch:/m.test(y)) problems.push(`job-${t}.yml: the Worker starts jobs with workflow_dispatch, which this file does not accept`);
    for (const m of y.matchAll(/^\s+if:.*event_name\s*==\s*'repository_dispatch'.*$/gm)) if (!/workflow_dispatch/.test(m[0])) problems.push(`job-${t}.yml: a job runs only on repository_dispatch, so every job the Worker starts is skipped (${m[0].trim()})`);
  }
  return { items: types.length, problems };
}
