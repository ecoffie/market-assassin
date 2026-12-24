-- Build typed, partitioned, clustered tables from awards_raw.
-- Run with: bq query --use_legacy_sql=false < build-derived.sql
--
-- Tables built:
--   awards                — flattened transactions, typed, partitioned, clustered
--   recipients            — one row per UEI, rolled-up totals
--   recipients_rollup     — one row per PARENT org (COALESCE(parent_uei,uei))
--   recipients_rollup_merged — recipients_rollup further collapsed by normalized
--                           name (Lockheed Martin Corp + Corporation → one row).
--                           This is what the contractor SEO pages read, so each
--                           company has ONE canonical page with its full footprint.
--   recipient_executives  — top 5 highly_compensated_officers per recipient (FFATA)
--   naics_summary         — per-NAICS totals
--   agency_summary        — per-agency totals
--
-- Final step: DROPs awards_raw (the transient ~137 GB staging table) once all
-- derived tables are built. Run AFTER load-to-bq.sh, never standalone.
--
-- Partitioning: fiscal_year (INT) — typical query filters by year window
-- Clustering: recipient_uei, recipient_name — contractor-page lookups
--
-- ⛔ Step 1 is a DESTRUCTIVE REBUILD: `CREATE OR REPLACE TABLE awards AS SELECT …` recreates the
-- table from THIS file's column list and the full-archive awards_raw. Any column of the live table
-- that step 1 does not select is DROPPED with its data; any row the weekly MERGE added after the
-- archive was cut is ROLLED BACK. The two ASSERTs in step 0 refuse both before anything is written.
-- Column list, order and typing are owned by src/lib/awards-ingest/awards-schema.ts (AWARDS_COLUMNS,
-- 72 columns) and asserted by src/lib/awards-ingest/awards-schema-parity.unit.test.ts.

-- awards-schema-guard: v1
-- 0a) Destructive-rebuild guard. Refuse if the LIVE awards table has any column this rebuild would
--     not recreate (the NOT IN list == AWARDS_COLUMNS, asserted by the parity test). Before this
--     guard, adding a column by DDL (e.g. the 7 IDV identity columns) and then running this file
--     would have silently erased it. If this fires: add the column to awards-schema.ts AND to the
--     step-1 SELECT below (the parity test will tell you exactly what is missing), never delete it.
ASSERT NOT EXISTS (
  SELECT column_name
  FROM `market-assasin.usaspending.INFORMATION_SCHEMA.COLUMNS`
  WHERE table_name = 'awards'
    AND column_name NOT IN (
      'txn_id', 'award_id', 'piid', 'mod_number', 'parent_piid', 'fiscal_year',
      'action_date', 'pop_start_date', 'pop_end_date', 'obligation_amount', 'total_obligated', 'current_award_value',
      'potential_award_value', 'recipient_uei', 'recipient_name', 'parent_uei', 'parent_name', 'cage_code',
      'recipient_address', 'recipient_city', 'recipient_state', 'recipient_zip', 'recipient_country', 'awarding_agency_code',
      'awarding_agency', 'awarding_sub_agency_code', 'awarding_sub_agency', 'awarding_office_code', 'awarding_office', 'funding_agency',
      'funding_office', 'naics_code', 'naics_description', 'psc_code', 'psc_description', 'contract_pricing_type',
      'set_aside', 'pop_state', 'pop_city', 'pop_country', 'description', 'exec_1_name',
      'exec_1_amount', 'exec_2_name', 'exec_2_amount', 'exec_3_name', 'exec_3_amount', 'exec_4_name',
      'exec_4_amount', 'exec_5_name', 'exec_5_amount', 'solicitation_identifier', 'ordering_period_end_date', 'award_or_idv_flag',
      'idv_type_code', 'multiple_or_single_award_idv_code', 'parent_award_agency_id', 'parent_award_single_or_multiple_code',
      'extent_competed_code', 'extent_competed', 'solicitation_procedures_code', 'number_of_offers_received',
      'fair_opportunity_limited_sources_code', 'fair_opportunity_limited_sources', 'other_than_full_and_open_competition_code',
      'type_of_set_aside_code', 'fed_biz_opps_code', 'base_and_all_options_value', 'pop_potential_end_date',
      'recipient_congressional_district', 'federal_accounts_funding_this_award', 'treasury_accounts_funding_this_award'
    )
) AS 'awards has a column this rebuild would DROP — add it to awards-schema.ts AND build-derived.sql step 1 before rebuilding';

-- 0b) Stale-archive guard. The weekly MERGE advances awards past the last full-archive cut. A
--     rebuild from an OLDER awards_raw would replace the table with that older state and silently
--     roll back every weekly MERGE since. Refuse unless the archive reaches at least as far as the
--     live table. (Skipped only when awards does not exist yet — a first build has nothing to lose.)
IF EXISTS (
  SELECT 1 FROM `market-assasin.usaspending.INFORMATION_SCHEMA.TABLES` WHERE table_name = 'awards'
) THEN
  ASSERT (
    SELECT MAX(action_date) FROM `market-assasin.usaspending.awards`
  ) <= (
    SELECT MAX(SAFE.PARSE_DATE('%Y-%m-%d', action_date))
    FROM `market-assasin.usaspending.awards_raw`
    WHERE recipient_uei IS NOT NULL
      AND SAFE_CAST(action_date_fiscal_year AS INT64) BETWEEN 2015 AND 2030
  ) AS 'awards_raw is OLDER than awards (MAX action_date) — rebuilding would roll back the weekly MERGEs; load a fresher archive first';
