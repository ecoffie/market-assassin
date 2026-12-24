-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 01: ADDITIVE DDL, award-terms columns on `awards`                       ⛔ NOT EXECUTED
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- Adds 5 NULLABLE columns. In BigQuery this is metadata only: no rows are rewritten and no bytes
-- are billed. Existing columns, partitioning (RANGE_BUCKET(fiscal_year, 2015..2030)) and
-- clustering (recipient_uei, recipient_name) stay as they are. Every existing row reads NULL for
-- the new columns, meaning "not loaded". It is never a value, never 0 and never ''.
--
-- Source of every column: the USAspending Contracts_PrimeTransactions CSV that the weekly ingest
-- ALREADY downloads into `awards_ingest_staging`, plus the full archive in `awards_raw`. Both use
-- the same column names, as STRING. There is no new data source. Values are per TRANSACTION,
-- exactly as reported. The canonical list is AWARD_TERMS_COLUMNS in
-- src/lib/awards-ingest/awards-schema.ts. CSV names were checked against the USAspending data
-- dictionary on 2026-12-24.
--
--   base_and_all_options_value        FLOAT64  this action's CHANGE to the award's base + all options
--                                              (ceiling). The award ceiling is the SUM over the
--                                              award's actions, read with awardCeilingSql(). It
--                                              replaces the stale potential_award_value snapshot.
--   pop_potential_end_date            DATE     CSV period_of_performance_potential_end_date: the
--                                              end date if every option is exercised
--   recipient_congressional_district  STRING   CSV recipient_congressional_district (as reported)
--   federal_accounts_funding_this_award   STRING  federal account codes, ';'-separated (as reported)
--   treasury_accounts_funding_this_award  STRING  TAS codes, ';'-separated (as reported)
--
-- Offers and competed method are NOT here. They are number_of_offers_received and
-- extent_competed_code in tasks/competition-fields/ (also not executed). Together the two DDLs
-- give the six fields Eric named.
--
-- Code coupling (src/lib/awards-ingest/merge-sql.ts `resolveAwardTermsColumnsMode`):
--   * before this DDL: the ingest MERGE is byte-identical to today's statement (tested)
--   * after this DDL: the next ingest MERGE writes the 5 columns for its whole window
--   * partial DDL: the ingest REFUSES to run, so it never half-writes
-- Independent of the IDV and competition DDLs: any of them may land first.
--
-- TARGET RESOLUTION: the table is UNQUALIFIED (`awards`) and resolves through the job's DEFAULT
-- DATASET, so the same bytes run against production and against a validation clone.
-- Run (ONLY after Eric approves; this is production DDL, see README.md):
--   bq --project_id=market-assasin query --nouse_legacy_sql --dataset_id=market-assasin:usaspending < tasks/award-terms-fields/01-ddl-add-columns.sql
-- Verify: 05-verify-after-execution.sql (a), and `npm run verify:oracles -- --only awards-schema`.
-- Rollback: 99-rollback.sql §A.
--
-- ⚠️ The FULL REBUILD (scripts/usaspending-ingest/build-derived.sql) already selects these 5
-- columns, and its step-0 ASSERT refuses to run if the live table has any column outside the
-- canonical 72. In the commit AFTER this DDL and the backfill are verified, flip
-- AWARD_TERMS_COLUMNS_REQUIRED to true in awards-schema.ts. That flip is also what switches
-- awardCeilingSql() from the stale snapshot to the summed ceiling.

ALTER TABLE awards
  ADD COLUMN IF NOT EXISTS base_and_all_options_value FLOAT64
    OPTIONS (description = 'CSV base_and_all_options_value on THIS transaction: the change this action made to base + all options. Award ceiling = SUM over the award (awardCeilingSql). NULL = not loaded / not reported / unparseable, never zero.'),
  ADD COLUMN IF NOT EXISTS pop_potential_end_date DATE
    OPTIONS (description = 'CSV period_of_performance_potential_end_date on THIS transaction: end date if all options are exercised. NULL = not loaded / not reported.'),
  ADD COLUMN IF NOT EXISTS recipient_congressional_district STRING
    OPTIONS (description = 'CSV recipient_congressional_district on THIS transaction, as reported (district lines change with redistricting).'),
  ADD COLUMN IF NOT EXISTS federal_accounts_funding_this_award STRING
    OPTIONS (description = 'CSV federal_accounts_funding_this_award: federal account codes, semicolon-separated, as reported.'),
  ADD COLUMN IF NOT EXISTS treasury_accounts_funding_this_award STRING
    OPTIONS (description = 'CSV treasury_accounts_funding_this_award: treasury account symbols, semicolon-separated, as reported.');
