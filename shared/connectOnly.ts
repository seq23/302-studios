// A 302 client connects only Buffer and their channels (plan gap, 21 Dec 2026: "a client connects only Buffer
// and their channels"), plus, by choice, their own Claude, OpenAI or Gemini key (her words 22 Dec 2026: "clients
// can sign in with their own claude or openai or gemini if they want"). Everything else a studio runs on is
// 302's: AI writing (302's key), the job runner, email. One list, read by the Worker (Setup and Connect
// routes refuse anything else) and the app (Connect draws only these).
export const CLIENT_CONNECTS: ReadonlySet<string> = new Set(["buffer", "youtube", "anthropic", "openai", "gemini"]);

/** True for a 302 client studio (the sample studio included, so buyers see what a client sees). */
export const connectsOnly = (env: { STUDIO_KIND?: string }): boolean => env.STUDIO_KIND === "client";

/** May this studio's owner connect this service? */
export const mayConnect = (env: { STUDIO_KIND?: string }, service: string): boolean => !connectsOnly(env) || CLIENT_CONNECTS.has(service);
