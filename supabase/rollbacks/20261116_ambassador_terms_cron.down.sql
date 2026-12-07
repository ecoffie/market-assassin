-- ROLLBACK for supabase/migrations/20261116_ambassador_terms_cron.sql (Reviewer A on #2084).
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- Removes the dispatcher row that fires /api/cron/ambassador-terms (day-335 notice email, day-365 Pro revoke),
-- so the dispatcher stops calling it on its next tick. Nothing else changes: no ambassador row, grant or email
-- is touched, and the job's past runs in cron_job_runs are kept as history.
-- Afterwards the ledger row is gone, so `npm run migrate` sees the forward file as pending again.
--
-- One transaction; every step is guarded, so it is safe to re-run after a full or partial rollback.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.cron_jobs') IS NOT NULL THEN
    DELETE FROM public.cron_jobs WHERE job_name = 'ambassador-terms';
  END IF;
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261116_ambassador_terms_cron.sql';
  END IF;
END $$;

COMMIT;
