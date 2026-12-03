-- Scheduled Ask Mindy regression tables: FORCE row-level security, like the other ops tables (ops_incidents,
-- ops_alert_fires). 20261129_ask_mindy_regression_runs.sql enabled RLS but did not force it, so the table owner
-- bypassed it. Writers are unchanged: the cron uses the service role, which has BYPASSRLS.
-- Idempotent (FORCE on an already-forced table is a no-op). No data change.
-- Apply only with: npm run migrate -- --go --only 20261130_ask_mindy_regression_force_rls.sql

ALTER TABLE IF EXISTS public.ask_mindy_regression_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.ask_mindy_regression_results FORCE ROW LEVEL SECURITY;
