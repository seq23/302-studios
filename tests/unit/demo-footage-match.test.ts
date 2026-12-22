// The sample studio's posts must show ONE thing: a post's title, caption, hashtags and thumbnail (and its
// video, and the voice-over mix) all come from the same footage subject. Found 22 Dec 2026: a "sheet pan
// dinner" title on a coffee picture, and "The five-minute morning coffee I make on repeat" tagged
// #weeknightdinner. This runs the REAL demo seed into a real schema and checks every row it wrote.
import { describe, expect, it } from "vitest";
import { sqliteD1 } from "./helpers/sqlite-d1";
// @ts-expect-error plain .mjs, no types
import { demoSql, loadManifest, loadPersona } from "../../scripts/demo/reset.mjs";
// @ts-expect-error plain .mjs, no types
import { assignMedia } from "../../scripts/demo/media.mjs";

type Subject = { hashtags: string; cta: string; tags: string[] };
type Persona = { topics: { t: string; subject: string }[]; subjects: Record<string, Subject> };
type Media = { key: string; kind: string; subject?: string; slot?: number };
type Source = { file: string; kind: string; subject?: string };
type Row = Record<string, string | number | null>;

const NOW = new Date("2026-12-21T15:00:00Z");

/** Every way a seeded row's words and pictures disagree about what it is. Pure over the seed's own output. */
function drift(persona: Persona, sources: Source[]): string[] {
  const { sql, media } = demoSql(NOW, persona) as { sql: string; media: Media[] };
  const db = sqliteD1();
  db.raw.exec(sql);
  const bad: string[] = [];
  const subjectOfKey = new Map<string, string | undefined>(media.map((m) => [m.key, m.subject]));
  const subjectByTags = (tags: string | null) => Object.keys(persona.subjects).find((s) => persona.subjects[s].hashtags === tags);
  const topicsOf = (subject: string) => persona.topics.filter((t) => t.subject === subject).map((t) => t.t.toLowerCase());
  const mentions = (text: string) => persona.topics.filter((t) => text.toLowerCase().includes(t.t.toLowerCase()));

  const clips = db.raw.prepare("SELECT * FROM clips WHERE id LIKE 'yr\\_%' ESCAPE '\\'").all() as Row[];
  let checked = 0;
  for (const c of clips) {
    const id = String(c.id);
    const subject = subjectByTags(String(c.hashtags));
    if (!subject) {
      bad.push(`${id}: hashtags "${c.hashtags}" belong to no subject`);
      continue;
    }
    checked++;
    // The title and the caption name a topic of this subject, and no topic of another.
    for (const field of ["hook_text", "caption"] as const) {
      const text = String(c[field]);
      const named = mentions(text);
      if (!named.length) bad.push(`${id}: ${field} "${text}" names no ${subject} topic`);
      for (const n of named) if (n.subject !== subject) bad.push(`${id}: ${field} "${text}" is about ${n.subject} but the hashtags are ${subject}`);
    }
    if (c.full_video !== 1 && !String(c.caption).endsWith(persona.subjects[subject].cta)) bad.push(`${id}: caption does not end with the ${subject} call to action`);
    // Every file this row points at shows the same subject.
    for (const col of ["r2_key", "cover_r2_key"] as const) {
      const key = c[col] as string | null;
      if (key && subjectOfKey.has(key) && subjectOfKey.get(key) !== subject) bad.push(`${id}: ${col} shows ${subjectOfKey.get(key)}, the text is ${subject}`);
      if (key && c.status !== "deleted" && c.file_deleted_at == null && !subjectOfKey.has(key)) bad.push(`${id}: ${col} ${key} has no footage subject`);
    }
    if (c.full_video === 1) {
      const yt = JSON.parse(String(c.youtube)) as { title: string; tags: string[]; thumbnails: { key: string }[] };
      if (!topicsOf(subject).some((t) => yt.title.toLowerCase().startsWith(t))) bad.push(`${id}: full video title "${yt.title}" is not a ${subject} topic`);
      if (yt.tags.join() !== persona.subjects[subject].tags.join()) bad.push(`${id}: full video tags ${yt.tags} are not the ${subject} tags`);
      for (const t of yt.thumbnails) if (subjectOfKey.get(t.key) !== subject) bad.push(`${id}: thumbnail ${t.key} shows ${subjectOfKey.get(t.key)}, the title is ${subject}`);
    }
  }
  if (checked < 100) bad.push(`only ${checked} clips were checked: the seed wrote almost nothing`);

  // A post is its clip: the same clip row, so its title and picture are the clip's. Posts the visitor sees are the posts of clips checked above.
  const posts = db.raw.prepare("SELECT p.id, p.clip_id, c.hook_text, c.hashtags FROM posts p JOIN clips c ON c.id = p.clip_id").all() as Row[];
  if (posts.length < 50) bad.push(`only ${posts.length} posts joined to a clip`);
  const views = db.raw.prepare("SELECT v.title, c.hook_text FROM platform_videos v JOIN posts p ON p.id = v.post_id JOIN clips c ON c.id = p.clip_id").all() as Row[];
  for (const v of views) if (v.title !== v.hook_text) bad.push(`a posted video is titled "${v.title}" but its clip is "${v.hook_text}"`);

  // A voice-over mix is cut from its clip's footage, and its script is about the clip's topic.
  const narr = db.raw.prepare("SELECT n.id, n.script, n.mixed_r2_key, c.hashtags FROM narrations n JOIN clips c ON c.id = n.clip_id WHERE n.clip_id IS NOT NULL").all() as Row[];
  for (const n of narr) {
    const subject = subjectByTags(String(n.hashtags))!;
    if (n.mixed_r2_key && subjectOfKey.get(String(n.mixed_r2_key)) !== subject) bad.push(`${n.id}: mix shows ${subjectOfKey.get(String(n.mixed_r2_key))}, its clip is ${subject}`);
    const named = mentions(String(n.script));
    if (!named.length || named.some((t) => t.subject !== subject)) bad.push(`${n.id}: script "${n.script}" is not about its clip's ${subject}`);
  }

  // The stock file each key gets is footage of that subject (the upload is what puts pixels in R2).
  const { out, missing } = assignMedia(media, sources) as { out: { key: string; subject?: string; source: Source }[]; missing: string[] };
  if (missing.length) bad.push(`no stock footage for: ${missing.join(", ")}`);
  for (const a of out) if (a.subject && a.source.subject !== a.subject) bad.push(`${a.key} should show ${a.subject} but gets ${a.source.file} (${a.source.subject})`);
  return bad;
}

