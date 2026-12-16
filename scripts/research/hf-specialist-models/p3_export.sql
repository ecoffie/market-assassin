-- P3 Self-Supervised NAICS/PSC Auditor: read-only BigQuery export (FY2018-FY2025, award grain).
-- Approved by Eric (2026-12-15 22:34Z): ONE read-only BigQuery export, <= 100 GB dry-run guardrail.
-- Save output OUTSIDE the repo folder (e.g. ~/benchmark-runs/p3-awards-fy18-25/). Never commit raw rows.
--
-- Grain: one row per contract award (dedupe txn_id, then take each award's earliest action_date transaction,
-- matching scripts/record-errors-eval/cooccur/pair-counts.sql).
-- Window: FY2018-FY2025 strictly (FY2026 is excluded so every FY2026 eval set stays unseen).
-- Contracts only: STARTS_WITH(award_id, 'CONT_').
-- Columns: award_id, fiscal_year, description, naics_code, naics_description, psc_code, psc_description,
-- awarding_office ONLY (no recipient names, no people, no UEIs).

WITH txns AS (
  SELECT
    txn_id,
    award_id,
    fiscal_year,
    action_date,
    TRIM(description) AS description,
    TRIM(naics_code) AS naics_code,
    TRIM(naics_description) AS naics_description,
    UPPER(TRIM(psc_code)) AS psc_code,
    TRIM(psc_description) AS psc_description,
    TRIM(awarding_office) AS awarding_office
  FROM `market-assasin.usaspending.awards`
  WHERE fiscal_year BETWEEN 2018 AND 2025
    AND STARTS_WITH(award_id, 'CONT_')
    AND description IS NOT NULL AND TRIM(description) != ''
    AND (
      (naics_code IS NOT NULL AND TRIM(naics_code) != '')
      OR (psc_code IS NOT NULL AND TRIM(psc_code) != '')
    )
  QUALIFY ROW_NUMBER() OVER (PARTITION BY txn_id) = 1
),
awards AS (
  SELECT
    award_id,
    ARRAY_AGG(
      STRUCT(
        fiscal_year,
        description,
        naics_code,
        naics_description,
        psc_code,
        psc_description,
        awarding_office
      )
      ORDER BY action_date ASC, txn_id ASC
      LIMIT 1
    )[OFFSET(0)] AS base
  FROM txns
  GROUP BY award_id
)
SELECT
  award_id,
  base.fiscal_year AS fiscal_year,
  base.description AS description,
  base.naics_code AS naics_code,
  base.naics_description AS naics_description,
  base.psc_code AS psc_code,
  base.psc_description AS psc_description,
  base.awarding_office AS awarding_office
FROM awards
