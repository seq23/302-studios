// The Work view (Creator Studio rebuild, phase 2; per-studio switch "workView", shared/work.ts):
// every recent upload with a meter per stage, and for one upload every clip with its preview, the
// source file and timestamps, what picked the moments, every reason behind its score, and the clips
// that fell under the bar or were turned down, each with its reason. Nothing is hidden.
import { Hono } from "hono";
import type { Env, Vars } from "../env";
import { requireUser } from "../lib/auth";
import { fail, readJson } from "../lib/http";
import { parseJson, recordEvent } from "../lib/db";
import { log } from "../lib/log";
import { newId, nowIso } from "../lib/ids";
import { cleanReason, cleanThumb } from "@shared/feedback";
import { upgradesFor } from "../lib/upgrades";
import { workFraction, workStages, type WorkHold, type WorkInput, type WorkStage } from "@shared/work";
import { briefState, type BriefState } from "../lib/nicheBrief";
import { WAITING_LINE } from "./dumps";
import { clipCode } from "@shared/clipNumber";

export const work = new Hono<{ Bindings: Env; Variables: Vars }>();
work.use("*", requireUser);
work.use("*", async (c, next) => {
  if (!upgradesFor(c.env).workView) return fail(c, 404, "This studio does not have the Work view yet.");
  await next();
});

interface DumpWorkDb {
  id: string;
  door: string;
  notes: string;
  status: WorkInput["status"];
  error_summary: string | null;
  clips_made: number;
  created_at: string;
  ready_at: string | null;
  tried: string | null;
  files: number;
  files_uploaded: number;
  progress: string | null;
  words_pending: number;
  under_bar: number;
  held_by_check: number;
  waiting_setup_at: string | null;
}

const DUMP_WORK_SQL = `SELECT d.id, d.door, d.notes, d.status, d.error_summary, d.clips_made, d.created_at, d.ready_at, d.tried, d.waiting_setup_at,
  (SELECT COUNT(*) FROM assets a WHERE a.dump_id = d.id AND a.upload_status != 'aborted') AS files,
  (SELECT COUNT(*) FROM assets a WHERE a.dump_id = d.id AND a.upload_status = 'uploaded') AS files_uploaded,
  (SELECT j.progress FROM jobs j WHERE j.ref_id = d.id AND j.type = 'cut' ORDER BY j.created_at DESC LIMIT 1) AS progress,
  (SELECT COUNT(*) FROM clips c WHERE c.dump_id = d.id AND c.words_pending = 1 AND c.status NOT IN ('deleted', 'rejected')) AS words_pending,
  (SELECT COUNT(*) FROM clips c WHERE c.dump_id = d.id AND c.hidden = 1 AND c.status != 'deleted') AS under_bar,
  (SELECT COUNT(*) FROM posts p JOIN clips c ON c.id = p.clip_id WHERE c.dump_id = d.id AND p.status = 'unscheduled' AND p.error LIKE 'HELD_BY_CHECK%') AS held_by_check
  FROM dumps d`;

export interface WorkDump {
  id: string;
  created_at: string;
  notes: string;
  status: string;
  clips_made: number;
  fraction: number;
  stages: WorkStage[];
  hold: WorkHold | null;
  /** The named stop an upload being made is waiting on, or null. */
  waiting_note: string | null;
}

/** Why a finished upload has not started, in plain words. Null = it is moving, or still uploading. */
function holdFor(r: DumpWorkDb, brief: BriefState): WorkHold | null {
  if (r.status !== "uploading" || !r.files || r.files_uploaded < r.files) return null;
  const later = brief.state === "failed" ? "" : " If you leave it, it starts by itself after about 6 hours.";
  if (!r.waiting_setup_at) return { kind: "unsent", message: `Your upload is saved but has not started. Tap Make my posts.${later}` };
  if (brief.state === "failed") return { kind: "failed", message: "Your video is safe. We could not finish the research your posts need. We will keep trying, or tap Try again." };
  return { kind: "waiting", message: WAITING_LINE };
}

function dumpView(r: DumpWorkDb, brief: BriefState): WorkDump {
  const stages = workStages({ ...r, progress: parseJson(r.progress, null) });
  return { id: r.id, created_at: r.created_at, notes: r.notes, status: r.status, clips_made: r.clips_made, fraction: workFraction(stages), stages, hold: holdFor(r, brief), waiting_note: r.status === "queued" || r.status === "cutting" ? r.error_summary : null };
}

