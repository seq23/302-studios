// The studio's own logo, shown in its header and on its sign-in (studio_rules.logo_r2_key, one picture shared with
// the clip end card). The type is read from the picture's first bytes, never from R2's metadata or a file name:
// a logo whose bytes are not a picture is "no logo", never served.
import type { Env } from "../env";
import { readStudioRules } from "./studioRules";

export type LogoType = "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";

const eq = (b: Uint8Array, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** What the first bytes say the picture is, or null. An SVG is text that opens with <svg (after an optional xml line and comments). */
export function sniffImage(head: Uint8Array): LogoType | null {
  if (eq(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (eq(head, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (eq(head, ascii("RIFF")) && eq(head, ascii("WEBP"), 8)) return "image/webp";
  const text = new TextDecoder("utf-8").decode(head).replace(/^\uFEFF/, "");
  return /^\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text) ? "image/svg+xml" : null;
}

/** The logo's key when the studio has one whose object is really there and is a picture; otherwise null (the name mark shows). */
export async function logoObject(env: Pick<Env, "DB" | "FILES" | "STUDIO_RULES">): Promise<{ key: string; type: LogoType } | null> {
  try {
    const key = (await readStudioRules(env)).logo_r2_key;
    if (!key) return null;
    const part = await env.FILES.get(key, { range: { offset: 0, length: 2048 } });
    if (!part) return null;
    const type = sniffImage(new Uint8Array(await part.arrayBuffer()));
    return type ? { key, type } : null;
  } catch {
    // Storage or the database unsure: no logo for now (the studio still opens with its name), never an error page.
    return null;
  }
}
