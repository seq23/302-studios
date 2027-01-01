// A flyer is a picture with words of its own: its call to action is the one written on it, so the
// studio adds none (the engine's twin: jobs/cut.py is_flyer over jobs/see.py has_words).
import { parseJson } from "./db";

/** Only a model's plain "no" on every shot says a picture has no words; anything else is unsure. Pure. */
export function saidNoWords(shotSheet: string | null | undefined): boolean {
  const shots = parseJson<{ shots?: { words?: unknown }[] } | null>(shotSheet ?? null, null)?.shots;
  return Array.isArray(shots) && shots.length > 0 && shots.every((s) => s?.words === false);
}

/** Whether any upload this clip is made from is a flyer. */
export async function isFlyerClip(db: D1Database, clip: { asset_id: string; files_used?: string | null; part_assets?: string | null }): Promise<boolean> {
  const used = parseJson<unknown>(clip.files_used ?? null, null) ?? parseJson<unknown>(clip.part_assets ?? null, null);
  const ids = new Set([clip.asset_id, ...(Array.isArray(used) ? used.map(String) : [])]);
  for (const id of ids) {
    const a = await db.prepare("SELECT mime_type, shot_sheet FROM assets WHERE id = ?").bind(id).first<{ mime_type: string; shot_sheet: string | null }>();
    if (a?.mime_type.startsWith("image/") && !saidNoWords(a.shot_sheet)) return true;
  }
  return false;
}
