// The backup cutter (her ruling 22 Dec 2026: "no we need to keep them on gh and use cf as a back up").
// One Cloudflare container per job, started only when GitHub cannot take a video job (worker/services/cutBackup.ts).
// It runs the same job script the GitHub runner runs (cut.Dockerfile), with the same signed job env, and
// reports back through the same signed routes; when the script ends, the container ends. Nothing here reads
// her content: the job fetches its spec and files from the Worker like on GitHub.
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import { BACKUP_SCRIPTS } from "../services/cutBackup";
/** Longer than the longest GitHub job's timeout (180 minutes), so a quiet job is never stopped for inactivity. */
export const BACKUP_TIMEOUT_MS = 200 * 60_000;
const ENV_KEYS = ["JOB_ID", "JOB_NONCE", "JOB_TS", "JOB_SIG", "WORKER_URL", "JOB_STUDIO", "RUN_ID", "JOB_SHARED_SECRET"] as const;

export class CutBox extends DurableObject<Env> {
  async fetch(req: Request): Promise<Response> {
    const box = this.ctx.container;
    if (!box) return Response.json({ error: "no container" }, { status: 503 });
    if (req.method !== "POST") return Response.json({ error: "Not found." }, { status: 404 });
    const body = (await req.json().catch(() => ({}))) as { type?: string; env?: Record<string, string> };
    const script = BACKUP_SCRIPTS[body.type ?? ""];
    const env: Record<string, string> = { JOB_HEAVY: "1", WHISPER_MODEL: "base", GLOG_minloglevel: "2", HF_HUB_DISABLE_PROGRESS_BARS: "1" };
    for (const k of ENV_KEYS) if (typeof body.env?.[k] === "string") env[k] = body.env[k];
    if (!script || ENV_KEYS.some((k) => !env[k])) return Response.json({ error: "bad job" }, { status: 400 });
    if (box.running) return Response.json({ ok: true, already: true });
    box.start({ entrypoint: ["python3", script], enableInternet: true, env });
    await box.setInactivityTimeout(BACKUP_TIMEOUT_MS);
    return Response.json({ ok: true }, { status: 202 });
  }
}
