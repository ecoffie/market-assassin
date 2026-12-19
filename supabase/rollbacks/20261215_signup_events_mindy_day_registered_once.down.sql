-- ROLLBACK for supabase/migrations/20261215_signup_events_mindy_day_registered_once.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- Drops the partial unique index only. No row is changed or deleted. Rows the forward file relabelled to
-- 'mindy_day_registered_duplicate' stay relabelled (metadata.duplicate_of names the kept row); relabelling them
-- back would recreate the duplicate registrations the index was added to prevent.
--
-- Safe for the app: recordMindyDayRegistered() still checks for a prior row before inserting; only the
-- concurrent-duplicate race is open again until the index is back.
-- Afterwards the ledger row is gone, so `npm run migrate` sees the forward file as pending again.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS public.signup_events_mindy_day_registered_once;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261215_signup_events_mindy_day_registered_once.sql';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
