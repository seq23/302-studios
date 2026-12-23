-- A setup that stops shows its cause on /team/studios, not only in the Actions log (#45 follow-up).
-- stop_cause: the failed step's last error line, as the public Actions log already prints it (200 characters at most).
-- stop_run_url: the Actions run that stopped. Both are set by a failed report and cleared by the next one. Additive only.
ALTER TABLE team_handovers ADD COLUMN stop_cause TEXT;
ALTER TABLE team_handovers ADD COLUMN stop_run_url TEXT;
