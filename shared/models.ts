// Pinned $0 models per job (upgrade pinnedModels). The table lives in shared/models.json so the
// Worker and the jobs (jobs/ai.py) read the same names. Pure.
import table from "./models.json";

export type ModelJob = "words" | "frames";
export const MODEL_JOBS: readonly ModelJob[] = ["words", "frames"];

export const GEMINI_MODEL: string = table.gemini.model;
export const GEMINI_JOBS: readonly string[] = table.gemini.jobs;
export const OPENROUTER_PINNED: Record<ModelJob, readonly string[]> = table.openrouter;
/** 302's own paid OpenRouter picks, asked first ONLY when 302's platform key runs the call (never a client's pasted key, never the demo). */
export const PAID_PINNED: Record<ModelJob, readonly string[]> = table.paid;
export type OwnProvider = "anthropic" | "openai" | "gemini";
export const OWN_PROVIDERS: readonly OwnProvider[] = table.own.order as OwnProvider[];
export const OWN_AI: Record<OwnProvider, { model: string; url: string; check: string; version?: string }> = { anthropic: table.own.anthropic, openai: table.own.openai, gemini: table.own.gemini };
export const isOwnProvider = (s: unknown): s is OwnProvider => typeof s === "string" && (OWN_PROVIDERS as readonly string[]).includes(s);
export const CLOUDFLARE_PINNED: Record<ModelJob, string> = table.cloudflare;
/** Workers AI models a job may ask for, with neurons per [input, output] token. */
export const NEURON_RATES: Record<string, readonly [number, number]> = Object.fromEntries(Object.entries(table.neurons as Record<string, number[]>).map(([m, r]) => [m, [Number(r[0]), Number(r[1])] as const]));
/** The job a call's kind belongs to; an unknown kind is a words call. */
export const jobOfKind = (kind: string): ModelJob => ((table.kinds as Record<string, string>)[kind] === "frames" ? "frames" : "words");

/** A Workers AI model from the allowlist, or null (the caller keeps its default). */
export const allowedCloudflareModel = (model: unknown): string | null => (typeof model === "string" && Object.hasOwn(NEURON_RATES, model) ? model : null);

/** Models that think whether asked or not (they refuse "effort none"); every other model is told not to think, so max_tokens is spent on the answer. */
export const REASONING_MANDATORY: readonly string[] = table.reasoning.mandatory;
export const isMandatoryReasoning = (model: string): boolean => REASONING_MANDATORY.includes(model);
