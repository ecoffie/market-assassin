-- ROLLBACK for supabase/migrations/20261110_sam_status_decisions.sql
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -f, or the SQL editor) ONLY if the forward migration must be reverted.
--
-- ⚠️ WARNING: sam_status_decisions IS THE ROLLBACK RECORD FOR EVERY STATUS FLIP AN `apply` RUN MADE.
-- If SAM_STATUS_RECONCILE=apply ever ran, DO NOT run this file until those flips are restored, or the
-- record of which sam_opportunities rows were deactivated is lost for good. Restore first, per run:
--   update sam_opportunities set active = true
--   where id in (select opp_id from sam_status_decisions where run_id = '<run>' and applied)
--     and active = false;
-- Check first: select run_id, count(*) from sam_status_decisions where applied group by 1;
-- (Report mode writes no rows here, so an empty table means nothing was ever applied.)
--
-- What it removes: the sam_status_decisions table (its indexes, policy and sequence go with it) and the
-- sam_sync_runs.status_reconcile summary column. sam_opportunities is not touched.
-- DROP is never CASCADE: if another object depends on the table, the DROP fails, the transaction rolls
-- back, and nothing changes. Find that object before retrying; do not add CASCADE.
--
-- One transaction: if any statement fails, nothing changes and the ledger row stays.
-- Rerunnable: running it twice leaves the same result.
-- Afterwards the ledger row is gone, so `npm run migrate` sees 20261110_sam_status_decisions.sql as pending.

BEGIN;

DROP TABLE IF EXISTS public.sam_status_decisions;
ALTER TABLE IF EXISTS public.sam_sync_runs DROP COLUMN IF EXISTS status_reconcile;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261110_sam_status_decisions.sql';
  END IF;
END $$;

COMMIT;
