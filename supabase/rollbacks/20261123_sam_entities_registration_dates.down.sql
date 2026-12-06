-- ROLLBACK for supabase/migrations/20261123_sam_entities_registration_dates.sql and
-- supabase/migrations/20261123_sam_entities_registration_dates_index.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- FIRST revert or stop scripts/import-sam-entity-extract.mjs at parser v3: it upserts these columns,
-- so every batch fails once they are gone.
--
-- One transaction; every step is IF EXISTS, so it is safe to re-run after a full or partial rollback.
--
-- Data lost: initial_registration_date, sam_registration_date, sam_activation_date (re-derivable from
-- the archived SAM extract by re-running the import). purpose_of_registration is NOT dropped: it is
-- owned by 20260824_sam_purpose_of_registration.sql and other code reads it.
--
-- Locks: DROP INDEX and DROP COLUMN are catalog-only but take a brief ACCESS EXCLUSIVE lock;
-- lock_timeout fails fast (nothing changed) instead of queueing readers. Re-run off-peak if it times out.
-- Afterwards both ledger rows are gone, so `npm run migrate` sees both files as pending again.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS public.idx_sam_entities_initial_registration_date;

ALTER TABLE public.sam_entities DROP COLUMN IF EXISTS initial_registration_date;
ALTER TABLE public.sam_entities DROP COLUMN IF EXISTS sam_registration_date;
ALTER TABLE public.sam_entities DROP COLUMN IF EXISTS sam_activation_date;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations
    WHERE version IN ('20261123_sam_entities_registration_dates.sql', '20261123_sam_entities_registration_dates_index.sql');
  END IF;
END $$;

COMMIT;