END IF;

-- awards-txn-dedupe-report: v1
-- 0b) Duplicate-key REPORT (2026-11-30), written BEFORE the 0c guard so a 0c refusal is diagnosable without a rerun
--     (awards_raw is dropped at the end of every build, so it cannot be inspected afterwards). One row:
--       conflicted_keys / conflicted_rows   keys whose copies differ on a business column (exactly what 0c refuses)
--       duplicate_keys                      keys with more than one copy at all (what step 1 collapses)
--       sample                              up to 5 conflicted keys with the columns that differ between their copies
--     The excluded columns are the same 10 the 0c guard excludes; their names are the CSV header tokens
--     load-to-bq.sh turns into the awards_raw schema (gsub("\\W"; "_")), and step 1 below already reads them.
CREATE OR REPLACE TABLE `market-assasin.usaspending.awards_raw_dup_report` AS
WITH fp AS (
  SELECT contract_transaction_unique_key AS txn_key, TO_JSON_STRING(t) AS row_json, FARM_FINGERPRINT(TO_JSON_STRING(t)) AS business_fp
  FROM (
    SELECT * EXCEPT (
        highly_compensated_officer_1_name, highly_compensated_officer_1_amount,
        highly_compensated_officer_2_name, highly_compensated_officer_2_amount,
        highly_compensated_officer_3_name, highly_compensated_officer_3_amount,
        highly_compensated_officer_4_name, highly_compensated_officer_4_amount,
        highly_compensated_officer_5_name, highly_compensated_officer_5_amount)
    FROM `market-assasin.usaspending.awards_raw`
    WHERE recipient_uei IS NOT NULL
      AND SAFE_CAST(action_date_fiscal_year AS INT64) BETWEEN 2015 AND 2030
      AND NULLIF(contract_transaction_unique_key, '') IS NOT NULL
  ) AS t
), per_key AS (
  SELECT txn_key, COUNT(*) AS copies, COUNT(DISTINCT business_fp) AS versions FROM fp GROUP BY txn_key HAVING COUNT(*) > 1
), sample_keys AS (
  SELECT txn_key FROM per_key WHERE versions > 1 ORDER BY txn_key LIMIT 5
), cells AS (
  -- Column names are \w-only (load-to-bq.sh sanitises the header), so '$.<name>' is a safe JSON path.
  SELECT fp.txn_key, col, JSON_VALUE(fp.row_json, CONCAT('$.', col)) AS val
  FROM fp JOIN sample_keys USING (txn_key), UNNEST(REGEXP_EXTRACT_ALL(fp.row_json, r'"(\w+)":')) AS col
), differing AS (
  SELECT txn_key, col FROM cells GROUP BY txn_key, col HAVING COUNT(DISTINCT IFNULL(val, '<null>')) > 1
)
SELECT
  CURRENT_TIMESTAMP() AS reported_at,
  (SELECT COUNT(*) FROM per_key) AS duplicate_keys,
  (SELECT COUNT(*) FROM per_key WHERE versions > 1) AS conflicted_keys,
  (SELECT IFNULL(SUM(copies), 0) FROM per_key WHERE versions > 1) AS conflicted_rows,
  ARRAY(
    SELECT AS STRUCT txn_key, ARRAY_AGG(col ORDER BY col) AS differing_columns
    FROM differing GROUP BY txn_key ORDER BY txn_key
  ) AS sample;

-- Print it in the job output too (the build log), not only in the table.
SELECT * FROM `market-assasin.usaspending.awards_raw_dup_report`;

