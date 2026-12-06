-- ROLLBACK for supabase/migrations/20261204_gao_protest_decisions.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- ⚠ DATA LOST: every loaded GAO protest decision in public.gao_protest_decisions is DISCARDED.
-- They are re-loadable from the CC-BY source file with scripts/load-gao-protest-dataset.mts after re-applying the
-- forward migration. Nothing else is touched: no CASCADE, so if anything has come to depend on this table the
-- DROP fails and the transaction rolls back unchanged.
--
-- One transaction; IF EXISTS everywhere, so it is safe to re-run. lock_timeout fails fast instead of queueing.
-- Afterwards the ledger row is gone, so `npm run migrate` sees the forward file as pending again.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TABLE IF EXISTS public.gao_protest_decisions;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261204_gao_protest_decisions.sql';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
