-- Rollback for 20261114_saved_search_open_engine.sql. Idempotent.
-- Drops the open_engine bookkeeping column. Safe: it only records which evaluator last wrote
-- last_seen_notice_ids; with it gone the cron treats every search as legacy-written (NULL), so running
-- the canonical engine again would re-baseline (store as seen, send nothing) rather than over-send.
-- Run only with SAVED_SEARCH_OPEN_CANONICAL off and the code that reads open_engine reverted first.
ALTER TABLE public.saved_searches DROP CONSTRAINT IF EXISTS saved_searches_open_engine_check;
ALTER TABLE public.saved_searches DROP COLUMN IF EXISTS open_engine;