-- awards-txn-dedupe: v2
-- 0c) Conflicting-duplicate guard (2026-11-29, widened 2026-11-30 on Reviewer B's should-fix).
--     `contract_transaction_unique_key` is unique per transaction at the source, but awards_raw is a
--     `bq load` of EVERY csv.gz under the staging bucket, so two overlapping archive files land the same
--     transaction twice. Copies that AGREE on every business column are collapsed in step 1. Copies that
--     differ on ANY business column (recipient, parent, NAICS, PSC, office, description, amounts, dates, …)
--     are two versions of one transaction, and the archive carries no load time to say which is current,
--     so refuse before anything is written rather than keep one by a rule that cannot know (same stance as
--     the 1c cleanup, #2796). Only the highly_compensated_* columns are excluded: they are the one place copies
--     legitimately differ in fill, and step 1 keeps the most complete copy.
ASSERT NOT EXISTS (
  SELECT contract_transaction_unique_key
  FROM (
    SELECT contract_transaction_unique_key, FARM_FINGERPRINT(TO_JSON_STRING(t)) AS business_fp
    FROM (
      SELECT * EXCEPT (
        highly_compensated_officer_1_name, highly_compensated_officer_1_amount,
        highly_compensated_officer_2_name, highly_compensated_officer_2_amount,
        highly_compensated_officer_3_name, highly_compensated_officer_3_amount,
        highly_compensated_officer_4_name, highly_compensated_officer_4_amount,
        highly_compensated_officer_5_name, highly_compensated_officer_5_amount)
      FROM `market-assasin.usaspending.awards_raw`
      WHERE recipient_uei IS NOT NULL
        AND SAFE_CAST(action_date_fiscal_year AS INT64) BETWEEN 2015 AND 2030
        AND NULLIF(contract_transaction_unique_key, '') IS NOT NULL
    ) AS t
  )
  GROUP BY contract_transaction_unique_key
  HAVING COUNT(DISTINCT business_fp) > 1
) AS 'awards_raw holds two copies of one contract_transaction_unique_key that differ on a business column — remove the stale archive file before rebuilding';

-- 1) Typed awards table (the workhorse — every contractor query hits this)
CREATE OR REPLACE TABLE `market-assasin.usaspending.awards`
PARTITION BY RANGE_BUCKET(fiscal_year, GENERATE_ARRAY(2015, 2030, 1))
CLUSTER BY recipient_uei, recipient_name
AS
SELECT
  contract_transaction_unique_key                                    AS txn_id,
  contract_award_unique_key                                          AS award_id,
  award_id_piid                                                      AS piid,
  modification_number                                                AS mod_number,
  parent_award_id_piid                                               AS parent_piid,
  SAFE_CAST(action_date_fiscal_year AS INT64)                        AS fiscal_year,
  SAFE.PARSE_DATE('%Y-%m-%d', action_date)                           AS action_date,
  SAFE.PARSE_DATE('%Y-%m-%d', period_of_performance_start_date)      AS pop_start_date,
  SAFE.PARSE_DATE('%Y-%m-%d', period_of_performance_current_end_date) AS pop_end_date,
  SAFE_CAST(federal_action_obligation AS FLOAT64)                    AS obligation_amount,
  SAFE_CAST(total_dollars_obligated AS FLOAT64)                      AS total_obligated,
  SAFE_CAST(current_total_value_of_award AS FLOAT64)                 AS current_award_value,
  SAFE_CAST(potential_total_value_of_award AS FLOAT64)               AS potential_award_value,
  recipient_uei                                                      AS recipient_uei,
  recipient_name                                                     AS recipient_name,
  recipient_parent_uei                                               AS parent_uei,
  recipient_parent_name                                              AS parent_name,
  cage_code                                                          AS cage_code,
  recipient_address_line_1                                           AS recipient_address,
  recipient_city_name                                                AS recipient_city,
  recipient_state_code                                               AS recipient_state,
  recipient_zip_4_code                                               AS recipient_zip,
  recipient_country_code                                             AS recipient_country,
  awarding_agency_code                                               AS awarding_agency_code,
  awarding_agency_name                                               AS awarding_agency,
  awarding_sub_agency_code                                           AS awarding_sub_agency_code,
  awarding_sub_agency_name                                           AS awarding_sub_agency,
  awarding_office_code                                               AS awarding_office_code,
  awarding_office_name                                               AS awarding_office,
  funding_agency_name                                                AS funding_agency,
  funding_office_name                                                AS funding_office,
  naics_code                                                         AS naics_code,
  naics_description                                                  AS naics_description,
  product_or_service_code                                            AS psc_code,
  product_or_service_code_description                                AS psc_description,
  type_of_contract_pricing                                           AS contract_pricing_type,
  type_of_set_aside                                                  AS set_aside,
  primary_place_of_performance_state_code                            AS pop_state,
  primary_place_of_performance_city_name                             AS pop_city,
  primary_place_of_performance_country_code                          AS pop_country,
  prime_award_base_transaction_description                           AS description,
  -- Executive comp arrays (kept on transaction rows so we can pick "most recent")
  highly_compensated_officer_1_name                                  AS exec_1_name,
  SAFE_CAST(highly_compensated_officer_1_amount AS FLOAT64)          AS exec_1_amount,
  highly_compensated_officer_2_name                                  AS exec_2_name,
  SAFE_CAST(highly_compensated_officer_2_amount AS FLOAT64)          AS exec_2_amount,
  highly_compensated_officer_3_name                                  AS exec_3_name,
  SAFE_CAST(highly_compensated_officer_3_amount AS FLOAT64)          AS exec_3_amount,
  highly_compensated_officer_4_name                                  AS exec_4_name,
  SAFE_CAST(highly_compensated_officer_4_amount AS FLOAT64)          AS exec_4_amount,
  highly_compensated_officer_5_name                                  AS exec_5_name,
  SAFE_CAST(highly_compensated_officer_5_amount AS FLOAT64)          AS exec_5_amount,
  -- IDV vehicle identity (awards-schema.ts IDV_IDENTITY_COLUMNS). Byte-equal to the weekly MERGE's
  -- idvIdentitySelectExpr() — asserted by awards-schema-parity.unit.test.ts.
  CAST(NULLIF(solicitation_identifier, '') AS STRING) AS solicitation_identifier,
  SAFE_CAST(NULLIF(ordering_period_end_date, '') AS DATE) AS ordering_period_end_date,
  CAST(NULLIF(award_or_idv_flag, '') AS STRING) AS award_or_idv_flag,
  CAST(NULLIF(idv_type_code, '') AS STRING) AS idv_type_code,
  CAST(NULLIF(multiple_or_single_award_idv_code, '') AS STRING) AS multiple_or_single_award_idv_code,
  CAST(NULLIF(parent_award_agency_id, '') AS STRING) AS parent_award_agency_id,
  CAST(NULLIF(parent_award_single_or_multiple_code, '') AS STRING) AS parent_award_single_or_multiple_code,
  -- FPDS competition fields (awards-schema.ts COMPETITION_COLUMNS). Byte-equal to the weekly MERGE's
  -- competitionSelectExpr() — asserted by awards-schema-parity.unit.test.ts. Empty → NULL, never 0.
  CAST(NULLIF(extent_competed_code, '') AS STRING) AS extent_competed_code,
  CAST(NULLIF(extent_competed, '') AS STRING) AS extent_competed,
  CAST(NULLIF(solicitation_procedures_code, '') AS STRING) AS solicitation_procedures_code,
  SAFE_CAST(NULLIF(number_of_offers_received, '') AS INT64) AS number_of_offers_received,
  CAST(NULLIF(fair_opportunity_limited_sources_code, '') AS STRING) AS fair_opportunity_limited_sources_code,
  CAST(NULLIF(fair_opportunity_limited_sources, '') AS STRING) AS fair_opportunity_limited_sources,
  CAST(NULLIF(other_than_full_and_open_competition_code, '') AS STRING) AS other_than_full_and_open_competition_code,
  CAST(NULLIF(type_of_set_aside_code, '') AS STRING) AS type_of_set_aside_code,
  CAST(NULLIF(fed_biz_opps_code, '') AS STRING) AS fed_biz_opps_code,
  -- Award terms (awards-schema.ts AWARD_TERMS_COLUMNS). Byte-equal to the weekly MERGE's
  -- awardTermsSelectExpr() — asserted by awards-schema-parity.unit.test.ts. Empty → NULL, never 0.
  SAFE_CAST(NULLIF(base_and_all_options_value, '') AS FLOAT64) AS base_and_all_options_value,
  SAFE_CAST(NULLIF(period_of_performance_potential_end_date, '') AS DATE) AS pop_potential_end_date,
  CAST(NULLIF(recipient_congressional_district, '') AS STRING) AS recipient_congressional_district,
  CAST(NULLIF(federal_accounts_funding_this_award, '') AS STRING) AS federal_accounts_funding_this_award,
  CAST(NULLIF(treasury_accounts_funding_this_award, '') AS STRING) AS treasury_accounts_funding_this_award
FROM `market-assasin.usaspending.awards_raw`
WHERE recipient_uei IS NOT NULL
  AND SAFE_CAST(action_date_fiscal_year AS INT64) BETWEEN 2015 AND 2030
-- One row per transaction key (0c proved every copy of a key agrees on every business column). A blank/NULL
-- key is never collapsed: those rows have no identity to merge on and are kept exactly as before.
-- Keeper = the copy with the MOST executive-compensation fields filled (the same rule as the 1c cleanup, #2796):
-- exec_* are filled ONLY by this rebuild (MERGE-exempt), so keeping an emptier copy would erase them. The final
-- fingerprint makes the choice deterministic between copies that fill the same number of fields.
QUALIFY NULLIF(contract_transaction_unique_key, '') IS NULL
  OR ROW_NUMBER() OVER (
    PARTITION BY contract_transaction_unique_key
    ORDER BY
      (IF(NULLIF(highly_compensated_officer_1_name, '') IS NULL, 0, 1) + IF(NULLIF(highly_compensated_officer_1_amount, '') IS NULL, 0, 1)
     + IF(NULLIF(highly_compensated_officer_2_name, '') IS NULL, 0, 1) + IF(NULLIF(highly_compensated_officer_2_amount, '') IS NULL, 0, 1)
     + IF(NULLIF(highly_compensated_officer_3_name, '') IS NULL, 0, 1) + IF(NULLIF(highly_compensated_officer_3_amount, '') IS NULL, 0, 1)
     + IF(NULLIF(highly_compensated_officer_4_name, '') IS NULL, 0, 1) + IF(NULLIF(highly_compensated_officer_4_amount, '') IS NULL, 0, 1)
     + IF(NULLIF(highly_compensated_officer_5_name, '') IS NULL, 0, 1) + IF(NULLIF(highly_compensated_officer_5_amount, '') IS NULL, 0, 1)) DESC,
      action_date, modification_number,
      FARM_FINGERPRINT(CONCAT(
        IFNULL(highly_compensated_officer_1_name, ''), '|', IFNULL(highly_compensated_officer_1_amount, ''), '|',
        IFNULL(highly_compensated_officer_2_name, ''), '|', IFNULL(highly_compensated_officer_2_amount, ''), '|',
        IFNULL(highly_compensated_officer_3_name, ''), '|', IFNULL(highly_compensated_officer_3_amount, ''), '|',
        IFNULL(highly_compensated_officer_4_name, ''), '|', IFNULL(highly_compensated_officer_4_amount, ''), '|',
        IFNULL(highly_compensated_officer_5_name, ''), '|', IFNULL(highly_compensated_officer_5_amount, '')))
  ) = 1;

-- 1b) The rebuilt table carries each transaction key once. If this fires the QUALIFY above regressed.
ASSERT (
  SELECT COUNTIF(txn_id IS NOT NULL AND txn_id != '') - COUNT(DISTINCT NULLIF(txn_id, ''))
  FROM `market-assasin.usaspending.awards`
) = 0 AS 'awards rebuild produced a duplicated txn_id';

-- 2) Recipient rollup (one row per UEI)
CREATE OR REPLACE TABLE `market-assasin.usaspending.recipients`
CLUSTER BY recipient_uei
AS
SELECT
  recipient_uei,
  ANY_VALUE(recipient_name)        AS recipient_name,
  ANY_VALUE(parent_uei)            AS parent_uei,
  ANY_VALUE(parent_name)           AS parent_name,
  ANY_VALUE(cage_code)             AS cage_code,
  ANY_VALUE(recipient_address)     AS address,
  ANY_VALUE(recipient_city)        AS city,
  ANY_VALUE(recipient_state)       AS state,
  ANY_VALUE(recipient_zip)         AS zip,
  ANY_VALUE(recipient_country)     AS country,
  SUM(obligation_amount)           AS total_obligated,
  COUNT(DISTINCT award_id)         AS award_count,
  COUNT(*)                         AS transaction_count,
  MIN(action_date)                 AS first_action_date,
  MAX(action_date)                 AS last_action_date,
  COUNT(DISTINCT awarding_agency)  AS distinct_agency_count,
  COUNT(DISTINCT naics_code)       AS distinct_naics_count
