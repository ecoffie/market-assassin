-- Ops alert fires log: one row per ops alert ATTEMPT, written after the Slack post with its outcome.
--
-- WHY: the ops alert audit (tasks/ops-alert-audit-2026-11-29.md, finding 1) found that nothing recorded the alerts
-- that were sent. ops_alert_state keeps only the latest send per key, for 9 of 34 senders, and was written BEFORE the
-- post. So "how many alerts did we send, of which type, and did they arrive" could not be answered. Written by
-- sendOpsAlert (src/lib/ops-alert.ts) after every post; also the base for the incident lifecycle's repeat-offender rule
-- (3+ fires in 7 days) and the weekly summary.
--
-- Access: service_role only. RLS enabled AND forced, one service_role policy, explicit REVOKE from
-- anon/authenticated/PUBLIC (same pattern as 20261005_ops_incidents.sql).
--
-- Idempotent and additive: CREATE ... IF NOT EXISTS only. The only DROP is the guarded DROP POLICY IF EXISTS that
-- precedes its own CREATE POLICY. No data is read, changed or deleted.
CREATE TABLE IF NOT EXISTS public.ops_alert_fires (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sent_at    timestamptz NOT NULL DEFAULT now(),
  alert_key  text,                                  -- dedupe / condition key when the sender has one
  subject    text NOT NULL,
  ok         boolean NOT NULL,                      -- did Slack accept the post
  transport  text NOT NULL CHECK (transport IN ('bot', 'webhook', 'none')),
  channel    text,
  error      text
);

CREATE INDEX IF NOT EXISTS ops_alert_fires_sent_at_idx ON public.ops_alert_fires (sent_at DESC);
CREATE INDEX IF NOT EXISTS ops_alert_fires_key_sent_at_idx ON public.ops_alert_fires (alert_key, sent_at DESC);

COMMENT ON TABLE public.ops_alert_fires IS
  'One row per ops alert attempt, written after the Slack post with its outcome (ok). Append-only history of what was sent.';

ALTER TABLE public.ops_alert_fires ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ops_alert_fires FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ops_alert_fires_service ON public.ops_alert_fires;
CREATE POLICY ops_alert_fires_service ON public.ops_alert_fires
  FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON public.ops_alert_fires FROM anon, authenticated, PUBLIC;
GRANT SELECT, INSERT ON public.ops_alert_fires TO service_role;
