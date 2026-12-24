-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 02: BACKFILL the 5 award-terms columns on EXISTING rows from awards_raw   ⛔ NOT EXECUTED
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- What it writes: ONLY the 5 award-terms columns, ONLY NULL → value, ONLY on rows of ONE
-- fiscal_year partition per run (@fiscal_year), matched on txn_id = contract_transaction_unique_key.
-- It inserts and deletes nothing. A value the weekly MERGE already wrote is never overwritten. An
-- empty source field stays NULL (unknown), never 0 and never ''.
--
-- RE-RUNNABLE: a second run for the same @fiscal_year updates 0 rows. The UPDATE runs in a
-- transaction that ASSERTs afterwards that nothing fillable is left; on failure it rolls back.
--
-- ⚠️ PRECONDITION: awards_raw MUST EXIST AND BE CURRENT. build-derived.sql DROPS awards_raw as its
-- last step, so normally it does not exist. Recreate it ONLY with
-- scripts/usaspending-ingest/load-to-bq.sh, NEVER with build-derived.sql. Loading awards_raw is a
-- ~137 GB production write that needs Eric's approval (README.md step 3). If awards_raw is missing,
-- the first statement fails before anything is written. The competition backfill has the same
-- precondition, so one awards_raw load can serve both.
--
-- REACH: only transactions in the archive cut. Rows MERGEd after the cut are filled by the weekly
-- MERGE once 01 has landed. Rows in neither stay NULL (not loaded) and are counted by the dry run
-- (`unmatched_rows`).
--
-- Projections are byte-equal to awards-schema.ts awardTermsSelectExpr() (parity test).
-- Tables are UNQUALIFIED and resolve through the job's DEFAULT DATASET.
--
-- ── How to run (ONLY after Eric approves) ────────────────────────────────────────────────────
-- DRY RUN (reads only; the UPDATE is skipped because apply=false):
--   bq --project_id=market-assasin query --nouse_legacy_sql --dataset_id=market-assasin:usaspending \
--     --parameter=fiscal_year:INT64:2024 --parameter=apply:BOOL:false < tasks/award-terms-fields/02-backfill-from-raw.sql
-- APPLY (one FY per run; review that FY's dry run first): the same command with apply:BOOL:true.
-- Price it first with the standalone SELECTs in §D (`bq query --dry_run`). A multi-statement
-- dry run does not reliably price every statement.

ASSERT @fiscal_year BETWEEN 2015 AND 2030
  AS '@fiscal_year must be one awards partition (2015..2030)';

-- §A  Source: one row per transaction key (latest archive version), keys in the target partition.
CREATE TEMP TABLE award_terms_src AS
SELECT
  CAST(contract_transaction_unique_key AS STRING) AS txn_id,
  SAFE_CAST(NULLIF(base_and_all_options_value, '') AS FLOAT64) AS base_and_all_options_value,
  SAFE_CAST(NULLIF(period_of_performance_potential_end_date, '') AS DATE) AS pop_potential_end_date,
  CAST(NULLIF(recipient_congressional_district, '') AS STRING) AS recipient_congressional_district,
  CAST(NULLIF(federal_accounts_funding_this_award, '') AS STRING) AS federal_accounts_funding_this_award,
  CAST(NULLIF(treasury_accounts_funding_this_award, '') AS STRING) AS treasury_accounts_funding_this_award
FROM awards_raw
WHERE IFNULL(contract_transaction_unique_key, '') != ''
  AND contract_transaction_unique_key IN (SELECT txn_id FROM awards WHERE fiscal_year = @fiscal_year)
QUALIFY ROW_NUMBER() OVER (PARTITION BY contract_transaction_unique_key ORDER BY last_modified_date DESC) = 1;

-- §B  DRY RUN counts (always runs). rows_that_would_change == the UPDATE's row count in §C.
SELECT
  @fiscal_year AS fiscal_year,
  COUNT(*) AS target_rows,
  COUNTIF(S.txn_id IS NOT NULL) AS matched_rows,
  COUNTIF(S.txn_id IS NULL) AS unmatched_rows,
  COUNTIF(
       (T.base_and_all_options_value IS NULL AND S.base_and_all_options_value IS NOT NULL)
    OR (T.pop_potential_end_date IS NULL AND S.pop_potential_end_date IS NOT NULL)
    OR (T.recipient_congressional_district IS NULL AND S.recipient_congressional_district IS NOT NULL)
    OR (T.federal_accounts_funding_this_award IS NULL AND S.federal_accounts_funding_this_award IS NOT NULL)
    OR (T.treasury_accounts_funding_this_award IS NULL AND S.treasury_accounts_funding_this_award IS NOT NULL)
  ) AS rows_that_would_change,
  COUNTIF(T.base_and_all_options_value IS NULL AND S.base_and_all_options_value IS NOT NULL) AS would_fill_base_and_all_options_value,
  COUNTIF(T.pop_potential_end_date IS NULL AND S.pop_potential_end_date IS NOT NULL) AS would_fill_pop_potential_end_date,
  COUNTIF(T.recipient_congressional_district IS NULL AND S.recipient_congressional_district IS NOT NULL) AS would_fill_recipient_congressional_district,
  COUNTIF(T.federal_accounts_funding_this_award IS NULL AND S.federal_accounts_funding_this_award IS NOT NULL) AS would_fill_federal_accounts,
  COUNTIF(T.treasury_accounts_funding_this_award IS NULL AND S.treasury_accounts_funding_this_award IS NOT NULL) AS would_fill_treasury_accounts,
  -- An award's summed ceiling is only trusted when EVERY action carries a value (awardCeilingSql).
  COUNTIF(S.txn_id IS NOT NULL AND S.base_and_all_options_value IS NULL) AS matched_but_no_ceiling_delta
FROM awards T
LEFT JOIN award_terms_src S ON T.txn_id = S.txn_id
WHERE T.fiscal_year = @fiscal_year;

-- §C  APPLY, only with --parameter=apply:BOOL:true. NULL → value only, one partition, one transaction.
IF @apply THEN
  BEGIN TRANSACTION;

  UPDATE awards T
  SET
    base_and_all_options_value           = IF(T.base_and_all_options_value IS NULL, S.base_and_all_options_value, T.base_and_all_options_value),
    pop_potential_end_date               = IF(T.pop_potential_end_date IS NULL, S.pop_potential_end_date, T.pop_potential_end_date),
    recipient_congressional_district     = IF(T.recipient_congressional_district IS NULL, S.recipient_congressional_district, T.recipient_congressional_district),
    federal_accounts_funding_this_award  = IF(T.federal_accounts_funding_this_award IS NULL, S.federal_accounts_funding_this_award, T.federal_accounts_funding_this_award),
    treasury_accounts_funding_this_award = IF(T.treasury_accounts_funding_this_award IS NULL, S.treasury_accounts_funding_this_award, T.treasury_accounts_funding_this_award)
  FROM award_terms_src S
  WHERE T.txn_id = S.txn_id
    AND T.fiscal_year = @fiscal_year
    AND (
         (T.base_and_all_options_value IS NULL AND S.base_and_all_options_value IS NOT NULL)
      OR (T.pop_potential_end_date IS NULL AND S.pop_potential_end_date IS NOT NULL)
      OR (T.recipient_congressional_district IS NULL AND S.recipient_congressional_district IS NOT NULL)
      OR (T.federal_accounts_funding_this_award IS NULL AND S.federal_accounts_funding_this_award IS NOT NULL)
      OR (T.treasury_accounts_funding_this_award IS NULL AND S.treasury_accounts_funding_this_award IS NOT NULL)
    );

  ASSERT (
    SELECT COUNTIF(
         (T.base_and_all_options_value IS NULL AND S.base_and_all_options_value IS NOT NULL)
      OR (T.pop_potential_end_date IS NULL AND S.pop_potential_end_date IS NOT NULL)
      OR (T.recipient_congressional_district IS NULL AND S.recipient_congressional_district IS NOT NULL)
      OR (T.federal_accounts_funding_this_award IS NULL AND S.federal_accounts_funding_this_award IS NOT NULL)
      OR (T.treasury_accounts_funding_this_award IS NULL AND S.treasury_accounts_funding_this_award IS NOT NULL))
    FROM awards T JOIN award_terms_src S ON T.txn_id = S.txn_id
    WHERE T.fiscal_year = @fiscal_year
  ) = 0 AS 'award-terms backfill left fillable rows in the partition, rolled back';

  COMMIT TRANSACTION;
END IF;

-- §D  Standalone SELECTs to price with `bq query --dry_run` (reads only):
--   (1) source scan (awards_raw is not partitioned, so this is the whole archive, once per run):
--   SELECT contract_transaction_unique_key, last_modified_date, base_and_all_options_value,
--     period_of_performance_potential_end_date, recipient_congressional_district,
--     federal_accounts_funding_this_award, treasury_accounts_funding_this_award
--   FROM `market-assasin.usaspending.awards_raw`;
--   (2) target partition (an UPDATE is billed for every column of the partitions it modifies):
--   SELECT * FROM `market-assasin.usaspending.awards` WHERE fiscal_year = 2024;
