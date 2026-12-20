-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 02 — BACKFILL award_district_facts for ONE fiscal year from awards_raw   ⛔ NOT EXECUTED
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- What it writes: ONLY rows into award_district_facts, ONLY for transactions it does not already
-- hold, ONLY for @fiscal_year. It never updates or deletes a facts row (a row written by the weekly
-- MERGE is newer and is kept) and never touches `awards`.
--
-- @apply = false: read-only. Prints what it would insert, with fill counts per column.
-- @apply = true : inserts inside a transaction, then ASSERTs no txn_id appears twice anywhere in the table.
-- RE-RUNNABLE: a second run inserts 0 rows.
--
-- ⚠️ PRECONDITION: awards_raw must exist (the full-archive CSV load). build-derived.sql DROPS it as
-- its last step, so in steady state it does not exist; reload it ONLY with
-- scripts/usaspending-ingest/load-to-bq.sh (a ~137 GB production write needing Eric's approval).
-- If awards_raw is missing, the first statement fails before anything is written.
-- ALTERNATIVE without awards_raw: re-run the weekly ingest for a past window
-- (scripts/ingest-usaspending-awards.ts --from/--to). Its facts step MERGEs the staged rows; it also
-- re-MERGEs those awards rows (update on match, insert on miss), as every ingest run does.
--
-- Run one year at a time (ONLY after Eric approves), checking bytes first with --dry_run:
--   bq --project_id=market-assasin query --nouse_legacy_sql --dataset_id=market-assasin:usaspending \
--     --parameter=fiscal_year:INT64:2021 --parameter=apply:BOOL:false < tasks/district-profile/02-backfill-facts-from-raw.sql

ASSERT @fiscal_year BETWEEN 2015 AND 2031
  AS '@fiscal_year must be one partition (2015..2031)';

CREATE TEMP TABLE facts_src AS
SELECT
        CAST(contract_transaction_unique_key AS STRING) AS txn_id,
        SAFE_CAST(action_date_fiscal_year AS INT64) AS fiscal_year,
        NULLIF(UPPER(TRIM(primary_place_of_performance_state_code)), '') AS pop_state,
        CASE
      WHEN REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_place_of_performance_cd_current)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') = 'AL' THEN '00'
      WHEN SAFE_CAST(REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_place_of_performance_cd_current)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') AS INT64) BETWEEN 0 AND 53
        OR SAFE_CAST(REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_place_of_performance_cd_current)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') AS INT64) = 98
        THEN LPAD(CAST(SAFE_CAST(REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_place_of_performance_cd_current)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') AS INT64) AS STRING), 2, '0')
      ELSE NULL END AS pop_cd_current,
        CASE
      WHEN REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_place_of_performance_cd_original)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') = 'AL' THEN '00'
      WHEN SAFE_CAST(REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_place_of_performance_cd_original)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') AS INT64) BETWEEN 0 AND 53
        OR SAFE_CAST(REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_place_of_performance_cd_original)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') AS INT64) = 98
        THEN LPAD(CAST(SAFE_CAST(REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_place_of_performance_cd_original)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') AS INT64) AS STRING), 2, '0')
      ELSE NULL END AS pop_cd_original,
        NULLIF(UPPER(TRIM(recipient_state_code)), '') AS recipient_state,
        CASE
      WHEN REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_recipient_cd_current)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') = 'AL' THEN '00'
      WHEN SAFE_CAST(REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_recipient_cd_current)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') AS INT64) BETWEEN 0 AND 53
        OR SAFE_CAST(REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_recipient_cd_current)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') AS INT64) = 98
        THEN LPAD(CAST(SAFE_CAST(REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_recipient_cd_current)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') AS INT64) AS STRING), 2, '0')
      ELSE NULL END AS recipient_cd_current,
        CASE
      WHEN REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_recipient_cd_original)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') = 'AL' THEN '00'
      WHEN SAFE_CAST(REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_recipient_cd_original)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') AS INT64) BETWEEN 0 AND 53
        OR SAFE_CAST(REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_recipient_cd_original)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') AS INT64) = 98
        THEN LPAD(CAST(SAFE_CAST(REGEXP_EXTRACT(UPPER(TRIM(prime_award_transaction_recipient_cd_original)), r'^(?:[A-Z]{2}-)?([0-9]{1,2}|AL)(?:\.0+)?$') AS INT64) AS STRING), 2, '0')
      ELSE NULL END AS recipient_cd_original,
        NULLIF(UPPER(TRIM(contracting_officers_determination_of_business_size_code)), '') AS co_business_size_code,
        CASE
      WHEN LOWER(TRIM(c8a_program_participant)) IN ('t', 'true', 'y', 'yes', '1') THEN TRUE
      WHEN LOWER(TRIM(c8a_program_participant)) IN ('f', 'false', 'n', 'no', '0') THEN FALSE
      ELSE NULL END AS c8a_participant,
        CASE
      WHEN LOWER(TRIM(minority_owned_business)) IN ('t', 'true', 'y', 'yes', '1') THEN TRUE
      WHEN LOWER(TRIM(minority_owned_business)) IN ('f', 'false', 'n', 'no', '0') THEN FALSE
      ELSE NULL END AS minority_owned,
        CASE
      WHEN LOWER(TRIM(black_american_owned_business)) IN ('t', 'true', 'y', 'yes', '1') THEN TRUE
      WHEN LOWER(TRIM(black_american_owned_business)) IN ('f', 'false', 'n', 'no', '0') THEN FALSE
      ELSE NULL END AS black_american_owned,
        CASE
      WHEN LOWER(TRIM(woman_owned_business)) IN ('t', 'true', 'y', 'yes', '1') THEN TRUE
      WHEN LOWER(TRIM(woman_owned_business)) IN ('f', 'false', 'n', 'no', '0') THEN FALSE
      ELSE NULL END AS woman_owned,
        CASE
      WHEN LOWER(TRIM(service_disabled_veteran_owned_business)) IN ('t', 'true', 'y', 'yes', '1') THEN TRUE
      WHEN LOWER(TRIM(service_disabled_veteran_owned_business)) IN ('f', 'false', 'n', 'no', '0') THEN FALSE
      ELSE NULL END AS sdvosb,
        CASE
      WHEN LOWER(TRIM(historically_underutilized_business_zone_hubzone_firm)) IN ('t', 'true', 'y', 'yes', '1') THEN TRUE
      WHEN LOWER(TRIM(historically_underutilized_business_zone_hubzone_firm)) IN ('f', 'false', 'n', 'no', '0') THEN FALSE
      ELSE NULL END AS hubzone,
        NULLIF(UPPER(TRIM(last_modified_date)), '') AS source_last_modified,
        'awards_raw' AS load_source,
        CURRENT_TIMESTAMP() AS loaded_at
      FROM `awards_raw`
      WHERE contract_transaction_unique_key IS NOT NULL
        AND contract_transaction_unique_key != ''
        AND SAFE_CAST(action_date_fiscal_year AS INT64) = @fiscal_year
      QUALIFY ROW_NUMBER() OVER (
        PARTITION BY CAST(contract_transaction_unique_key AS STRING)
        ORDER BY SAFE.PARSE_TIMESTAMP('%Y-%m-%d %H:%M:%S', SUBSTR(last_modified_date, 1, 19)) DESC NULLS LAST,
                 last_modified_date DESC
      ) = 1;

SELECT
  @fiscal_year AS fiscal_year,
  COUNT(*) AS source_rows,
  COUNTIF(T.txn_id IS NULL) AS rows_that_would_insert,
  COUNTIF(T.txn_id IS NOT NULL) AS already_present,
  COUNTIF(T.txn_id IS NULL AND S.pop_cd_current IS NOT NULL) AS would_fill_pop_cd_current,
  COUNTIF(T.txn_id IS NULL AND S.pop_cd_original IS NOT NULL) AS would_fill_pop_cd_original,
  COUNTIF(T.txn_id IS NULL AND S.recipient_cd_current IS NOT NULL) AS would_fill_recipient_cd_current,
  COUNTIF(T.txn_id IS NULL AND S.recipient_cd_original IS NOT NULL) AS would_fill_recipient_cd_original,
  COUNTIF(T.txn_id IS NULL AND S.co_business_size_code IS NOT NULL) AS would_fill_co_business_size_code,
  COUNTIF(T.txn_id IS NULL AND S.c8a_participant IS NOT NULL) AS would_fill_c8a_participant,
  COUNTIF(T.txn_id IS NULL AND S.minority_owned IS NOT NULL) AS would_fill_minority_owned,
  COUNTIF(T.txn_id IS NULL AND S.black_american_owned IS NOT NULL) AS would_fill_black_american_owned,
  (SELECT COUNT(*) FROM awards WHERE fiscal_year = @fiscal_year) AS awards_rows_in_year,
  (SELECT COUNT(*) FROM awards A WHERE A.fiscal_year = @fiscal_year
     AND NOT EXISTS (SELECT 1 FROM facts_src X WHERE X.txn_id = A.txn_id)) AS awards_rows_without_source
FROM facts_src S
-- Any year: a txn_id already held in another fiscal_year partition is NOT re-inserted (same test as below).
LEFT JOIN (SELECT DISTINCT txn_id FROM award_district_facts) T
  ON T.txn_id = S.txn_id;

IF @apply THEN
  BEGIN TRANSACTION;

  INSERT INTO award_district_facts (txn_id, fiscal_year, pop_state, pop_cd_current, pop_cd_original, recipient_state, recipient_cd_current, recipient_cd_original, co_business_size_code, c8a_participant, minority_owned, black_american_owned, woman_owned, sdvosb, hubzone, source_last_modified, load_source, loaded_at)
  SELECT txn_id, fiscal_year, pop_state, pop_cd_current, pop_cd_original, recipient_state, recipient_cd_current, recipient_cd_original, co_business_size_code, c8a_participant, minority_owned, black_american_owned, woman_owned, sdvosb, hubzone, source_last_modified, load_source, loaded_at
  FROM facts_src S
  WHERE NOT EXISTS (SELECT 1 FROM award_district_facts T WHERE T.txn_id = S.txn_id);

  ASSERT (
    SELECT COUNT(*) - COUNT(DISTINCT txn_id) FROM award_district_facts
  ) = 0 AS 'a txn_id appears more than once in award_district_facts';

  COMMIT TRANSACTION;
END IF;