FROM `market-assasin.usaspending.awards`
WHERE recipient_uei IS NOT NULL
GROUP BY recipient_uei;

-- 2b) recipients_rollup — one row per PARENT organization.
--
-- Why: USAspending awards scatter across many subsidiary/legal-entity UEIs
-- that share one parent_uei. The per-UEI `recipients` table above therefore
-- under-counts household-name primes: e.g. Lockheed Martin's awards split
-- across 8+ UEIs, so the single-UEI page shows only ~4 agencies / $221B when
-- the true parent footprint is 27 agencies / 234 NAICS / $495B. That under-
-- count was tripping the contractor sub-page thin-content noindex gate
-- (SUBPAGE_MIN_ROWS) on 55.7% of $1B+ primes — exactly the pages we most
-- want indexed. This table rolls everything up to the parent.
--
-- Grouping key: COALESCE(parent_uei, recipient_uei) — a recipient with no
-- distinct parent is its own rollup. Distinct agency/NAICS counts are
-- recomputed at the parent level (you CANNOT sum the per-UEI distinct counts —
-- siblings overlap on agencies/NAICS).
--
-- rollup_name: prefer parent_name; fall back to the highest-spend child's
-- recipient_name when parent_name is absent. Picked deterministically.
-- child_ueis: every member UEI — the pages filter awards by
-- `recipient_uei IN UNNEST(child_ueis)` (preserves cluster pruning) and the
-- slug-redirect resolver maps a subsidiary slug back to its parent.
CREATE OR REPLACE TABLE `market-assasin.usaspending.recipients_rollup`
CLUSTER BY rollup_uei
AS
WITH
-- One pass over awards, grouped to the parent. All the heavy aggregates
-- (distinct counts, sums) compute here exactly once per rollup.
agg AS (
  SELECT
    COALESCE(parent_uei, recipient_uei) AS rollup_uei,
    ANY_VALUE(cage_code)                AS cage_code,
    ANY_VALUE(recipient_address)        AS address,
    ANY_VALUE(recipient_city)           AS city,
    ANY_VALUE(recipient_state)          AS state,
    ANY_VALUE(recipient_zip)            AS zip,
    ANY_VALUE(recipient_country)        AS country,
    SUM(obligation_amount)              AS total_obligated,
    COUNT(DISTINCT award_id)            AS award_count,
    COUNT(*)                            AS transaction_count,
    MIN(action_date)                    AS first_action_date,
    MAX(action_date)                    AS last_action_date,
    COUNT(DISTINCT awarding_agency)     AS distinct_agency_count,
    COUNT(DISTINCT naics_code)          AS distinct_naics_count
  FROM `market-assasin.usaspending.awards`
  WHERE recipient_uei IS NOT NULL
  GROUP BY rollup_uei
),
-- Per-UEI spend within each rollup — drives the deterministic canonical
-- name pick and the child_ueis membership array.
per_uei AS (
  SELECT
    COALESCE(parent_uei, recipient_uei) AS rollup_uei,
    recipient_uei,
    ANY_VALUE(recipient_name)           AS recipient_name,
    ANY_VALUE(parent_name)              AS parent_name,
    SUM(obligation_amount)              AS uei_obligated
  FROM `market-assasin.usaspending.awards`
  WHERE recipient_uei IS NOT NULL
  GROUP BY rollup_uei, recipient_uei
),
-- Collapse per_uei to one row per rollup: the canonical name (prefer any
-- parent_name, else highest-spend child's recipient_name) and the full
-- child UEI set.
names AS (
  SELECT
    rollup_uei,
    COALESCE(
      -- highest-spend non-null parent_name in the group
      ARRAY_AGG(parent_name IGNORE NULLS ORDER BY uei_obligated DESC LIMIT 1)[SAFE_OFFSET(0)],
      -- else highest-spend child recipient_name
      ARRAY_AGG(recipient_name ORDER BY uei_obligated DESC LIMIT 1)[SAFE_OFFSET(0)]
    ) AS rollup_name,
    ARRAY_AGG(recipient_uei ORDER BY uei_obligated DESC) AS child_ueis,
    COUNT(*) AS child_count
  FROM per_uei
  GROUP BY rollup_uei
)
SELECT
  agg.rollup_uei,
  names.rollup_name,
  names.child_ueis,
  names.child_count,
  agg.cage_code,
  agg.address,
  agg.city,
  agg.state,
  agg.zip,
  agg.country,
  agg.total_obligated,
  agg.award_count,
  agg.transaction_count,
  agg.first_action_date,
  agg.last_action_date,
  agg.distinct_agency_count,
  agg.distinct_naics_count
FROM agg
JOIN names USING (rollup_uei);

-- 2c) recipients_rollup_merged — collapse same-NAME parent rollups.
--
-- Why: USAspending assigns MULTIPLE parent_uei values to one corporate family
-- whose names differ only by legal suffix ("LOCKHEED MARTIN CORP" vs
-- "LOCKHEED MARTIN CORPORATION"). recipients_rollup (2b) groups by parent_uei,
-- so these land in separate rollups → separate indexable pages that split a
-- prime's brand-search equity across /lockheed-martin-corp AND
-- /lockheed-martin-corporation. This pass merges parent rollups that share a
-- suffix-stripped normalized name into the single highest-spend rollup, so one
-- canonical page per company carries the whole footprint.
--
-- Merge rule: pure normalized-name match. A top-40-by-spend audit found every
-- fused group to be genuinely the same entity (Lockheed, Boeing, GD, RTX,
-- Leidos, Booz Allen, MIT, Johns Hopkins, …); "GENERAL ELECTRIC" does NOT fuse
-- with "GENERAL DYNAMICS" because the full normalized name must match. The one
-- scary tail case (CRANE CO vs CRANE & CO) turned out correct — USAspending's
-- own parent_uei lineage already links them as one family. No CAGE guard
-- needed (it only created gaps on zero-dollar sub-rollups).
--
-- Identity (name/address/canonical UEI) comes from the dominant (highest-spend)
-- rollup. child_ueis is the UNION across the merged group; distinct agency/NAICS
-- counts are RECOMPUTED from awards over that union (can't sum — overlap). The
-- table is column-compatible with recipients_rollup so the page layer just
-- swaps the table name.
CREATE OR REPLACE TABLE `market-assasin.usaspending.recipients_rollup_merged`
CLUSTER BY rollup_uei
AS
WITH
-- Normalized name per parent rollup: lowercase, strip common legal suffixes
-- and corporate words, collapse to single-spaced alphanumerics.
normed AS (
  SELECT
    rollup_uei,
    rollup_name,
    total_obligated,
    child_ueis,
    TRIM(REGEXP_REPLACE(
      REGEXP_REPLACE(
        LOWER(rollup_name),
        r'\b(corporation|corp|incorporated|inc|llc|l\.?l\.?c|company|co|ltd|limited|lp|l\.?p|plc|holdings|holding|group|the)\b', ''
      ),
      r'[^a-z0-9]+', ' '
    )) AS norm_name
  FROM `market-assasin.usaspending.recipients_rollup`
  WHERE rollup_name IS NOT NULL AND rollup_name != ''
),
-- Map every parent rollup to its merge key = the highest-spend rollup_uei that
-- shares its normalized name. Empty norm_name (name was all suffix words) falls
-- back to its own rollup_uei so it never collides with other empties.
keyed AS (
  SELECT
    n.rollup_uei,
    n.rollup_name,
    n.total_obligated,
    n.child_ueis,
    IF(n.norm_name = '', n.rollup_uei,
      FIRST_VALUE(n.rollup_uei) OVER (
        PARTITION BY n.norm_name ORDER BY n.total_obligated DESC, n.rollup_uei
      )
    ) AS merge_uei
  FROM normed n
),
-- Dominant rollup's identity per merge key (name/address/canonical slug source).
dominant AS (
  SELECT k.merge_uei, r.rollup_name, r.cage_code, r.address, r.city, r.state, r.zip, r.country
  FROM (SELECT DISTINCT merge_uei FROM keyed) k
  JOIN `market-assasin.usaspending.recipients_rollup` r ON r.rollup_uei = k.merge_uei
),
-- Union all child UEIs across every rollup that merged into this key.
members AS (
  SELECT
    merge_uei,
    ARRAY_CONCAT_AGG(child_ueis) AS child_ueis_raw,
    SUM(total_obligated) AS grp_obligated
  FROM keyed
  GROUP BY merge_uei
),
-- De-dupe the unioned child UEI set.
member_ueis AS (
  SELECT merge_uei, ARRAY_AGG(DISTINCT u) AS child_ueis
  FROM members, UNNEST(child_ueis_raw) AS u
  GROUP BY merge_uei
),
-- Recompute the heavy aggregates from awards over the full merged UEI set.
agg AS (
  SELECT
    m.merge_uei,
    SUM(a.obligation_amount)          AS total_obligated,
    COUNT(DISTINCT a.award_id)        AS award_count,
    COUNT(*)                          AS transaction_count,
    MIN(a.action_date)                AS first_action_date,
    MAX(a.action_date)                AS last_action_date,
    COUNT(DISTINCT a.awarding_agency) AS distinct_agency_count,
    COUNT(DISTINCT a.naics_code)      AS distinct_naics_count
  FROM member_ueis m
  CROSS JOIN UNNEST(m.child_ueis) AS cu
  JOIN `market-assasin.usaspending.awards` a ON a.recipient_uei = cu
  GROUP BY m.merge_uei
)
SELECT
  agg.merge_uei                       AS rollup_uei,
  dominant.rollup_name,
  member_ueis.child_ueis,
  ARRAY_LENGTH(member_ueis.child_ueis) AS child_count,
  dominant.cage_code,
  dominant.address,
  dominant.city,
  dominant.state,
  dominant.zip,
  dominant.country,
  agg.total_obligated,
  agg.award_count,
  agg.transaction_count,
  agg.first_action_date,
  agg.last_action_date,
  agg.distinct_agency_count,
  agg.distinct_naics_count
FROM agg
JOIN dominant    ON dominant.merge_uei = agg.merge_uei
JOIN member_ueis ON member_ueis.merge_uei = agg.merge_uei;

-- 3) Top-5 executives per recipient (from FFATA disclosures)
-- One row per (recipient, exec) — picked from most recent transaction
-- that had non-null exec data.
CREATE OR REPLACE TABLE `market-assasin.usaspending.recipient_executives`
CLUSTER BY recipient_uei
AS
WITH per_txn AS (
  SELECT
    recipient_uei,
    action_date,
    ARRAY<STRUCT<rank INT64, name STRING, amount FLOAT64>>[
      STRUCT(1, exec_1_name, exec_1_amount),
      STRUCT(2, exec_2_name, exec_2_amount),
      STRUCT(3, exec_3_name, exec_3_amount),
      STRUCT(4, exec_4_name, exec_4_amount),
      STRUCT(5, exec_5_name, exec_5_amount)
    ] AS execs
  FROM `market-assasin.usaspending.awards`
  WHERE exec_1_name IS NOT NULL OR exec_2_name IS NOT NULL
),
exploded AS (
  SELECT recipient_uei, action_date, e.rank, e.name, e.amount
  FROM per_txn, UNNEST(execs) AS e
  WHERE e.name IS NOT NULL AND e.name != ''
),
latest_per_exec AS (
  SELECT
    recipient_uei,
    name,
    rank,
    amount,
    action_date,
    ROW_NUMBER() OVER (
      PARTITION BY recipient_uei, name
      ORDER BY action_date DESC
    ) AS rn
  FROM exploded
)
SELECT recipient_uei, name AS exec_name, rank AS exec_rank, amount AS exec_amount, action_date AS reported_at
FROM latest_per_exec
WHERE rn = 1;

