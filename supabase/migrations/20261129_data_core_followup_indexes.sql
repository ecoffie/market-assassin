-- migrate:no-transaction
-- Data Core follow-up indexes (2026-11-29). Additive, CONCURRENTLY (no table lock on live syncs), IF NOT EXISTS.
-- Written, NOT applied: apply only with Eric's OK via `npm run migrate -- --go --only 20261129_data_core_followup_indexes.sql`.
--
-- 1. backfill-descriptions claim predicate. The route claims `active = ? AND (description LIKE 'http%' OR description IS
--    NULL)` and counts the same set. With no index matching that predicate, each run scanned the whole table to find a
--    handful of rows (6 left on 2026-11-29) and its batch select ran close to the statement timeout. A partial index on
--    exactly that predicate keeps both reads proportional to the remaining work.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sam_opps_desc_backfill
  ON sam_opportunities (active)
  WHERE description IS NULL OR description LIKE 'http%';

-- 2. sam_entities.synced_at. check-data-freshness now judges sam_entities by coverage (#2762): newest synced_at plus an
--    exact count of rows synced within the window, on ~966K rows with no synced_at index. Without it the filtered count
--    can time out and the check reads "unreadable" (Reviewer B on #2762).
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sam_entities_synced_at
  ON sam_entities (synced_at);
