-- migrate:no-transaction
-- backfill-descriptions claim predicate (2026-11-29). ONE statement: the runner sends a no-transaction file as a single
-- query, and Postgres refuses CREATE INDEX CONCURRENTLY inside a multi-statement query (25001), which is why the earlier
-- two-statement 20261129_data_core_followup_indexes.sql failed safely (nothing created) and was split into this file and
-- 20261129_data_core_sam_entities_synced_at_index.sql.
--
-- The route claims `active = ? AND (description LIKE 'http%' OR description IS NULL)` and counts the same set. With no
-- index matching that predicate, each run scanned the whole table for a handful of rows. Additive, CONCURRENTLY (no
-- lock on live syncs), IF NOT EXISTS. After applying, check pg_index.indisvalid: a failed CONCURRENTLY build leaves an
-- INVALID index that IF NOT EXISTS would skip on a re-run (drop and rebuild it).
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sam_opps_desc_backfill
  ON sam_opportunities (active)
  WHERE description IS NULL OR description LIKE 'http%';
