-- ROLLBACK for supabase/migrations/20261118_sam_events_expired_at.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- Safe for the app: extract-sam-events records the missing column as an expire error and the extract continues.
-- Data lost: the expired_at marks only. No sam_events row is deleted.
-- One transaction; every step is IF EXISTS, so it is safe to re-run. lock_timeout fails fast instead of queueing.
-- Afterwards the ledger row is gone, so `npm run migrate` sees the forward file as pending again.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.sam_events DROP COLUMN IF EXISTS expired_at;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261118_sam_events_expired_at.sql';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
