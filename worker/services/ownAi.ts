// A client's own AI account: an Anthropic, OpenAI or Google Gemini API key pasted on Connect (owner's word
// 22 Dec 2026: "clients can sign in with their own claude or openai or gemini if they want"). Their
// AI jobs ask that provider first, on its cheapest capable model (shared/models.json `own`), and when the
// key fails (wrong, out of credit, refused) 302's OpenRouter answers instead and the Connect card shows why.
// Endpoints, headers and model ids were read from each provider's current docs on 22 Dec 2026 (see the
// `_why` in shared/models.json). The key is only ever sent to its own provider, never logged, never put in an
// error sentence, never returned to the browser.
import type { Env } from "../env";
import { demoMode } from "../lib/demo";
import { getConnectionSecret, markConnection, type Service } from "../lib/connections";
import { parseJson } from "../lib/db";
import { OWN_AI, OWN_PROVIDERS, type OwnProvider } from "@shared/models";
import { fakeServices } from "../env";
import { vendorStatusError, type KeyCheck } from "./keychecks";

export const PROVIDER_NAME: Record<OwnProvider, string> = { anthropic: "Claude (Anthropic)", openai: "OpenAI", gemini: "Google Gemini" };

/** The text with every secret in it blanked: the exact keys given, and anything shaped like a vendor key. Pure. */
export function redact(text: string, ...keys: (string | null | undefined)[]): string {
  let out = String(text ?? "");
  for (const k of keys) if (k && k.length >= 6) out = out.split(k).join("[key]");
  return out.replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,})/g, "[key]");
}

/** The provider's own reason from an error body (its `error.message`), short and key-free; "" when it gave none. */
function providerReason(body: string, key: string): string {
  const j = parseJson<{ error?: { message?: unknown } | string; message?: unknown }>(body, {});
  const raw = typeof j.error === "string" ? j.error : typeof j.error?.message === "string" ? j.error.message : typeof j.message === "string" ? j.message : "";
  return redact(raw, key).replace(/\s+/g, " ").trim().slice(0, 160);
}

/** The sentence for a refused call: who said what, never the key. */
export function ownFailure(provider: OwnProvider, status: number, body: string, key: string): string {
  const who = PROVIDER_NAME[provider];
  const why = providerReason(body, key);
  const lead = status === 401 || status === 403 ? `${who} refused your API key.` : status === 402 || status === 429 ? `${who} says your account is out of credit or over its limit.` : status >= 500 ? `${who} did not answer (${status}).` : `${who} did not accept the request (${status}).`;
  return `${lead}${why ? ` It said: "${why}".` : ""}`;
}

type Msg = { system: string; user: string; json?: boolean; maxTokens?: number };
export type OwnResult = { ok: boolean; text: string; error: string | null; finish: string | null };

const headersFor = (provider: OwnProvider, key: string): Record<string, string> =>
  provider === "anthropic" ? { "x-api-key": key, "anthropic-version": OWN_AI.anthropic.version ?? "", "content-type": "application/json" } : { Authorization: `Bearer ${key}`, "content-type": "application/json" };

/** The request body for the provider's cheapest model. No response_format is sent (see models.json `own._why`). Pure. */
export function ownBody(provider: OwnProvider, input: Msg): Record<string, unknown> {
  const model = OWN_AI[provider].model;
  const system = input.json ? `${input.system}\n\nReply with only one JSON object, nothing before or after it.` : input.system;
  const max = input.maxTokens ?? 1200;
  if (provider === "anthropic") return { model, max_tokens: max, system, messages: [{ role: "user", content: input.user }] };
  const messages = [{ role: "system", content: system }, { role: "user", content: input.user }];
  if (provider === "openai") return { model, max_completion_tokens: max, reasoning_effort: "none", messages };
  return { model, max_tokens: max, messages };
}

/** One answer from the client's own provider. Never throws; the error text never holds the key. */
export async function ownComplete(provider: OwnProvider, key: string, input: Msg): Promise<OwnResult> {
  try {
    const res = await fetch(OWN_AI[provider].url, { method: "POST", headers: headersFor(provider, key), body: JSON.stringify(ownBody(provider, input)) });
    if (!res.ok) return { ok: false, text: "", error: ownFailure(provider, res.status, await res.text().catch(() => ""), key), finish: null };
    const data = (await res.json()) as { content?: { type?: string; text?: string }[]; stop_reason?: string; choices?: { message?: { content?: string | null }; finish_reason?: string | null }[] };
    if (provider === "anthropic") return { ok: true, text: (data.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join(""), error: null, finish: data.stop_reason === "max_tokens" ? "length" : (data.stop_reason ?? null) };
    const c = data.choices?.[0];
    return { ok: true, text: c?.message?.content ?? "", error: null, finish: c?.finish_reason ?? null };
  } catch (e) {
    return { ok: false, text: "", error: `${PROVIDER_NAME[provider]} did not answer: ${redact(e instanceof Error ? e.message : "no answer", key).slice(0, 120)}`, finish: null };
  }
}

/** Connect's "Check key": a free read of the account's model list. A refused key is said so, never stored. */
export function checkOwnKey(provider: OwnProvider) {
  return async (env: Env, key: string): Promise<KeyCheck> => {
    if (fakeServices(env)) return key.startsWith("bad") ? { ok: false, error: `${PROVIDER_NAME[provider]} says this key is not valid.`, meta: {} } : { ok: true, error: null, meta: { model: OWN_AI[provider].model } };
    try {
      const res = await fetch(OWN_AI[provider].check, { headers: provider === "gemini" ? { "x-goog-api-key": key } : headersFor(provider, key) });
      if (!res.ok) return { ok: false, error: vendorStatusError(PROVIDER_NAME[provider], res.status), meta: {} };
      return { ok: true, error: null, meta: { model: OWN_AI[provider].model } };
    } catch {
      return { ok: false, error: `${PROVIDER_NAME[provider]} did not answer. Try again in a minute.`, meta: {} };
    }
  };
}

export type OwnAi = { provider: OwnProvider; key: string; failed: boolean };

/**
 * The client's own AI key, or null. Never on the demo (it keeps no connections and uses free models only),
 * never on a host-accounts studio's behalf beyond what that studio's owner pasted herself. The first of
 * anthropic, openai, gemini (shared/models.json order) that has a stored key wins.
 */
export async function getOwnAi(env: Env): Promise<OwnAi | null> {
  if (demoMode(env)) return null;
  for (const provider of OWN_PROVIDERS) {
    const key = await getConnectionSecret(env, provider as Service);
    if (!key) continue;
    const row = await env.DB.prepare("SELECT status FROM connections WHERE service = ?").bind(provider).first<{ status: string }>();
    return { provider, key, failed: row?.status === "error" };
  }
  return null;
}

/** Show the failure on the studio screen (Connect card turns red with this sentence); the key stays so the next job tries it again. */
export async function ownKeyFailed(env: Env, provider: OwnProvider, message: string, key?: string | null): Promise<void> {
  const text = `${redact(message, key).slice(0, 300)} 302's AI is answering instead.`;
  await markConnection(env, provider as Service, "error", text);
}

/** The key worked again: clear the red card. */
export async function ownKeyWorked(env: Env, provider: OwnProvider): Promise<void> {
  await markConnection(env, provider as Service, "ok", null);
}
