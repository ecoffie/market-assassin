-- ROLLBACK for supabase/migrations/20261003_briefings_enabled_default_false.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- Restores the previous column default (true). Catalog-only; no rows are read or rewritten, so rows
-- created while the default was false keep the value they were written with. Then removes the
-- migration's ledger row so the runner sees it as pending again.
--
-- One transaction; every step is guarded, so it is safe to re-run after a full or partial rollback.

BEGIN;

ALTER TABLE IF EXISTS user_notification_settings ALTER COLUMN briefings_enabled SET DEFAULT true;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261003_briefings_enabled_default_false.sql';
  END IF;
END $$;

COMMIT;