/** The 12 newest uploads that are not archived, each with its stages. */
work.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(`${DUMP_WORK_SQL} WHERE d.archived_at IS NULL
    AND NOT (d.status = 'uploading' AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.dump_id = d.id AND a.upload_status != 'aborted'))
    ORDER BY d.created_at DESC LIMIT 12`).all<DumpWorkDb>();
  const brief = await briefState(c.env);
  return c.json({ dumps: results.map((r) => dumpView(r, brief)) });
});

interface ClipWorkDb {
  id: string;
  number: number | null;
  version: number | null;
  status: string;
  hidden: number;
  hidden_reason: string | null;
  reject_reason: string | null;
  score: number;
  score_reasons: string | null;
  start_s: number;
  end_s: number;
  parts: string | null;
  file_name: string | null;
  hook_text: string;
  caption: string;
  hashtags: string;
  words_pending: number;
  look: string | null;
  music: string | null;
  muted: number;
  media_token: string | null;
  media_version: number;
  cover_r2_key: string | null;
  file_deleted_at: string | null;
  pending_look: string | null;
  pending_trim: string | null;
  rerender_error: string | null;
  full_video: number;
  style_of: string | null;
  voice: number;
  in_buffer: number;
  thumb: number | null;
  thumb_reason: string | null;
}

export interface WorkClip {
  id: string;
  code: string;
  status: string;
  /** Under the review bar: shown here with its reason, never hidden. */
  under_bar: boolean;
  reason: string | null;
  score: number;
  score_reasons: string[];
  file_name: string | null;
  /** Where the clip comes from in its source video, in seconds: one entry per stretch it joins. */
  source: { start_s: number; end_s: number }[];
  seconds: number;
  hook_text: string;
  caption: string;
  hashtags: string;
  words_pending: boolean;
  look: string | null;
  music: string | null;
  sound_on: boolean;
  voice_over: boolean;
  cover_url: string | null;
  video_url: string | null;
  /** A new version (look, trim, recut) is being made. */
  working: boolean;
  problem: string | null;
  full_video: boolean;
  /** Already lined up to go out: change it from the Calendar first. */
  locked: boolean;
  /** Her thumb on it (switch liveFeedback): 1 up, -1 down, null none; and the reason she gave. */
  thumb: 1 | -1 | null;
  thumb_reason: string;
}

function clipView(r: ClipWorkDb): WorkClip {
  const parts = parseJson<[number, number][] | null>(r.parts, null);
  const source = Array.isArray(parts) && parts.length ? parts.map(([s, e]) => ({ start_s: s, end_s: e })) : [{ start_s: r.start_s, end_s: r.end_s }];
  const v = r.media_version ? `?v=${r.media_version}` : "";
  return {
    id: r.id,
    code: clipCode(r.number, r.version ?? 1),
    status: r.status,
    under_bar: !!r.hidden,
    reason: r.hidden ? (r.hidden_reason ?? "Its score is under your bar.") : r.status === "rejected" ? (r.reject_reason ?? "You turned it down.") : null,
    score: r.score,
    score_reasons: parseJson<unknown[]>(r.score_reasons, []).map(String),
    file_name: r.file_name,
    source,
    seconds: Math.round((r.end_s - r.start_s) * 10) / 10,
    hook_text: r.hook_text,
    caption: r.caption,
    hashtags: r.hashtags,
    words_pending: !!r.words_pending,
    look: r.look,
    music: r.music,
    sound_on: !r.muted,
    voice_over: r.voice > 0,
    cover_url: r.cover_r2_key ? `/api/clips/${r.id}/cover` : null,
    video_url: r.media_token && !r.file_deleted_at ? `/media/${r.media_token}${v}` : null,
    working: !!r.pending_look,
    problem: r.rerender_error,
    full_video: !!r.full_video,
    locked: !!r.in_buffer,
    thumb: r.thumb === 1 ? 1 : r.thumb === -1 ? -1 : null,
    thumb_reason: r.thumb_reason ?? "",
  };
}

