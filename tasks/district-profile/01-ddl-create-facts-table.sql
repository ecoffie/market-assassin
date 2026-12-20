-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 01 — CREATE the award_district_facts table (new, empty, additive)   ⛔ NOT EXECUTED
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- Creates ONE new, empty table. Touches no existing table: `awards`, its rebuild
-- (build-derived.sql) and its MERGE are unchanged. Keyed by txn_id = awards.txn_id
-- (= contract_transaction_unique_key). Canonical column list: src/lib/district-profile/facts-schema.ts
-- (FACTS_COLUMNS); this statement is asserted equal to buildFactsDdl() by facts-sql.unit.test.ts.
--
-- Effect on the weekly ingest: from the first run after this table exists, the ingest MERGEs the
-- staged CSV rows into it (src/lib/district-profile/facts-ingest.ts). Before it exists that step
-- logs "skipped" and does nothing.
--
-- TARGET RESOLUTION: unqualified names, resolved by the job's DEFAULT DATASET, so production and a
-- validation clone run byte-identical text.
--
-- STEP 0 — PREFLIGHT (read-only, metadata). Every source column must exist in the staging table.
-- Expect 16 rows, all present = true. If any is false, STOP: the CSV header differs from what this
-- PR assumes, and nothing below may run until facts-schema.ts is corrected.
--
--   SELECT want AS column_name, want IN (SELECT column_name FROM INFORMATION_SCHEMA.COLUMNS
--                                       WHERE table_name = 'awards_ingest_staging') AS present
--   FROM UNNEST(['contract_transaction_unique_key', 'action_date_fiscal_year', 'primary_place_of_performance_state_code', 'prime_award_transaction_place_of_performance_cd_current', 'prime_award_transaction_place_of_performance_cd_original', 'recipient_state_code', 'prime_award_transaction_recipient_cd_current', 'prime_award_transaction_recipient_cd_original', 'contracting_officers_determination_of_business_size_code', 'c8a_program_participant', 'minority_owned_business', 'black_american_owned_business', 'woman_owned_business', 'service_disabled_veteran_owned_business', 'historically_underutilized_business_zone_hubzone_firm', 'last_modified_date']) AS want;
--
-- STEP 0b — SAMPLE VALUES (read-only). The district columns must hold values districtExpr reads:
-- a number ("6", "06", "6.0"), optionally state-prefixed ("NC-06"), or at-large "AL" / "NC-AL" / "00"
-- (facts-schema.ts DISTRICT_VALUE_RE). Every row below should show a non-NULL `normalized` except
-- genuinely empty source values. If a common raw value normalizes to NULL, STOP and fix districtExpr.
--
--   SELECT col, raw, COUNT(*) AS n,
--     CASE WHEN REGEXP_EXTRACT(UPPER(TRIM(raw)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') IS NULL
--          THEN NULL ELSE 'readable' END AS normalized
--   FROM awards_ingest_staging,
--     UNNEST([STRUCT('pop_cd_current' AS col, prime_award_transaction_place_of_performance_cd_current AS raw),
--             STRUCT('pop_cd_original', prime_award_transaction_place_of_performance_cd_original),
--             STRUCT('recipient_cd_current', prime_award_transaction_recipient_cd_current),
--             STRUCT('recipient_cd_original', prime_award_transaction_recipient_cd_original)])
--   GROUP BY col, raw ORDER BY n DESC LIMIT 60;
--
-- Run (ONLY after Eric approves; production DDL, see README.md):
--   bq --project_id=market-assasin query --nouse_legacy_sql --dataset_id=market-assasin:usaspending < tasks/district-profile/01-ddl-create-facts-table.sql
-- Verify: SELECT column_name, data_type FROM INFORMATION_SCHEMA.COLUMNS
--         WHERE table_name = 'award_district_facts' ORDER BY ordinal_position;   -- expect 18 rows

CREATE TABLE IF NOT EXISTS `award_district_facts` (
  txn_id STRING NOT NULL,
  fiscal_year INT64,
  pop_state STRING,
  pop_cd_current STRING,
  pop_cd_original STRING,
  recipient_state STRING,
  recipient_cd_current STRING,
  recipient_cd_original STRING,
  co_business_size_code STRING,
  c8a_participant BOOL,
  minority_owned BOOL,
  black_american_owned BOOL,
  woman_owned BOOL,
  sdvosb BOOL,
  hubzone BOOL,
  source_last_modified STRING,
  load_source STRING,
  loaded_at TIMESTAMP
)
PARTITION BY RANGE_BUCKET(fiscal_year, GENERATE_ARRAY(2015, 2031, 1))
CLUSTER BY pop_state, pop_cd_current, recipient_state, recipient_cd_current
OPTIONS (description = 'Congressional districts (current and original) and business-type facts per contract transaction, from the USAspending Contracts_PrimeTransactions CSV. Keyed by txn_id = awards.txn_id. tasks/district-profile/README.md');
