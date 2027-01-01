/** What a person reads when a job's runner died (worker/crons/reapJobs.ts). A file of its own, so a job can read it without importing the job list. */
export const REAPED_ERROR = "The job computer stopped before it finished (it may not have started). Try again.";
