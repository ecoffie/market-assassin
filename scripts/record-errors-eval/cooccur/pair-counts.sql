-- PARKED sizing option (not built): NAICS↔PSC co-occurrence for wrong-code checks with no telltale word.
-- Read-only. Run by an executor with BigQuery access; nothing reads the output in production.
--
--   bq query --use_legacy_sql=false --format=csv --max_rows=2000000 < scripts/record-errors-eval/cooccur/pair-counts.sql \
--     > scripts/record-errors-eval/out/pair-counts.csv
--
-- Grain: one row per AWARD (the table is transaction grain: dedupe txn_id, then take each award's base-transaction codes).
-- Window: FY2021–FY2025 only, so every FY2026 eval set (held-out, T3, fresh, fresh v3) stays unseen by the table.
-- Contracts only (CONT_AWD_ / CONT_IDV_).
-- Before running: check bytes with --dry_run; this scans naics_code, psc_code, award_id, txn_id, action_date, fiscal_year only.
WITH txns AS (
  SELECT award_id, naics_code, psc_code, action_date
  FROM `market-assasin.usaspending.awards`
  WHERE fiscal_year BETWEEN 2021 AND 2025
    AND STARTS_WITH(award_id, 'CONT_')
    AND naics_code IS NOT NULL AND TRIM(naics_code) != ''
    AND psc_code IS NOT NULL AND TRIM(psc_code) != ''
  QUALIFY ROW_NUMBER() OVER (PARTITION BY txn_id) = 1
),
awards AS (
  SELECT award_id,
    ARRAY_AGG(STRUCT(naics_code, psc_code) ORDER BY action_date ASC LIMIT 1)[OFFSET(0)] AS c
  FROM txns
  GROUP BY award_id
)
SELECT TRIM(c.naics_code) AS naics, UPPER(TRIM(c.psc_code)) AS psc, COUNT(*) AS awards
FROM awards
GROUP BY naics, psc
ORDER BY awards DESC
