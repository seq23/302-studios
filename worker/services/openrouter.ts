// OpenRouter, free models by default (section 1 decision 6). Used by the Worker for
// small, quick calls (pitch drafts, brief edits); the heavy runs happen in jobs/.
import { isModelVerdict } from "@shared/sellLine";
import type { Env } from "../env";
import { fakeServices } from "../env";
import { getConnectionSecret, getOpenRouterFallback } from "../lib/connections";
import { vendorStatusError } from "../lib/vendorStatus";
import { log } from "../lib/log";
import { workerModels } from "../lib/models";
import { isMandatoryReasoning, PAID_PINNED } from "@shared/models";
import { isPlatformKey } from "../lib/hostKeys";
import { getOwnAi, ownComplete, ownKeyFailed, ownKeyWorked, type OwnAi } from "./ownAi";

export const FREE_MODEL = "openrouter/free";

export interface LlmClient {
  /** `accept` says whether an answer is usable; an unusable one is retried (see RealLlm). */
  /** `limit`: why OpenRouter refused (429): its free daily limit, or a busy model (try again soon). */
  complete(input: { system: string; user: string; json?: boolean; maxTokens?: number; accept?: (text: string) => boolean }): Promise<{ ok: boolean; text: string; error: string | null; limit?: "daily" | "busy" }>;
  checkKey(): Promise<{ ok: boolean; error: string | null }>;
}

/**
 * The fake answers like the real one, failure shapes included: a key starting "bad" is refused
 * (the same rule as the Firecrawl and Hunter fakes), so the refused-key card, light and fix
 * guide can be shown and tested without a real OpenRouter account.
 */
export class FakeLlm implements LlmClient {
  constructor(private key: string | null = null) {}
  async complete(input: { system: string; user: string; json?: boolean }) {
    if (input.json) return { ok: true, text: JSON.stringify({ fake: true, echo: input.user.slice(0, 40) }), error: null };
    return { ok: true, text: `(fake model) ${input.user.slice(0, 80)}`, error: null };
  }
  async checkKey() {
    if (this.key?.startsWith("bad")) return { ok: false, error: "OpenRouter says this key is not valid." };
    return { ok: true, error: null };
  }
}

/**
 * "openrouter/free" routes each call to whichever free model is up, and many of them are
 * reasoning models whose thinking counts against max_tokens: with 2,500 tokens one spent all of
 * it thinking and returned a JSON object cut off mid-sentence (Phase 0 live test, 25 Sep 2026:
 * "The AI's draft came back incomplete" on a 2-page brand guide). So a call that stops for
 * length is retried with four times the room, and an answer the caller cannot use (`accept`)
 * is retried once more on whichever model the router picks next. Free models cost nothing.
 */
export const LLM_ATTEMPTS = 3;

/** OpenRouter's 429 for the used-up free daily quota, as opposed to a busy model (jobs/ai.py daily_quota_message). */
export function dailyQuotaMessage(body: string): boolean {
  const b = (body ?? "").toLowerCase();
  return b.includes("per-day") || b.includes("per day") || b.includes("free-models-per-day");
}
export const LLM_MAX_TOKENS_CEILING = 16_000;

/** The largest {...} in a model answer parses as JSON (tolerates a fence or chatter around it). */
export function hasJsonObject(text: string): boolean {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return false;
  try {
    JSON.parse(m[0]);
    return true;
  } catch {
    return false;
  }
}

/** The model for one attempt: the pinned list in turn (first, second, first…), else the free router. Pure. */
export function modelFor(models: readonly string[] | null | undefined, attempt: number): string {
  if (!models || !models.length) return FREE_MODEL;
  return models[attempt % models.length]!;
}

type Completion = { ok: boolean; text: string; error: string | null; limit?: "daily" | "busy" };
type CompleteInput = { system: string; user: string; json?: boolean; maxTokens?: number; accept?: (text: string) => boolean };