-- 4) NAICS summary
CREATE OR REPLACE TABLE `market-assasin.usaspending.naics_summary`
CLUSTER BY naics_code
AS
SELECT
  naics_code,
  ANY_VALUE(naics_description)     AS naics_description,
  SUM(obligation_amount)           AS total_obligated,
  COUNT(DISTINCT recipient_uei)    AS recipient_count,
  COUNT(DISTINCT awarding_agency)  AS agency_count,
  COUNT(*)                         AS transaction_count
FROM `market-assasin.usaspending.awards`
WHERE naics_code IS NOT NULL
GROUP BY naics_code;

-- 5) Agency summary
CREATE OR REPLACE TABLE `market-assasin.usaspending.agency_summary`
CLUSTER BY awarding_agency
AS
SELECT
  awarding_agency,
  SUM(obligation_amount)           AS total_obligated,
  COUNT(DISTINCT recipient_uei)    AS recipient_count,
  COUNT(DISTINCT naics_code)       AS naics_count,
  COUNT(*)                         AS transaction_count
FROM `market-assasin.usaspending.awards`
WHERE awarding_agency IS NOT NULL
GROUP BY awarding_agency;

-- 6) PIID lookup  (BQ-quota saver — powers /contracts/[piid])
-- The awards table is clustered on (recipient_uei, recipient_name), NOT piid,
-- so `WHERE UPPER(piid)=@x` was a ~830 MB FULL-TABLE SCAN per request. Bots
-- crawl tens of thousands of unique PIIDs → 45.9 TiB/day → quota blown daily.
--
-- HASH-BUCKET PARTITION (not clustering alone): clustering on an UNPARTITIONED
-- table does NOT prune reliably for selective point lookups — a single-PIID
-- read measured ~4.86 GB (≈ whole 4.6 GB table) on 2026-06-02. Integer-range
-- partition pruning IS deterministic. We materialize a `bucket` column
-- (FARM_FINGERPRINT(piid_upper) mod 1024, normalized non-negative) and
-- partition on it, so a lookup that filters `bucket = MOD(...@piid...)` scans
-- ~1/1024 of the table (~4.5 MB) then clusters by piid_upper within. The app
-- query MUST filter on BOTH bucket AND piid_upper; let BQ compute the hash from
-- the bound param so JS never has to reproduce FARM_FINGERPRINT.
--
-- Aggregation semantics (matches old getAwardIdByPiid intent, hardened):
-- a PIID can span many transactions across multiple award_ids (mods, etc).
-- We pick the award_id with the largest TOTAL obligation for that PIID, and
-- carry the recipient_name FROM THAT SAME award_id (not ANY_VALUE across the
-- whole PIID, which could surface an unrelated recipient).
--
-- NOTE: build-lookup-tables.sh DROPs this table before re-creating, because
-- BigQuery refuses CREATE OR REPLACE when the partition spec changes.
CREATE TABLE `market-assasin.usaspending.piid_lookup`
PARTITION BY RANGE_BUCKET(bucket, GENERATE_ARRAY(0, 1024, 1))
CLUSTER BY piid_upper
AS
WITH per_award AS (
  SELECT
    UPPER(TRIM(piid))                                            AS piid_upper,
    ARRAY_AGG(piid ORDER BY action_date DESC LIMIT 1)[OFFSET(0)] AS piid,
    award_id,
    ARRAY_AGG(recipient_name ORDER BY obligation_amount DESC NULLS LAST,
                                      action_date DESC LIMIT 1)[OFFSET(0)] AS recipient_name,
    SUM(obligation_amount)  AS total_obligation,
    MAX(obligation_amount)  AS max_obligation,
    MAX(action_date)        AS latest_action_date
  FROM `market-assasin.usaspending.awards`
  WHERE piid IS NOT NULL AND TRIM(piid) != ''
  GROUP BY piid_upper, award_id
)
SELECT
  MOD(MOD(FARM_FINGERPRINT(piid_upper), 1024) + 1024, 1024) AS bucket,
  piid_upper,
  winner.piid          AS piid,
  winner.award_id      AS award_id,
  winner.recipient_name AS recipient_name
