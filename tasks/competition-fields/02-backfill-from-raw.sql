-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 02 — BACKFILL the 9 competition columns on EXISTING rows from awards_raw     ⛔ NOT EXECUTED
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- What it writes: ONLY the 9 competition columns, ONLY NULL → value, ONLY on rows of ONE
-- fiscal_year partition per run (@fiscal_year), matched on txn_id = contract_transaction_unique_key.
-- No legacy or IDV column is touched; no row is inserted or deleted; a non-NULL value already in
-- awards (e.g. written by the weekly MERGE) is never overwritten. An empty source field stays NULL
-- (unknown) — never 0, never ''.
--
-- RE-RUNNABLE: a second run with the same @fiscal_year finds nothing NULL-with-a-source-value and
-- updates 0 rows. The UPDATE runs inside a transaction that ASSERTs afterwards that nothing in the
-- partition is left fillable; on any failure BigQuery rolls the UPDATE back.
--
-- ⚠️ PRECONDITION — awards_raw MUST EXIST AND BE CURRENT. build-derived.sql DROPS awards_raw as its
-- last step (step 8), so in steady state it does NOT exist. Recreate it ONLY with
-- scripts/usaspending-ingest/load-to-bq.sh (bq load --replace INTO awards_raw from the GCS archive
-- CSVs) — NEVER by running build-derived.sql, which would rebuild `awards` itself. Loading
-- awards_raw is itself a ~137 GB production write that needs Eric's approval (README.md step 4).
-- If awards_raw is missing, the first statement fails ("Not found: Table … awards_raw") before
-- anything is written.
--
-- REACH — be honest about it: only transactions present in the archive cut. Rows MERGEd after the
-- cut are filled by the weekly MERGE once 01 has landed (it writes the 9 columns for its window);
-- rows in neither stay NULL (= not loaded) and are counted by the dry-run (`unmatched_rows`).
--
-- Precondition: 01-ddl-add-columns.sql applied and verified. Take the snapshot in 99-rollback.sql §0.
-- TARGET RESOLUTION: tables are UNQUALIFIED (`awards`, `awards_raw`) and resolve through the job's
-- DEFAULT DATASET, so production and a validation clone run byte-identical text.
--
-- ── How to run (ONLY after Eric approves) ────────────────────────────────────────────────────
-- DRY RUN (reads only; the UPDATE is skipped because apply=false):
--   bq --project_id=market-assasin query --nouse_legacy_sql --dataset_id=market-assasin:usaspending \
--     --parameter=fiscal_year:INT64:2024 --parameter=apply:BOOL:false < tasks/competition-fields/02-backfill-from-raw.sql
-- APPLY (one FY per run; review that FY's dry-run first):
--   … same command with --parameter=apply:BOOL:true
-- Running the file with no parameters fails (undeclared @fiscal_year / @apply) — nothing runs.
--
-- ── Estimated bytes — CHECK with `bq query --dry_run` BEFORE each run ────────────────────────
-- A dry run of a multi-statement script does not reliably price every statement, so dry-run the
-- two standalone SELECTs in §E instead. Expected shape (an estimate, not a measurement):
--   * source: the 11 referenced awards_raw columns (txn key, last_modified_date, 9 competition
--     columns) over the WHOLE archive, once per run (awards_raw is not partitioned);
--   * target: an UPDATE on a range-partitioned table is billed for ALL columns of every partition
--     it modifies — one fiscal_year partition here (the weekly MERGE dry-ran at 3.86 GiB for one FY
--     on 2026-10-04; partitions differ in size).
-- If the per-run source scan is too costly × 16 FYs, the alternative is one run over all FYs (drop
-- the fiscal_year filters) — a single larger UPDATE that rewrites every partition. Decide on the
-- measured dry-run numbers, not on this note.

ASSERT @fiscal_year BETWEEN 2015 AND 2030
  AS '@fiscal_year must be one awards partition (2015..2030)';

-- §A  Source: one row per transaction key from the archive, typed exactly like the weekly MERGE
--     (projections byte-equal to awards-schema.ts competitionSelectExpr(), asserted by the parity
--     test), restricted to keys that exist in the target partition.
CREATE TEMP TABLE competition_src AS
SELECT
  CAST(contract_transaction_unique_key AS STRING) AS txn_id,
  CAST(NULLIF(extent_competed_code, '') AS STRING) AS extent_competed_code,
  CAST(NULLIF(extent_competed, '') AS STRING) AS extent_competed,
  CAST(NULLIF(solicitation_procedures_code, '') AS STRING) AS solicitation_procedures_code,
  SAFE_CAST(NULLIF(number_of_offers_received, '') AS INT64) AS number_of_offers_received,
  CAST(NULLIF(fair_opportunity_limited_sources_code, '') AS STRING) AS fair_opportunity_limited_sources_code,
  CAST(NULLIF(fair_opportunity_limited_sources, '') AS STRING) AS fair_opportunity_limited_sources,
  CAST(NULLIF(other_than_full_and_open_competition_code, '') AS STRING) AS other_than_full_and_open_competition_code,
  CAST(NULLIF(type_of_set_aside_code, '') AS STRING) AS type_of_set_aside_code,
  CAST(NULLIF(fed_biz_opps_code, '') AS STRING) AS fed_biz_opps_code
FROM awards_raw
WHERE IFNULL(contract_transaction_unique_key, '') != ''
  AND contract_transaction_unique_key IN (SELECT txn_id FROM awards WHERE fiscal_year = @fiscal_year)
-- UPDATE … FROM needs ≤ 1 source row per target row: keep the archive's latest version of a key.
QUALIFY ROW_NUMBER() OVER (PARTITION BY contract_transaction_unique_key ORDER BY last_modified_date DESC) = 1;

-- §B  DRY RUN — counts only (always runs; this is what to review before apply=true).
--     rows_that_would_change == the row count the UPDATE in §C will report.
--     projected fill per column = (already_filled + would_fill) / target_rows.
SELECT
  @fiscal_year AS fiscal_year,
  COUNT(*) AS target_rows,
  COUNTIF(S.txn_id IS NOT NULL) AS matched_rows,
  COUNTIF(S.txn_id IS NULL) AS unmatched_rows,
  COUNTIF(
       (T.extent_competed_code IS NULL AND S.extent_competed_code IS NOT NULL)
    OR (T.extent_competed IS NULL AND S.extent_competed IS NOT NULL)
    OR (T.solicitation_procedures_code IS NULL AND S.solicitation_procedures_code IS NOT NULL)
    OR (T.number_of_offers_received IS NULL AND S.number_of_offers_received IS NOT NULL)
    OR (T.fair_opportunity_limited_sources_code IS NULL AND S.fair_opportunity_limited_sources_code IS NOT NULL)
    OR (T.fair_opportunity_limited_sources IS NULL AND S.fair_opportunity_limited_sources IS NOT NULL)
    OR (T.other_than_full_and_open_competition_code IS NULL AND S.other_than_full_and_open_competition_code IS NOT NULL)
    OR (T.type_of_set_aside_code IS NULL AND S.type_of_set_aside_code IS NOT NULL)
    OR (T.fed_biz_opps_code IS NULL AND S.fed_biz_opps_code IS NOT NULL)
  ) AS rows_that_would_change,
  COUNTIF(T.extent_competed_code IS NOT NULL) AS already_extent_competed_code,
  COUNTIF(T.extent_competed_code IS NULL AND S.extent_competed_code IS NOT NULL) AS would_fill_extent_competed_code,
  COUNTIF(T.extent_competed IS NOT NULL) AS already_extent_competed,
  COUNTIF(T.extent_competed IS NULL AND S.extent_competed IS NOT NULL) AS would_fill_extent_competed,
  COUNTIF(T.solicitation_procedures_code IS NOT NULL) AS already_solicitation_procedures_code,
  COUNTIF(T.solicitation_procedures_code IS NULL AND S.solicitation_procedures_code IS NOT NULL) AS would_fill_solicitation_procedures_code,
  COUNTIF(T.number_of_offers_received IS NOT NULL) AS already_number_of_offers_received,
  COUNTIF(T.number_of_offers_received IS NULL AND S.number_of_offers_received IS NOT NULL) AS would_fill_number_of_offers_received,
  COUNTIF(T.fair_opportunity_limited_sources_code IS NOT NULL) AS already_fair_opportunity_limited_sources_code,
  COUNTIF(T.fair_opportunity_limited_sources_code IS NULL AND S.fair_opportunity_limited_sources_code IS NOT NULL) AS would_fill_fair_opportunity_limited_sources_code,
  COUNTIF(T.fair_opportunity_limited_sources IS NOT NULL) AS already_fair_opportunity_limited_sources,
  COUNTIF(T.fair_opportunity_limited_sources IS NULL AND S.fair_opportunity_limited_sources IS NOT NULL) AS would_fill_fair_opportunity_limited_sources,
  COUNTIF(T.other_than_full_and_open_competition_code IS NOT NULL) AS already_other_than_full_and_open_competition_code,
  COUNTIF(T.other_than_full_and_open_competition_code IS NULL AND S.other_than_full_and_open_competition_code IS NOT NULL) AS would_fill_other_than_full_and_open_competition_code,
  COUNTIF(T.type_of_set_aside_code IS NOT NULL) AS already_type_of_set_aside_code,
  COUNTIF(T.type_of_set_aside_code IS NULL AND S.type_of_set_aside_code IS NOT NULL) AS would_fill_type_of_set_aside_code,
  COUNTIF(T.fed_biz_opps_code IS NOT NULL) AS already_fed_biz_opps_code,
  COUNTIF(T.fed_biz_opps_code IS NULL AND S.fed_biz_opps_code IS NOT NULL) AS would_fill_fed_biz_opps_code
FROM awards T
LEFT JOIN competition_src S ON T.txn_id = S.txn_id
WHERE T.fiscal_year = @fiscal_year;

-- §C  APPLY — only with --parameter=apply:BOOL:true. NULL → value only, one partition, one transaction.
IF @apply THEN
  BEGIN TRANSACTION;

  UPDATE awards T
  SET
    extent_competed_code                      = IF(T.extent_competed_code IS NULL, S.extent_competed_code, T.extent_competed_code),
    extent_competed                           = IF(T.extent_competed IS NULL, S.extent_competed, T.extent_competed),
    solicitation_procedures_code              = IF(T.solicitation_procedures_code IS NULL, S.solicitation_procedures_code, T.solicitation_procedures_code),
    number_of_offers_received                 = IF(T.number_of_offers_received IS NULL, S.number_of_offers_received, T.number_of_offers_received),
    fair_opportunity_limited_sources_code     = IF(T.fair_opportunity_limited_sources_code IS NULL, S.fair_opportunity_limited_sources_code, T.fair_opportunity_limited_sources_code),
    fair_opportunity_limited_sources          = IF(T.fair_opportunity_limited_sources IS NULL, S.fair_opportunity_limited_sources, T.fair_opportunity_limited_sources),
    other_than_full_and_open_competition_code = IF(T.other_than_full_and_open_competition_code IS NULL, S.other_than_full_and_open_competition_code, T.other_than_full_and_open_competition_code),
    type_of_set_aside_code                    = IF(T.type_of_set_aside_code IS NULL, S.type_of_set_aside_code, T.type_of_set_aside_code),
    fed_biz_opps_code                         = IF(T.fed_biz_opps_code IS NULL, S.fed_biz_opps_code, T.fed_biz_opps_code)
  FROM competition_src S
  WHERE T.txn_id = S.txn_id
    AND T.fiscal_year = @fiscal_year
    AND (
         (T.extent_competed_code IS NULL AND S.extent_competed_code IS NOT NULL)
      OR (T.extent_competed IS NULL AND S.extent_competed IS NOT NULL)
      OR (T.solicitation_procedures_code IS NULL AND S.solicitation_procedures_code IS NOT NULL)
      OR (T.number_of_offers_received IS NULL AND S.number_of_offers_received IS NOT NULL)
      OR (T.fair_opportunity_limited_sources_code IS NULL AND S.fair_opportunity_limited_sources_code IS NOT NULL)
      OR (T.fair_opportunity_limited_sources IS NULL AND S.fair_opportunity_limited_sources IS NOT NULL)
      OR (T.other_than_full_and_open_competition_code IS NULL AND S.other_than_full_and_open_competition_code IS NOT NULL)
      OR (T.type_of_set_aside_code IS NULL AND S.type_of_set_aside_code IS NOT NULL)
      OR (T.fed_biz_opps_code IS NULL AND S.fed_biz_opps_code IS NOT NULL)
    );

  -- Nothing fillable may remain in the partition (proves the UPDATE reached every matched row).
  ASSERT (
    SELECT COUNTIF(
         (T.extent_competed_code IS NULL AND S.extent_competed_code IS NOT NULL)
      OR (T.extent_competed IS NULL AND S.extent_competed IS NOT NULL)
      OR (T.solicitation_procedures_code IS NULL AND S.solicitation_procedures_code IS NOT NULL)
      OR (T.number_of_offers_received IS NULL AND S.number_of_offers_received IS NOT NULL)
      OR (T.fair_opportunity_limited_sources_code IS NULL AND S.fair_opportunity_limited_sources_code IS NOT NULL)
      OR (T.fair_opportunity_limited_sources IS NULL AND S.fair_opportunity_limited_sources IS NOT NULL)
      OR (T.other_than_full_and_open_competition_code IS NULL AND S.other_than_full_and_open_competition_code IS NOT NULL)
      OR (T.type_of_set_aside_code IS NULL AND S.type_of_set_aside_code IS NOT NULL)
      OR (T.fed_biz_opps_code IS NULL AND S.fed_biz_opps_code IS NOT NULL))
    FROM awards T JOIN competition_src S ON T.txn_id = S.txn_id
    WHERE T.fiscal_year = @fiscal_year
  ) = 0 AS 'competition backfill left fillable rows in the partition — rolled back';

  COMMIT TRANSACTION;
END IF;

-- §D  ALL-FY fill-rate PREVIEW (read-only; run STANDALONE, not as part of this script — it reads
--     every partition and the whole archive). Uncomment into its own job, dry-run it first.
-- WITH S AS (
--   SELECT CAST(contract_transaction_unique_key AS STRING) AS txn_id,
--     CAST(NULLIF(extent_competed_code, '') AS STRING) AS extent_competed_code,
--     CAST(NULLIF(solicitation_procedures_code, '') AS STRING) AS solicitation_procedures_code,
--     SAFE_CAST(NULLIF(number_of_offers_received, '') AS INT64) AS number_of_offers_received,
--     CAST(NULLIF(fair_opportunity_limited_sources_code, '') AS STRING) AS fair_opportunity_limited_sources_code,
--     CAST(NULLIF(other_than_full_and_open_competition_code, '') AS STRING) AS other_than_full_and_open_competition_code,
--     CAST(NULLIF(type_of_set_aside_code, '') AS STRING) AS type_of_set_aside_code,
--     CAST(NULLIF(fed_biz_opps_code, '') AS STRING) AS fed_biz_opps_code
--   FROM `market-assasin.usaspending.awards_raw`
--   WHERE IFNULL(contract_transaction_unique_key, '') != ''
--   QUALIFY ROW_NUMBER() OVER (PARTITION BY contract_transaction_unique_key ORDER BY last_modified_date DESC) = 1
-- )
-- SELECT T.fiscal_year, COUNT(*) AS rows_in_awards, COUNTIF(S.txn_id IS NOT NULL) AS matched_in_raw,
--   ROUND(SAFE_DIVIDE(COUNTIF(S.extent_competed_code IS NOT NULL), COUNT(*)), 4) AS fill_extent_competed_code,
--   ROUND(SAFE_DIVIDE(COUNTIF(S.solicitation_procedures_code IS NOT NULL), COUNT(*)), 4) AS fill_solicitation_procedures_code,
--   ROUND(SAFE_DIVIDE(COUNTIF(S.number_of_offers_received IS NOT NULL), COUNT(*)), 4) AS fill_number_of_offers_received,
--   ROUND(SAFE_DIVIDE(COUNTIF(S.fair_opportunity_limited_sources_code IS NOT NULL), COUNT(*)), 4) AS fill_fair_opportunity_code,
--   ROUND(SAFE_DIVIDE(COUNTIF(S.other_than_full_and_open_competition_code IS NOT NULL), COUNT(*)), 4) AS fill_other_than_full_and_open_code,
--   ROUND(SAFE_DIVIDE(COUNTIF(S.type_of_set_aside_code IS NOT NULL), COUNT(*)), 4) AS fill_type_of_set_aside_code,
--   ROUND(SAFE_DIVIDE(COUNTIF(S.fed_biz_opps_code IS NOT NULL), COUNT(*)), 4) AS fill_fed_biz_opps_code
-- FROM `market-assasin.usaspending.awards` T
-- LEFT JOIN S ON T.txn_id = S.txn_id
-- GROUP BY T.fiscal_year ORDER BY T.fiscal_year;
-- (The two description columns track their codes; they are omitted here to keep the preview narrow.)

-- §E  Standalone SELECTs to price with `bq query --dry_run` (reads only):
--   (1) source scan:
--   SELECT contract_transaction_unique_key, last_modified_date, extent_competed_code, extent_competed,
--     solicitation_procedures_code, number_of_offers_received, fair_opportunity_limited_sources_code,
--     fair_opportunity_limited_sources, other_than_full_and_open_competition_code, type_of_set_aside_code,
--     fed_biz_opps_code
--   FROM `market-assasin.usaspending.awards_raw`;
--   (2) target partition (every column, as the UPDATE is billed):
--   SELECT * FROM `market-assasin.usaspending.awards` WHERE fiscal_year = 2024;
