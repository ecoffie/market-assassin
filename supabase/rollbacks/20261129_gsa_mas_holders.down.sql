-- ROLLBACK for supabase/migrations/20261129_gsa_mas_holders.sql
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually as the migration role (psql -v ON_ERROR_STOP=1 -f <this file>), ONLY after Eric's OK.
--
-- One transaction: if any statement fails, nothing is changed and the ledger row stays.
-- Re-runnable: every step is guarded, so a second run changes nothing.
-- Data: drops the two tables and every row loaded into them. A reload from GSA eLibrary's public file recreates the
-- CURRENT holders only.
-- ⚠ PERMANENT LOSS after any refresh: rows retained for holders GSA has since DELISTED (history the current file no
-- longer contains) are deleted for good and cannot be reloaded. Export the tables first if that history matters. The schema_migrations ledger row is removed too, so the runner sees the file as pending again.

BEGIN;

DROP TABLE IF EXISTS public.gsa_mas_contract_sins;
DROP TABLE IF EXISTS public.gsa_mas_contracts;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261129_gsa_mas_holders.sql';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