FROM (
  SELECT
    piid_upper,
    ARRAY_AGG(
      STRUCT(piid, award_id, recipient_name)
      ORDER BY total_obligation DESC NULLS LAST,
               max_obligation   DESC NULLS LAST,
               latest_action_date DESC NULLS LAST
      LIMIT 1
    )[OFFSET(0)] AS winner
  FROM per_award
  GROUP BY piid_upper
);

-- 7) Award detail lookup  (BQ-quota saver — powers /awards/[id])
-- Same disease as PIID: award_id is NOT in the awards cluster key, so
-- `WHERE award_id=@id` scans 10-15 GB per cold lookup (see getAwardById).
-- If we restore /contracts→/awards/[id] redirects WITHOUT this, the drain
-- just moves to award-detail crawls. This holds one row per award_id with
-- everything the detail page renders.
--
-- HASH-BUCKET PARTITION (see piid_lookup note): clustering alone on this
-- unpartitioned 25 GB table did NOT prune — a single award_id read measured
-- ~27 GB. We partition on a bucket = FARM_FINGERPRINT(award_id) mod 1024 so a
-- lookup filtering `bucket = MOD(...@id...)` scans ~1/1024 (~25 MB) then
-- clusters by award_id within. The app query MUST filter on BOTH bucket AND
-- award_id; BQ computes the hash from the bound param.
-- One row per award_id: pick the latest transaction's attributes (ORDER BY
-- action_date DESC) and SUM obligation across the award's transactions.
--
-- NOTE: build-lookup-tables.sh DROPs this table before re-creating (partition
-- spec change is incompatible with CREATE OR REPLACE).
CREATE TABLE `market-assasin.usaspending.award_detail_lookup`
PARTITION BY RANGE_BUCKET(bucket, GENERATE_ARRAY(0, 1024, 1))
CLUSTER BY award_id
AS
SELECT
  MOD(MOD(FARM_FINGERPRINT(award_id), 1024) + 1024, 1024) AS bucket,
  award_id,
  -- scalar attributes taken from the most-recent transaction of the award
  latest.piid,
  latest.recipient_uei,
  latest.recipient_name,
  latest.parent_uei,
  latest.parent_name,
  latest.cage_code,
  latest.recipient_city,
  latest.recipient_state,
  latest.awarding_agency,
  latest.awarding_sub_agency,
  latest.awarding_office,
  latest.funding_agency,
  latest.funding_office,
  latest.naics_code,
  latest.naics_description,
  latest.psc_code,
  latest.psc_description,
  latest.contract_pricing_type,
  latest.set_aside,
  total_obligation AS obligation_amount,
  latest.action_date,
  latest.pop_start_date,
  latest.pop_end_date,
  latest.pop_state,
  latest.pop_city,
  latest.pop_country,
  latest.fiscal_year,
  latest.description
