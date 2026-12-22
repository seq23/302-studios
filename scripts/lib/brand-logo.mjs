// Copy the logo handed over at my302studio.com/team/new into the client's own studio, so it shows in the studio's
// header and on its sign-in (panel Decision 5). The logo lives in the team D1; it is read back through the signed
// registry route, put into the studio's own R2 at brand/logo/handover, and studio_rules.logo_r2_key is pointed at it
// ONLY when that is still empty: a logo the client has since chosen in Settings is never overwritten, and a second
// provision never replaces it. Nothing here throws and nothing fails the studio: a failed copy is logged (never the
// name or the picture) and the studio keeps its name mark.
import { signedCall } from "./private-registry.mjs";

export const LOGO_KEY = "brand/logo/handover";
const MAX_BYTES = 2 * 1024 * 1024;

const eq = (b, sig, at = 0) => sig.every((x, i) => b[at + i] === x);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
/** The type the bytes say, or null: png, jpeg, webp, or an svg (text opening with <svg). Mirrors worker/lib/brandLogo.ts. */
export function sniffImageType(b) {
  if (!b || !b.length) return null;
  if (eq(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (eq(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (eq(b, ascii("RIFF")) && eq(b, ascii("WEBP"), 8)) return "image/webp";
  const text = new TextDecoder("utf-8").decode(b.subarray(0, 2048)).replace(/^\uFEFF/, "");
  return /^\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text) ? "image/svg+xml" : null;
}

/** What studio_rules.logo_r2_key is now, from a `d1 execute --json` answer: its key, "" (none, or no rules saved yet) or undefined (could not tell). */
export function currentLogoKey(out) {
  const text = String(out ?? "");
  const m = /"k"\s*:\s*(null|"([^"]*)")/.exec(text);
  if (m) return m[2] ?? "";
  // A studio that has saved no rules yet answers with an empty result list: that is "none", not "could not tell".
  return /"results"\s*:\s*\[\s*\]/.test(text) ? "" : undefined;
}

export const READ_SQL = "SELECT json_extract(value, '$.logo_r2_key') AS k FROM settings WHERE key = 'studio_rules'";
// A studio with no rules saved yet gets a row; one with rules keeps all of them and only an empty logo is filled. LOGO_KEY is a constant.
export const WRITE_SQL =
  `INSERT OR IGNORE INTO settings (key, value) VALUES ('studio_rules', '{"logo_r2_key":"${LOGO_KEY}"}'); ` +
  `UPDATE settings SET value = json_set(value, '$.logo_r2_key', '${LOGO_KEY}'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE key = 'studio_rules' AND COALESCE(json_extract(value, '$.logo_r2_key'), '') = ''`;

/**
 * Returns {copied, why}. `put(key, bytes, type)` and `sql(query)` are the studio's own R2 and D1 (injected: the real
 * ones call wrangler; tests pass fakes). `sql` returns the command's output text and throws when the command failed.
 */
export async function copyBrandLogo(slug, { key, fetcher = fetch, put, sql, say = console.log }) {
  const skip = (why) => {
    say(`${slug}: logo not copied (${why}); the studio shows its name`);
    return { copied: false, why };
  };
  try {
    const r = await signedCall({ key, method: "GET", pathname: `/api/team/registry/${slug}/logo`, fetcher });
    if (r.status === 404) return { copied: false, why: "no_logo" };
    if (!r.ok) return skip(`site answered ${r.status}`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (bytes.length > MAX_BYTES) return skip("too big");
    const type = sniffImageType(bytes);
    if (!type) return skip("not a picture");
    const now = currentLogoKey(await sql(READ_SQL));
    if (now === undefined) return skip("could not read the studio's rules");
    if (now !== "") return { copied: false, why: "already_set" };
    await put(LOGO_KEY, bytes, type);
    await sql(WRITE_SQL);
    say(`${slug}: logo copied`);
    return { copied: true, why: null };
  } catch (e) {
    return skip(String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 80));
  }
}
