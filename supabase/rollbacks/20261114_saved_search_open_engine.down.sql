-- Rollback for 20261114_saved_search_open_engine.sql. Idempotent.
--
-- ⚠️ ORDER MATTERS. last_seen_notice_ids written by the CANONICAL engine must not be handed to the legacy
-- cron without a re-baseline, or legacy emails every notice canonical stored differently as "new".
-- The re-baseline happens in the cron while this column still exists: with SAVED_SEARCH_OPEN_CANONICAL
-- OFF, the next successful run sees open_engine='canonical' ≠ 'legacy', stores current matches as seen,
-- sends nothing, and stamps 'legacy'. So:
--   1. turn SAVED_SEARCH_OPEN_CANONICAL off; 2. let the alert cron complete a full pass;
--   3. run this file; 4. only then revert the code that reads open_engine.
-- The cron only evaluates ENABLED watches, so a DISABLED canonical-written watch is never re-baselined. This
-- file resets those (last_seen_notice_ids + last_alerted_at -> NULL, stamp 'legacy'): on re-enable the legacy
-- cron then BASELINES (stores matches as seen, sends nothing) instead of emailing the canonical-only set.
-- It REFUSES to run while any ENABLED search is still canonical-written (step 2 not finished).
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