describe("the sample studio's posts show one thing", () => {
  const persona = loadPersona() as Persona;
  const sources = (loadManifest() as { sources: Source[] }).sources;

  it("every seeded clip, post, full video and voice-over mix has title, caption, hashtags and footage of one subject", () => {
    expect(drift(persona, sources)).toEqual([]);
  });

  it("the two things she found are gone: a coffee title never carries dinner hashtags, a dinner title never a coffee picture", () => {
    const { sql } = demoSql(NOW, persona) as { sql: string };
    const db = sqliteD1();
    db.raw.exec(sql);
    const coffee = db.raw.prepare("SELECT hook_text, hashtags FROM clips WHERE hook_text LIKE '%coffee%' AND id LIKE 'yr\\_%' ESCAPE '\\'").all() as Row[];
    expect(coffee.length).toBeGreaterThan(20);
    for (const c of coffee) expect(c.hashtags).not.toMatch(/dinner|mealprep/);
    const dinner = db.raw.prepare("SELECT hook_text, hashtags FROM clips WHERE hook_text LIKE '%sheet pan dinner%' AND id LIKE 'yr\\_%' ESCAPE '\\'").all() as Row[];
    expect(dinner.length).toBeGreaterThan(5);
    for (const c of dinner) expect(c.hashtags).not.toMatch(/coffee/);
  });

  it("the coming calendar shows every subject in turn: no two neighbours share one, and all five are in the next ten", () => {
    const { sql } = demoSql(NOW, persona) as { sql: string };
    const db = sqliteD1();
    db.raw.exec(sql);
    const subjectByTags = (tags: string | null) => Object.keys(persona.subjects).find((s) => persona.subjects[s].hashtags === tags);
    const upcoming = db.raw
      .prepare("SELECT p.id, p.scheduled_at, c.hashtags FROM posts p JOIN clips c ON c.id = p.clip_id WHERE p.status IN ('planned','in_buffer') AND p.scheduled_at > ? ORDER BY p.scheduled_at, p.id")
      .all(NOW.toISOString()) as Row[];
    const subjects = upcoming.map((u) => subjectByTags(String(u.hashtags)));
    expect(upcoming.length).toBeGreaterThanOrEqual(10);
    expect(new Set(upcoming.map((u) => u.scheduled_at)).size).toBe(upcoming.length); // distinct times, so the order is not a tie
    for (const u of upcoming) { const h = (new Date(String(u.scheduled_at)).getUTCHours() + 18) % 24; expect(`${u.id} ${h}`).toMatch(/ (8|9|1\d|20)$/); } // 8 AM to 9 PM Central, never 3 AM
    for (let i = 1; i < subjects.length; i++) expect(`${upcoming[i].id} ${subjects[i]}`).not.toMatch(new RegExp(` ${subjects[i - 1]}$`));
    expect([...new Set(subjects.slice(0, 10))].sort()).toEqual(Object.keys(persona.subjects).sort());
  });

  it("goes red when a subject's hashtags are swapped (the review clip case)", () => {
    const swapped = { ...persona, subjects: { ...persona.subjects, coffee: { ...persona.subjects.coffee, hashtags: persona.subjects.dinner.hashtags } } };
    expect(drift(swapped, sources).join("\n")).toMatch(/is about coffee but the hashtags are dinner|belong to no subject/);
  });

  it("a cover is a still of the very clip it belongs to, and a mix is that clip with a voice", () => {
    const { media } = demoSql(NOW, persona) as { media: Media[] };
    const { out } = assignMedia(media, sources) as { out: { key: string; as: string; source: Source }[] };
    const by = new Map(out.map((a) => [a.key, a]));
    const clips = media.filter((m) => m.kind === "clip" && m.subject);
    expect(clips.length).toBeGreaterThan(300);
    for (const m of clips) {
      const cover = by.get(m.key.replace(/\.mp4$/, ".jpg"))!;
      expect(cover.as).toBe("frame");
      expect(cover.source.file).toBe(by.get(m.key)!.source.file);
    }
    // two clips of one subject at different slots are different footage, so a subject is not one repeated picture
    const coffee = [0, 1].map((slot) => assignMedia([{ key: `c${slot}`, kind: "clip", subject: "coffee", slot }], sources).out[0].source.file);
    expect(new Set(coffee).size).toBe(2);
  });

  it("a key that names a subject is never given another subject's footage", () => {
    for (const subject of Object.keys(persona.subjects)) {
      const entries = [0, 1, 2, 3, 4, 5, 6].flatMap((slot) => ["clip", "cover", "thumb", "mix"].map((kind) => ({ key: `${kind}${slot}`, kind, subject, slot })));
      const { out, missing } = assignMedia(entries, sources) as { out: { source: Source }[]; missing: string[] };
      expect(missing).toEqual([]);
      for (const a of out) expect(a.source.subject).toBe(subject);
    }
  });

  it("goes red when a subject has no footage at all", () => {
    expect(drift(persona, sources.filter((s) => s.subject !== "coffee")).join("\n")).toMatch(/no stock footage for: .*coffee/);
  });

  it("each dump's clips show different footage and carry different titles, and the first ten coming posts repeat neither", () => {
    const { sql, media } = demoSql(NOW, persona) as { sql: string; media: Media[] };
    const { out } = assignMedia(media, sources) as { out: { key: string; source: Source }[] };
    const fileOf = new Map(out.map((o) => [o.key, o.source.file]));
    const db = sqliteD1();
    db.raw.exec(sql);
    const clips = db.raw.prepare("SELECT id, dump_id, hook_text, r2_key FROM clips WHERE id LIKE 'yr\\_%' ESCAPE '\\' AND full_video = 0 AND status != 'deleted'").all() as Row[];
    const byDump = new Map<string, Row[]>();
    for (const c of clips) byDump.set(String(c.dump_id), [...(byDump.get(String(c.dump_id)) ?? []), c]);
    const bad: string[] = [];
    for (const [d, rows] of byDump) {
      if (new Set(rows.map((r) => fileOf.get(String(r.r2_key)))).size !== rows.length) bad.push(`${d}: two clips use the same footage file`);
      if (new Set(rows.map((r) => r.hook_text)).size !== rows.length) bad.push(`${d}: two clips share a title`);
    }
    expect(bad).toEqual([]);
    expect([...byDump.values()].filter((r) => r.length >= 9).length).toBeGreaterThan(10); // the nine-clip case is real, not a dump of three
    const first = db.raw
      .prepare("SELECT c.hook_text, c.r2_key FROM posts p JOIN clips c ON c.id = p.clip_id WHERE p.status IN ('planned','in_buffer') AND p.scheduled_at > ? ORDER BY p.scheduled_at, p.id LIMIT 10")
      .all(NOW.toISOString()) as Row[];
    expect(first.length).toBe(10);
    expect(new Set(first.map((f) => f.hook_text)).size).toBe(10);
    expect(new Set(first.map((f) => fileOf.get(String(f.r2_key)))).size).toBe(10);
  });

  it("the persona's footage counts are the manifest's (the dump ring cannot outrun the files)", () => {
    for (const [name, x] of Object.entries(persona.subjects) as [string, { files?: number }][]) {
      expect(sources.filter((s) => s.kind === "clip" && s.subject === name).length).toBe(x.files);
    }
  });
});
