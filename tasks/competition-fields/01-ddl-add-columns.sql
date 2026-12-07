-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 01 — ADDITIVE DDL: FPDS competition columns on `awards`                ⛔ NOT EXECUTED
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- Adds 9 NULLABLE columns. Metadata-only in BigQuery: no rows rewritten, no bytes billed,
-- existing columns / partitioning (RANGE_BUCKET(fiscal_year, 2015..2030) — NOT action_date) /
-- clustering (recipient_uei, recipient_name) unchanged. Every existing row reads NULL for the new
-- columns = "not loaded", never a value (never 0, never '').
--
-- Source of every column: the USASpending Contracts_PrimeTransactions CSV the weekly ingest
-- ALREADY downloads into `awards_ingest_staging`, and the full archive in `awards_raw` (same
-- column names; both tables are the full CSV header as STRING). No new data source. Values are
-- per TRANSACTION, exactly as reported. Canonical list: src/lib/awards-ingest/awards-schema.ts
-- COMPETITION_COLUMNS (names + types asserted against this file by awards-schema-parity.unit.test.ts).
--
-- Code coupling (src/lib/awards-ingest/merge-sql.ts `resolveCompetitionColumnsMode`):
--   * before this DDL  → the ingest MERGE is byte-identical to today's statement
--   * after this DDL   → the next ingest MERGE writes the 9 columns for its whole window
--   * partial DDL      → the ingest REFUSES to run (never silently half-writes)
-- Independent of the IDV foundation DDL (tasks/idv-vehicle-foundation/01): either may land first.
--
-- TARGET RESOLUTION: the table is written UNQUALIFIED (`awards`) and resolved by the job's DEFAULT
-- DATASET, so the exact same bytes run against production and against a validation clone.
-- Run (ONLY after Eric approves — production DDL; see README.md):
--   bq --project_id=market-assasin query --nouse_legacy_sql --dataset_id=market-assasin:usaspending < tasks/competition-fields/01-ddl-add-columns.sql
-- Verify (expect exactly 9 rows, number_of_offers_received INT64, the other 8 STRING):
--   SELECT column_name, data_type FROM `market-assasin.usaspending.INFORMATION_SCHEMA.COLUMNS`
--   WHERE table_name = 'awards' AND column_name IN ('extent_competed_code','extent_competed',
--     'solicitation_procedures_code','number_of_offers_received','fair_opportunity_limited_sources_code',
--     'fair_opportunity_limited_sources','other_than_full_and_open_competition_code',
--     'type_of_set_aside_code','fed_biz_opps_code');
--   and `npm run verify:oracles -- --only awards-schema` (competition=present, no problems).
-- Rollback: 99-rollback.sql §A.
--
-- ⚠️ The FULL REBUILD (scripts/usaspending-ingest/build-derived.sql, CREATE OR REPLACE TABLE awards)
-- already selects these 9 columns (byte-equal to the MERGE's competitionSelectExpr()), and its
-- step-0 ASSERT refuses to run if the live table has any column outside the canonical 67. In the
-- commit AFTER this DDL is verified, flip COMPETITION_COLUMNS_REQUIRED to true in awards-schema.ts.

ALTER TABLE awards
  ADD COLUMN IF NOT EXISTS extent_competed_code STRING
    OPTIONS (description = 'FPDS ExtentCompeted code as reported on THIS transaction (CSV extent_competed_code): A, B, C, D, E, F, G, CDO, NDO. NULL = not loaded / not reported.'),
  ADD COLUMN IF NOT EXISTS extent_competed STRING
    OPTIONS (description = 'Description tag of extent_competed_code as reported on THIS transaction (CSV extent_competed).'),
  ADD COLUMN IF NOT EXISTS solicitation_procedures_code STRING
    OPTIONS (description = 'FPDS solicitation procedures code on THIS transaction (CSV solicitation_procedures_code): NP, SB, TS, SP1, AE, BR, AS, SSS, MAFO.'),
  ADD COLUMN IF NOT EXISTS number_of_offers_received INT64
    OPTIONS (description = 'Offers received as reported on THIS transaction (CSV number_of_offers_received). NULL = not reported / not loaded / unparseable — unknown, NEVER zero.'),
  ADD COLUMN IF NOT EXISTS fair_opportunity_limited_sources_code STRING
    OPTIONS (description = 'FAR 16.505 fair-opportunity exception code on THIS transaction (CSV fair_opportunity_limited_sources_code): URG, ONE, FOO, MG, OSA, FAIR, CSA, SS.'),
  ADD COLUMN IF NOT EXISTS fair_opportunity_limited_sources STRING
    OPTIONS (description = 'Description tag of fair_opportunity_limited_sources_code (CSV fair_opportunity_limited_sources).'),
  ADD COLUMN IF NOT EXISTS other_than_full_and_open_competition_code STRING
    OPTIONS (description = 'FAR 6.3 authority for other than full and open competition on THIS transaction (CSV other_than_full_and_open_competition_code): UNQ, FOC, ..., SP2, BND.'),
  ADD COLUMN IF NOT EXISTS type_of_set_aside_code STRING
    OPTIONS (description = 'Set-aside CODE on THIS transaction (CSV type_of_set_aside_code): NONE, SBA, 8A, 8AN, SDVOSBC, ... The description tag is the existing set_aside column.'),
  ADD COLUMN IF NOT EXISTS fed_biz_opps_code STRING
    OPTIONS (description = 'ContractOpportunitiesNotice on THIS transaction (CSV fed_biz_opps_code): Y / N / X (not applicable) — whether the FAR 5.2 synopsis requirement was observed.');
