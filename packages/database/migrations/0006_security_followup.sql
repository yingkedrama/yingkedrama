ALTER TABLE reconciliation_runs ADD COLUMN IF NOT EXISTS last_scheduled_on date NOT NULL DEFAULT CURRENT_DATE;
-- A task which exhausts its claim through a crash must remain visible to operations.
CREATE INDEX reconciliation_due ON reconciliation_runs(next_attempt_at,id) WHERE status IN ('pending','processing');
