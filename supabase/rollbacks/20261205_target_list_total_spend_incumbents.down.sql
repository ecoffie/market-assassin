-- ROLLBACK for supabase/migrations/20261205_target_list_total_spend_incumbents.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- ⚠️ DATA LOST: every saved target's Total spend, its window and scope, and its saved Incumbents.
-- Dropping these four columns erases what was captured at track time (from the server-signed snapshot);
-- re-applying the forward migration brings the columns back EMPTY (NULL). Nothing else on user_target_list
-- (office, counts, status, notes, source_naics/psc, …) is touched.
--
-- Safe for the app:
--   * GET /api/app/target-list reads `select('*')`, so missing columns simply aren't returned; the
--     My Target List card renders nothing for absent spend/incumbents.
--   * Both save paths (triage + target-list POST) retry the insert without these fields when Postgres /
--     PostgREST reports a missing column (42703 / PGRST204), so tracking keeps working.
--   * Undo receipts that still carry spend fields will restore the row without them.
--
-- One transaction; every step is IF EXISTS, so it is safe to re-run after a full or partial rollback.
-- DROP COLUMN is catalog-only but takes a brief ACCESS EXCLUSIVE lock; lock_timeout fails fast (nothing changed)
-- instead of queueing writers. Re-run off-peak if it times out.
-- Afterwards the ledger row is gone, so `npm run migrate` sees the forward file as pending again.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.user_target_list
  DROP COLUMN IF EXISTS incumbents,
  DROP COLUMN IF EXISTS total_spending_scope,
  DROP COLUMN IF EXISTS total_spending_window,
  DROP COLUMN IF EXISTS total_spending;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261205_target_list_total_spend_incumbents.sql';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
