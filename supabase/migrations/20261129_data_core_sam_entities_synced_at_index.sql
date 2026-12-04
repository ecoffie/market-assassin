-- migrate:no-transaction
-- sam_entities.synced_at (2026-11-29). ONE statement (see 20261129_data_core_backfill_desc_index.sql for why the
-- original two-statement file was split).
--
-- check-data-freshness judges sam_entities by coverage (#2762): newest synced_at plus an exact count of rows synced
-- within the window, on ~966K rows with no synced_at index. Without it the filtered count can time out and read
-- "unreadable". Additive, CONCURRENTLY, IF NOT EXISTS. After applying, check pg_index.indisvalid.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sam_entities_synced_at
  ON sam_entities (synced_at);
