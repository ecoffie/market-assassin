-- migrate:no-transaction
-- NOT APPLIED. Applied together with 20261123_sam_entities_registration_dates.sql (runs after it:
-- '.' sorts before '_'), only after Eric's approval:
--   npm run migrate -- --go --only 20261123_sam_entities_registration_dates.sql,20261123_sam_entities_registration_dates_index.sql
--
-- "Who is new since <date>" reads a recent slice; index only populated rows.
--
-- CONCURRENTLY: builds without blocking writes to sam_entities (two table scans, slower than a plain
-- build). It cannot run inside a transaction, so this file is a single statement with the runner's
-- no-transaction directive (a multi-statement string is an implicit transaction and would refuse it).
-- Right after the column migration every value is NULL, so the partial index is empty and the scans
-- are the whole cost.
--
-- If this statement fails part-way, Postgres leaves an INVALID index with this name, and a re-run's
-- IF NOT EXISTS would skip it. Check, and if invalid drop it and re-run:
--   SELECT indisvalid FROM pg_index WHERE indexrelid = 'idx_sam_entities_initial_registration_date'::regclass;
--   DROP INDEX CONCURRENTLY IF EXISTS idx_sam_entities_initial_registration_date;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sam_entities_initial_registration_date
  ON sam_entities (initial_registration_date DESC)
  WHERE initial_registration_date IS NOT NULL;
