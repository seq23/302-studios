#!/usr/bin/env node
// Puts the sample studio's media in its R2 bucket (demo302-media): licensed, faceless stock only.
//   node scripts/demo/media.mjs --check     list what would be uploaded and the total size (writes nothing)
//   node scripts/demo/media.mjs --upload    download each source in media-manifest.json once, put one object per seeded key
//   add --kinds=narration,voice to (re)upload only those kinds
// The coordinator runs --upload with 302's own Cloudflare login (CLOUDFLARE_ACCOUNT_ID set); it refuses any other target
// with the same checks as demo:reset --remote-demo.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { checkRemoteDemoTarget, demoSql, loadManifest, loadPersona, checkPersona } from "./reset.mjs";
import { parseJsonc } from "../validators/studio-isolation.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..");
const R2 = "demo302-media";

/** Which stock file each seeded key gets: the sources of its kind, round-robin by position. Pure. */
export function assignMedia(media, sources) {
  const byKind = new Map();
  for (const s of sources) byKind.set(s.kind, [...(byKind.get(s.kind) ?? []), s]);
  const out = [];
  const seen = new Map();
  const missing = new Set();
  for (const m of media) {
    const pool = byKind.get(m.kind);
    if (!pool?.length) {
      missing.add(m.kind);
      continue;
    }
    const n = seen.get(m.kind) ?? 0;
    seen.set(m.kind, n + 1);
    out.push({ key: m.key, source: pool[n % pool.length] });
  }
  return { out, missing: [...missing] };
}

/** The spoken voice a clip or mix carries (a LibriVox reading in assets/voice), or null for other kinds. Pure. */
export function voiceOverPath(source) {
  if (source.kind !== "clip" && source.kind !== "mix") return null;
  return source.voiceOver ? path.join(ROOT, "scripts", "demo", "assets", "voice", path.basename(source.voiceOver)) : "";
}

/** Why the upload must not run (null = fine). Pure. */
export function mediaProblems(manifest, assigned, missing) {
  const bad = [];
  if (!manifest.sources?.length) return ["NAMED STOP [MEDIA_SOURCES_EMPTY]: media-manifest.json lists no stock clip yet; pick faceless Pexels or Pixabay clips and list each with url, author, licence and date"];
  for (const s of manifest.sources) if (!s.file || !s.url || !s.author || !s.licence || !s.date || !s.kind || !Number(s.bytes)) bad.push(`source ${s.file ?? "?"} lacks file, url, author, licence, date, kind or bytes`);
  for (const s of manifest.sources) {
    const v = voiceOverPath(s);
    if (v === "") bad.push(`clip ${s.file} has no voiceOver: every demo clip carries a spoken voice`);
    else if (v && !existsSync(v)) bad.push(`clip ${s.file} names voiceOver ${s.voiceOver}, which is not in scripts/demo/assets/voice`);
  }
  if (missing.length) bad.push(`no stock source for kind: ${missing.join(", ")}`);
  const total = assigned.reduce((n, a) => n + Number(a.source.bytes || 0), 0);
  if (total > (manifest.maxBytes ?? 2e9)) bad.push(`the bucket would hold ${(total / 1e9).toFixed(2)} GB, over the ${(manifest.maxBytes / 1e9).toFixed(0)} GB cap`);
  return bad;
}

async function main() {
  const args = process.argv.slice(2);
  const persona = loadPersona();
  const manifest = loadManifest();
  const { media } = demoSql(new Date(), persona);
  const problems = checkPersona(persona, manifest, media);
  const { out, missing } = assignMedia(media, manifest.sources ?? []);
  problems.push(...mediaProblems(manifest, out, missing));
  if (problems.length) {
    process.stderr.write(`demo media: ${problems.join("\n")}\n`);
    process.exit(2);
  }
  const kinds = args.find((a) => a.startsWith("--kinds="))?.slice(8).split(",");
  if (kinds) out.splice(0, out.length, ...out.filter((a) => kinds.includes(a.source.kind)));
  const total = out.reduce((n, a) => n + Number(a.source.bytes), 0);
  if (!args.includes("--upload")) {
    process.stdout.write(`${JSON.stringify({ objects: out.length, bytes: total })}\n`);
    return;
  }
  const studio = await import(pathToFileURL(path.join(ROOT, "scripts", "studio.mjs")).href);
  const entry = studio.loadRegistry(ROOT).studios.find((s) => s.demo === true);
  const why = checkRemoteDemoTarget({ entry, cfg: parseJsonc(studio.demoWranglerText(ROOT) ?? "{}"), accountId: process.env.CLOUDFLARE_ACCOUNT_ID });
  if (why) {
    process.stderr.write(`demo media: refusing the upload: ${why}.\n`);
    process.exit(2);
  }
  const dir = mkdtempSync(path.join(tmpdir(), "demo-media-"));
  const got = new Map();
  for (const a of out) {
    if (!got.has(a.source.file)) {
      const res = await fetch(a.source.url);
      if (!res.ok) throw new Error(`could not fetch ${a.source.file}: ${res.status}`);
      const f = path.join(dir, path.basename(a.source.file));
      writeFileSync(f, Buffer.from(await res.arrayBuffer()));
      if (statSync(f).size > Number(a.source.bytes) * 1.1) throw new Error(`${a.source.file} is bigger than its manifest bytes`);
      const voice = voiceOverPath(a.source);
      if (voice) {
        // The stock footage is silent: lay the spoken reading under it, cut to the clip's length.
        const voiced = f.replace(/\.mp4$/, "-voiced.mp4");
        execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", f, "-stream_loop", "-1", "-i", voice, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "96k", "-shortest", "-movflags", "+faststart", voiced], { stdio: "pipe" });
        got.set(a.source.file, voiced);
      } else got.set(a.source.file, f);
    }
    execFileSync("npx", ["wrangler", "r2", "object", "put", `${R2}/${a.key}`, "--remote", "--file", got.get(a.source.file)], { stdio: "pipe", env: { ...process.env, CI: "1" } });
  }
  process.stdout.write(`${JSON.stringify({ uploaded: out.length })}\n`);
}

if (process.argv[1]?.endsWith("demo/media.mjs")) await main();
