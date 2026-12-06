-- ROLLBACK for supabase/migrations/20261205_gao_protest_collector_state.sql
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually as the migration role (psql -v ON_ERROR_STOP=1 -f <this file>), ONLY after
-- Eric's OK, and only after the sync-gao-protests collector is unscheduled (no cron_jobs row).
--
-- One transaction: if any statement fails, nothing is changed and the ledger row stays.
-- Re-runnable: every step is guarded, so a second run changes nothing.
-- Data: the table holds only the collector's own bookkeeping (robots.txt it read, request
-- clock, page queue). Dropping it loses no decision rows; gao_protest_decisions is untouched.

BEGIN;

DROP TABLE IF EXISTS public.gao_protest_collector_state;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261205_gao_protest_collector_state.sql';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
