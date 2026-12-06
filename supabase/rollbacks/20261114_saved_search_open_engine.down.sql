-- ROLLBACK for supabase/migrations/20261114_saved_search_open_engine.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- ⚠️ ORDER MATTERS. last_seen_notice_ids written by the CANONICAL engine must not be handed to the legacy
-- cron without a re-baseline, or legacy emails every notice canonical stored differently as "new".
-- The re-baseline happens in the cron while this column still exists: with SAVED_SEARCH_OPEN_CANONICAL OFF,
-- the next successful run sees open_engine='canonical' ≠ 'legacy' (openEngineChanged), stores current matches
-- as seen, sends nothing, and stamps 'legacy'. So:
--   1. turn SAVED_SEARCH_OPEN_CANONICAL off; 2. let the alert cron complete a full pass;
--   3. run this file; 4. only then revert the code that reads open_engine.
--
-- GUARD: refuses (RAISE) while any ENABLED search is still canonical-written (step 2 not finished).
-- Everything is ONE transaction, so a tripped guard changes NOTHING — even under a plain `psql -f` without
-- ON_ERROR_STOP, every later statement fails as "transaction is aborted" and the final COMMIT rolls back.
--
-- The cron only evaluates ENABLED watches, so a DISABLED canonical-written watch is never re-baselined: this
-- file resets those (last_seen_notice_ids + last_alerted_at -> NULL, stamp 'legacy') so a later re-enable
-- BASELINES (sends nothing) instead of emailing the canonical-only set.
--
-- ⚠️ DATA LOST: the open_engine marker, and the seen-state of DISABLED canonical-written watches (they
-- re-baseline on re-enable; no email). Every other column and every enabled watch's state is kept.
-- Safe for the app: the cron detects the missing column (openEngineColumn='absent') and runs legacy.
-- Every step is IF EXISTS, so it is safe to re-run. DROP COLUMN takes a brief ACCESS EXCLUSIVE lock;
-- lock_timeout fails fast (nothing changed) instead of queueing writers. Re-run off-peak if it times out.
-- Afterwards the ledger row is gone, so `npm run migrate` sees the forward file as pending again.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE remaining bigint;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'saved_searches' AND column_name = 'open_engine'
  ) THEN
    EXECUTE 'SELECT count(*) FROM public.saved_searches WHERE open_engine = ''canonical'' AND alerts_enabled IS TRUE' INTO remaining;
    IF remaining > 0 THEN
      RAISE EXCEPTION 'open_engine rollback refused: % enabled saved searches still canonical-written; turn SAVED_SEARCH_OPEN_CANONICAL off and let the alert cron re-baseline them first', remaining;
    END IF;
    EXECUTE 'UPDATE public.saved_searches SET last_seen_notice_ids = NULL, last_alerted_at = NULL, open_engine = ''legacy'' WHERE open_engine = ''canonical'' AND alerts_enabled IS NOT TRUE';
  END IF;
END $$;

ALTER TABLE public.saved_searches DROP CONSTRAINT IF EXISTS saved_searches_open_engine_check;
ALTER TABLE public.saved_searches DROP COLUMN IF EXISTS open_engine;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261114_saved_search_open_engine.sql';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
