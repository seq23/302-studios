// When GitHub cannot take a video job (dispatch refused or failed, no token, or the run never started), the
// job goes once to the Cloudflare backup cutter (worker/containers/cutBox.ts). Only while the studio's
// registry switch is on (`cutBackup: true` → CUT_BACKUP "containers" and the CUT_BOX binding). GitHub
// stays first, always.
import type { Env } from "../env";
import { signJobMessage } from "../lib/crypto";
import { studioSlug } from "../env";
import { log } from "../lib/log";

/** The job scripts the backup image may run (one per video job type). */
export const BACKUP_SCRIPTS: Record<string, string> = { cut: "jobs/cut.py", longedit: "jobs/longedit.py", fullvideo: "jobs/fullvideo.py" };

/** The run id a job carries while the backup has it (the GitHub runner's id is a number). */
export const BACKUP_RUN_ID = "cf-backup";

export function backupFor(env: Pick<Env, "CUT_BACKUP" | "CUT_BOX">, type: string): boolean {
  return env.CUT_BACKUP === "containers" && !!env.CUT_BOX && type in BACKUP_SCRIPTS;
}

/** Start the backup for one job. True when the container took it; the job row is then 'dispatched' with run id cf-backup. */
export async function startBackup(env: Env, type: string, jobId: string, nonce: string): Promise<boolean> {
  if (!backupFor(env, type)) return false;
  const { timestamp, signature } = await signJobMessage(env.JOB_SHARED_SECRET, JSON.stringify({ job_id: jobId, nonce }));
  try {
    const res = await env.CUT_BOX!.getByName(jobId).fetch("https://cut-box/run", {
      method: "POST",
      body: JSON.stringify({
        type,
        env: { JOB_ID: jobId, JOB_NONCE: nonce, JOB_TS: String(timestamp), JOB_SIG: signature, WORKER_URL: env.PUBLIC_BASE_URL, JOB_STUDIO: studioSlug(env), RUN_ID: BACKUP_RUN_ID, JOB_SHARED_SECRET: env.JOB_SHARED_SECRET },
      }),
    });
    if (!res.ok) {
      log.warn("job.backup.refused", { type, status: res.status });
      return false;
    }
  } catch {
    log.warn("job.backup.failed", { type });
    return false;
  }
  await env.DB.prepare("UPDATE jobs SET status = 'dispatched', safe_error = NULL, run_id = ? WHERE id = ?").bind(`${BACKUP_RUN_ID}:${new Date().toISOString()}`, jobId).run();
  log.info("job.backup.started", { type });
  return true;
}
