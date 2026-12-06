-- Rollback for 20261114_saved_search_open_engine.sql. Idempotent.
--
-- ⚠️ ORDER MATTERS. last_seen_notice_ids written by the CANONICAL engine must not be handed to the legacy
-- cron without a re-baseline, or legacy emails every notice canonical stored differently as "new".
-- The re-baseline happens in the cron while this column still exists: with SAVED_SEARCH_OPEN_CANONICAL
-- OFF, the next successful run sees open_engine='canonical' ≠ 'legacy', stores current matches as seen,
-- sends nothing, and stamps 'legacy'. So:
--   1. turn SAVED_SEARCH_OPEN_CANONICAL off; 2. let the alert cron complete a full pass;
--   3. run this file; 4. only then revert the code that reads open_engine.
-- This file REFUSES to run while any search is still canonical-written (step 2 not finished).
DO $$
DECLARE remaining bigint;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'saved_searches' AND column_name = 'open_engine'
  ) THEN
    EXECUTE 'SELECT count(*) FROM public.saved_searches WHERE open_engine = ''canonical''' INTO remaining;
    IF remaining > 0 THEN
      RAISE EXCEPTION 'open_engine rollback refused: % saved searches still canonical-written; turn SAVED_SEARCH_OPEN_CANONICAL off and let the alert cron re-baseline them first', remaining;
    END IF;
  END IF;
END $$;

ALTER TABLE public.saved_searches DROP CONSTRAINT IF EXISTS saved_searches_open_engine_check;
ALTER TABLE public.saved_searches DROP COLUMN IF EXISTS open_engine;