FROM (
  SELECT
    award_id,
    SUM(obligation_amount) AS total_obligation,
    ARRAY_AGG(
      STRUCT(
        piid, recipient_uei, recipient_name, parent_uei, parent_name, cage_code,
        recipient_city, recipient_state, awarding_agency, awarding_sub_agency,
        awarding_office, funding_agency, funding_office, naics_code,
        naics_description, psc_code, psc_description, contract_pricing_type,
        set_aside, action_date, pop_start_date, pop_end_date, pop_state,
        pop_city, pop_country, fiscal_year, description
      )
      ORDER BY action_date DESC LIMIT 1
    )[OFFSET(0)] AS latest
  FROM `market-assasin.usaspending.awards`
  WHERE award_id IS NOT NULL
  GROUP BY award_id
);

-- 8) Drop the raw staging table — it's a transient landing table (~137 GB)
--    that only exists to build the typed `awards` table (step 1) and the
--    rollups (steps 2-5) above. Nothing in the app/serving layer reads it.
--    Dropping it here reclaims >half the dataset's storage (~$2.74/mo).
--
--    SAFE because: (a) this runs LAST, only after every derived table above
--    has been rebuilt from it, and (b) the next ingest recreates it from the
--    GCS source CSVs via `load-to-bq.sh` (bq load --replace) BEFORE this
--    build script runs again. If any CREATE above fails, the run aborts and
--    awards_raw is left intact for a re-run.
--
--    NOTE: always run the pipeline in order — load-to-bq.sh (recreates raw)
--    THEN build-derived.sql. Never run this build standalone expecting raw
--    to exist; a fresh load must precede it.
DROP TABLE IF EXISTS `market-assasin.usaspending.awards_raw`;