/** One upload: its stages, what picked the moments, every clip (under the bar included) and the videos it left out. */
work.get("/:id", async (c) => {
  const dump = await c.env.DB.prepare(`${DUMP_WORK_SQL} WHERE d.id = ?`).bind(c.req.param("id")).first<DumpWorkDb>();
  if (!dump) return fail(c, 404, "That upload is gone.");
  const { results } = await c.env.DB.prepare(
    `SELECT c.id, c.number, c.version, c.status, c.hidden, c.hidden_reason, c.reject_reason, c.score, c.score_reasons, c.start_s, c.end_s, c.parts, a.file_name,
       c.hook_text, c.caption, c.hashtags, c.words_pending, c.look, c.music, c.muted, c.media_token, c.media_version, c.cover_r2_key, c.file_deleted_at,
       c.pending_look, c.pending_trim, c.rerender_error, c.full_video, c.style_of,
       (SELECT COUNT(*) FROM narrations n WHERE n.clip_id = c.id AND n.mix_status = 'ready') AS voice,
       EXISTS (SELECT 1 FROM posts p WHERE p.clip_id = c.id AND p.status = 'in_buffer') AS in_buffer,
       f.thumb, f.reason AS thumb_reason
     FROM clips c LEFT JOIN assets a ON a.id = c.asset_id LEFT JOIN clip_feedback f ON f.clip_id = c.id
     WHERE c.dump_id = ? AND c.status != 'deleted' AND c.style_of IS NULL
     ORDER BY c.hidden, c.score DESC, c.number`,
  )
    .bind(dump.id)
    .all<ClipWorkDb>();
  // What decided: the tools the cut reported (jobs/cut.py "engine"), and how many model calls it made.
  const cut = await c.env.DB.prepare("SELECT detail FROM events WHERE kind = 'dump.cut' AND ref_id = ? ORDER BY created_at DESC LIMIT 1").bind(dump.id).first<{ detail: string }>();
  const detail = parseJson<{ engine?: Record<string, unknown>; calls?: Record<string, unknown> }>(cut?.detail ?? null, {});
  const engine = Object.fromEntries(Object.entries(detail.engine ?? {}).filter(([, v]) => typeof v === "string" && v).map(([k, v]) => [k, String(v).slice(0, 80)]));
  const calls = Object.fromEntries(Object.entries(detail.calls ?? {}).filter(([, v]) => typeof v === "number").map(([k, v]) => [k, v as number]));
  const clips = results.map(clipView);
  return c.json({
    dump: dumpView(dump, await briefState(c.env)),
    decided_by: { engine, calls },
    clips: clips.filter((x) => !x.under_bar && x.status !== "rejected"),
    passed_over: clips.filter((x) => x.under_bar || x.status === "rejected"),
    left_out: dump.tried ?? "",
    feedback_on: upgradesFor(c.env).liveFeedback,
  });
});

/**
 * Feedback while creating (switch liveFeedback): a thumbs up or down on one clip of this upload,
 * with a reason. The clips of this upload still waiting for words follow it on the next words pass
 * (it starts now), and later cuts read it (lib/steering.ts). thumb 0 takes her thumb back.
 */
work.post("/:id/feedback", async (c) => {
  if (!upgradesFor(c.env).liveFeedback) return fail(c, 404, "Feedback while clips are made is not on for this studio yet.", "review-and-approve-clips");
  const dumpId = c.req.param("id");
  const body = await readJson<{ clip_id?: unknown; thumb?: unknown; reason?: unknown }>(c);
  const clip = await c.env.DB.prepare("SELECT id FROM clips WHERE id = ? AND dump_id = ? AND status != 'deleted'").bind(String(body?.clip_id ?? ""), dumpId).first<{ id: string }>();
  if (!clip) return fail(c, 404, "That clip is gone. Refresh the page.", "review-and-approve-clips");
  const reason = cleanReason(body?.reason);
  if (body?.thumb === 0) {
    await c.env.DB.prepare("DELETE FROM clip_feedback WHERE clip_id = ?").bind(clip.id).run();
    return c.json({ ok: true, thumb: null, waiting: 0 });
  }
  const thumb = cleanThumb(body?.thumb);
  if (!thumb) return fail(c, 400, "Pick thumbs up or thumbs down.", "review-and-approve-clips");
  await c.env.DB.prepare(
    "INSERT INTO clip_feedback (id, clip_id, dump_id, thumb, reason, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (clip_id) DO UPDATE SET thumb = excluded.thumb, reason = excluded.reason, created_at = excluded.created_at",
  )
    .bind(newId("cfb"), clip.id, dumpId, thumb, reason, nowIso())
    .run();
  await recordEvent(c.env.DB, "clip.feedback", clip.id, { thumb, words: reason ? reason.split(" ").length : 0 }, c.get("user").email);
  const waiting = (await c.env.DB.prepare("SELECT COUNT(*) AS n FROM clips WHERE dump_id = ? AND words_pending = 1 AND status IN ('draft', 'approved')").bind(dumpId).first<{ n: number }>())?.n ?? 0;
  log.info("work.feedback", { thumb, waiting });
  return c.json({ ok: true, thumb, waiting });
});
