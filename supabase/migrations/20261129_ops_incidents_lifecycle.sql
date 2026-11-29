-- Ops incidents lifecycle: every paging alert becomes an incident that ends in a fix (Eric, 2026-11-29).
--
-- WHY: alerts ended in a Slack message and nothing else (ops alert audit, tasks/ops-alert-audit-2026-11-29.md).
-- ops_incidents (20261005) already gives the cron watchdog one row per condition with open → resolved; this extends
-- the SAME table (no second incident table, agreed with Agent 4) so any alert can:
--   - open an incident keyed by condition, with its type, severity, owner workstream and what to do;
--   - be acknowledged (status 'acknowledged') and linked to the fix PR;
--   - close automatically on recovery with resolution 'fix_pr' or 'self_recovered';
--   - count its openings (fired_at) so 3+ in 7 days is flagged "needs a permanent fix" until a fix PR is linked.
-- Every alert POST is separately recorded in ops_alert_fires (20261129_ops_alert_fires.sql).
--
-- Additive and idempotent: ADD COLUMN IF NOT EXISTS only; the status CHECK is widened by dropping and re-adding the
-- named constraint inside one transaction — scripts/migrate.ts wraps every migration in BEGIN/COMMIT, so the drop and
-- re-add are atomic (existing values 'open'/'resolved' stay valid). No data is changed.
-- Access is unchanged: RLS enabled and forced, service_role only (re-asserted below).
ALTER TABLE public.ops_incidents ADD COLUMN IF NOT EXISTS alert_type       text;
ALTER TABLE public.ops_incidents ADD COLUMN IF NOT EXISTS severity         text;
ALTER TABLE public.ops_incidents ADD COLUMN IF NOT EXISTS owner_workstream text;
ALTER TABLE public.ops_incidents ADD COLUMN IF NOT EXISTS todo             text;
ALTER TABLE public.ops_incidents ADD COLUMN IF NOT EXISTS acknowledged_at  timestamptz;
ALTER TABLE public.ops_incidents ADD COLUMN IF NOT EXISTS fix_pr           text;
ALTER TABLE public.ops_incidents ADD COLUMN IF NOT EXISTS resolution       text;
ALTER TABLE public.ops_incidents ADD COLUMN IF NOT EXISTS fired_at         jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.ops_incidents DROP CONSTRAINT IF EXISTS ops_incidents_status_check;
ALTER TABLE public.ops_incidents ADD CONSTRAINT ops_incidents_status_check
  CHECK (status IN ('open', 'acknowledged', 'resolved'));

ALTER TABLE public.ops_incidents DROP CONSTRAINT IF EXISTS ops_incidents_severity_check;
ALTER TABLE public.ops_incidents ADD CONSTRAINT ops_incidents_severity_check
  CHECK (severity IS NULL OR severity IN ('page', 'digest', 'log'));

ALTER TABLE public.ops_incidents DROP CONSTRAINT IF EXISTS ops_incidents_resolution_check;
ALTER TABLE public.ops_incidents ADD CONSTRAINT ops_incidents_resolution_check
  CHECK (resolution IS NULL OR resolution IN ('fix_pr', 'self_recovered'));

-- Fires log ↔ incident: which incident a post belonged to (NULL for alerts outside the lifecycle).
ALTER TABLE public.ops_alert_fires ADD COLUMN IF NOT EXISTS incident_key text;

COMMENT ON COLUMN public.ops_incidents.fired_at IS
  'ISO timestamps of each opening/reopening (last 20). 3+ within 7 days and no fix_pr = needs a permanent fix.';
COMMENT ON COLUMN public.ops_incidents.resolution IS
  'How it closed: fix_pr (a fix PR was linked) or self_recovered (the check passed again with no fix linked).';

ALTER TABLE public.ops_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ops_incidents FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.ops_incidents FROM anon, authenticated, PUBLIC;