class RealLlm implements LlmClient {
  /** `fallback`: a host-first studio's own pasted key, asked when the first key gives no usable answer. */
  /** `models`: pinned models (upgrade pinnedModels), asked in turn, one per attempt; null keeps the free router. */
  /** `paid`: 302's paid picks, asked first only when `key` is 302's platform key; a refusal falls back to `models` (the free chain). */
  /** `own`: the client's own provider key, asked before OpenRouter; its failure is shown on Connect and OpenRouter answers. */
  constructor(private key: string, private referer: string, private fallback: string | null = null, private models: readonly string[] | null = null, private paid: readonly string[] | null = null, private own: { ai: OwnAi; env: Env } | null = null) {}
  /**
   * The first key, then (host-first studios only) the backup key when the first was refused (401/402),
   * hit its daily limit or a busy model (429), or gave no usable answer from any model tried.
   */
  async complete(input: CompleteInput): Promise<Completion> {
    const mine = await this.askOwn(input);
    if (mine) return mine;
    const first = await this.viaOpenRouter(this.key, input);
    if (!this.fallback || (first.ok && first.error === null)) return first;
    log.info("llm.key_fallback", { why: first.limit ?? (first.ok ? "unusable" : "failed") });
    return this.completeWith(this.fallback, input, this.models);
  }
  /** 302's paid model first (platform key only); any failure then asks the free chain, whose answer or error is the one shown. */
  private async viaOpenRouter(key: string, input: CompleteInput): Promise<Completion> {
    if (this.paid?.length) {
      const r = await this.completeWith(key, input, this.paid);
      if (r.ok && r.error === null) return r;
      log.info("llm.paid_fallback", { why: r.limit ?? (r.ok ? "unusable" : "failed") });
    }
    return this.completeWith(key, input, this.models);
  }
  /** The client's own key: a usable answer, or null after showing why it failed (the caller then asks OpenRouter). */
  private async askOwn(input: CompleteInput): Promise<Completion | null> {
    const o = this.own;
    if (!o) return null;
    const accept = input.accept ?? (input.json ? hasJsonObject : (t: string) => t.trim().length > 0 && !isModelVerdict(t));
    let maxTokens = input.maxTokens ?? 1200;
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await ownComplete(o.ai.provider, o.ai.key, { system: input.system, user: input.user, json: input.json, maxTokens });
      if (!r.ok) {
        log.warn("llm.own_key_failed", { provider: o.ai.provider });
        await ownKeyFailed(o.env, o.ai.provider, r.error ?? "The key did not work.", o.ai.key).catch(() => undefined);
        return null;
      }
      if (accept(r.text)) {
        if (o.ai.failed) await ownKeyWorked(o.env, o.ai.provider).catch(() => undefined);
        return { ok: true, text: r.text, error: null };
      }
      if (r.finish === "length") maxTokens = Math.min(LLM_MAX_TOKENS_CEILING, maxTokens * 4);
    }
    return null; // the key works but gave nothing usable twice: OpenRouter answers, no red card
  }
  private async completeWith(key: string, input: CompleteInput, models: readonly string[] | null): Promise<Completion> {
    // A safety model's verdict ("User Safety: safe.", 1 Nov 2026) is no answer: the next model is asked.
    const accept = input.accept ?? (input.json ? hasJsonObject : (t: string) => t.trim().length > 0 && !isModelVerdict(t));
    let maxTokens = input.maxTokens ?? 1200;
    let last: { ok: boolean; text: string; error: string | null; limit?: "daily" | "busy" } = { ok: false, text: "", error: "AI service did not answer." };
    for (let attempt = 0; attempt < LLM_ATTEMPTS; attempt++) {
      const r = await this.once(key, input, maxTokens, modelFor(models, attempt));
      if (!r.ok) return r; // busy, key refused, network: the caller shows the plain sentence
      if (accept(r.text)) return { ok: true, text: r.text, error: null };
      last = { ok: true, text: r.text, error: "The AI's answer came back incomplete." };
      if (r.finish === "length") maxTokens = Math.min(LLM_MAX_TOKENS_CEILING, maxTokens * 4);
    }
    return last;
  }
  private async once(key: string, input: { system: string; user: string; json?: boolean }, maxTokens: number, model: string = FREE_MODEL): Promise<{ ok: boolean; text: string; error: string | null; finish: string | null; limit?: "daily" | "busy" }> {
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "HTTP-Referer": this.referer, "X-Title": "Creator Studios" },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          messages: [
            { role: "system", content: input.system },
            { role: "user", content: input.user },
          ],
          ...(input.json ? { response_format: { type: "json_object" } } : {}),
          // A free reasoning model spends max_tokens on thought and ends with no answer (bench 21 Dec 2026):
          // a named model is told not to think; the free router and the always-thinking ones are left alone.
          ...(model !== FREE_MODEL && !isMandatoryReasoning(model) ? { reasoning: { effort: "none" } } : {}),
        }),
      });
      if (res.status === 429) {
        const body = await res.text().catch(() => "");
        return dailyQuotaMessage(body)
          ? { ok: false, text: "", error: "The free AI's daily limit is reached. It resets at midnight UTC.", finish: null, limit: "daily" }
          : { ok: false, text: "", error: "The free AI model is busy right now. Try again in a minute.", finish: null, limit: "busy" };
      }
      // An outage is said plainly and never dressed as an answer (the caller shows it and the job retries).
      if (res.status >= 500) return { ok: false, text: "", error: "AI is down right now, retrying shortly.", finish: null };
      if (!res.ok) return { ok: false, text: "", error: `AI service answered ${res.status}`, finish: null };
      const data = (await res.json()) as { choices?: { message?: { content?: string | null }; finish_reason?: string | null }[] };
      const c = data.choices?.[0];
      return { ok: true, text: c?.message?.content ?? "", error: null, finish: c?.finish_reason ?? null };
    } catch (e) {
      return { ok: false, text: "", error: e instanceof Error ? e.message : "AI service did not answer.", finish: null };
    }
  }
  async checkKey() {
    const res = await fetch("https://openrouter.ai/api/v1/auth/key", { headers: { Authorization: `Bearer ${this.key}` } });
    if (!res.ok) return { ok: false, error: vendorStatusError("OpenRouter", res.status) };
    return { ok: true, error: null };
  }
}

/** `freeOnly`: nothing that bills anyone (no own paid provider, no platform paid pick); the free chain and the backup key stay. */
export async function getLlm(env: Env, keyOverride?: string, opts: { freeOnly?: boolean } = {}): Promise<LlmClient> {
  const key = keyOverride ?? (await getConnectionSecret(env, "openrouter"));
  if (fakeServices(env) || !key) return new FakeLlm(key);
  // A key passed in (a check of one key) is asked alone; otherwise a host-first studio's own key backs up the host's.
  // A key passed in is a check of that one key: no own provider, no paid model.
  const own = keyOverride || opts.freeOnly ? null : await getOwnAi(env);
  const paid = !keyOverride && !opts.freeOnly && isPlatformKey(env, key) ? PAID_PINNED.words : null;
  return new RealLlm(key, env.PUBLIC_BASE_URL, keyOverride ? null : await getOpenRouterFallback(env), workerModels(env), paid, own ? { ai: own, env } : null);
}
