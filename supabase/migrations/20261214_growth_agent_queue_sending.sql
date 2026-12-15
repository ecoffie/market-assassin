-- Growth agents: the 'sending' claim status (review fix for 20261213_growth_agent_queue.sql).
--
-- The sender moves a row ready → sending (or awaiting_approval → sending) BEFORE it emails, with a compare-and-set.
-- Only the run that wins that move may send, so two overlapping sender runs can never email the same row twice.
-- A row left in 'sending' means the send outcome is unknown; a human checks it. Nothing retries it automatically.
--
-- Apply together with 20261213_growth_agent_queue.sql (`--only` both). Idempotent; the table holds no rows yet.

ALTER TABLE growth_agent_queue DROP CONSTRAINT IF EXISTS growth_agent_queue_status_check;
ALTER TABLE growth_agent_queue ADD CONSTRAINT growth_agent_queue_status_check CHECK (status IN (
  'new', 'drafted', 'spec_passed', 'ready',
  'shadow_logged', 'awaiting_approval', 'approved', 'sending', 'sent',
  'rejected', 'suppressed', 'blocked', 'closed'));

-- A row being sent is still open: no second row for the same customer, workflow and stage may be queued meanwhile.
DROP INDEX IF EXISTS uq_growth_agent_queue_open_stage;
CREATE UNIQUE INDEX IF NOT EXISTS uq_growth_agent_queue_open_stage
  ON growth_agent_queue (workflow, customer_email, stage)
  WHERE status IN ('new', 'drafted', 'spec_passed', 'ready', 'awaiting_approval', 'approved', 'sending');
