-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 05 — VERIFY (read-only)   ⛔ NOT EXECUTED
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- Run after 01, each 02 year, and 03. Every query is a SELECT.

-- (a) facts coverage per fiscal year: awards rows with and without a facts row, and fill rates.
SELECT a.fiscal_year,
  COUNT(*) AS awards_rows,
  COUNTIF(f.txn_id IS NULL) AS not_loaded,
  ROUND(SAFE_DIVIDE(COUNTIF(f.pop_cd_current IS NOT NULL), COUNTIF(f.txn_id IS NOT NULL)), 4) AS pop_cd_current_fill,
  ROUND(SAFE_DIVIDE(COUNTIF(f.recipient_cd_current IS NOT NULL), COUNTIF(f.txn_id IS NOT NULL)), 4) AS recipient_cd_current_fill,
  ROUND(SAFE_DIVIDE(COUNTIF(f.co_business_size_code IS NOT NULL), COUNTIF(f.txn_id IS NOT NULL)), 4) AS size_fill,
  ROUND(SAFE_DIVIDE(COUNTIF(f.c8a_participant IS NOT NULL), COUNTIF(f.txn_id IS NOT NULL)), 4) AS c8a_fill,
  ROUND(SAFE_DIVIDE(COUNTIF(f.black_american_owned IS NOT NULL), COUNTIF(f.txn_id IS NOT NULL)), 4) AS black_owned_fill
FROM awards a LEFT JOIN award_district_facts f ON f.txn_id = a.txn_id
WHERE a.fiscal_year BETWEEN 2021 AND 2025
GROUP BY a.fiscal_year ORDER BY a.fiscal_year;

-- (b) no duplicate keys (expect 0).
SELECT COUNT(*) - COUNT(DISTINCT txn_id) AS duplicate_txn_ids FROM award_district_facts;

-- (c) district values are only two digits, all four columns (expect 0 rows).
SELECT col, value, COUNT(*) AS n
FROM award_district_facts,
  UNNEST([STRUCT('pop_cd_current' AS col, pop_cd_current AS value),
          STRUCT('pop_cd_original', pop_cd_original),
          STRUCT('recipient_cd_current', recipient_cd_current),
          STRUCT('recipient_cd_original', recipient_cd_original)])
WHERE value IS NOT NULL AND NOT REGEXP_CONTAINS(value, r'^[0-9]{2}$')
GROUP BY 1, 2;

-- (d) rollups reconcile with the state total (expect 0 rows): for each side/basis/state/year the
--     districts plus the two sentinels sum to the awards total for that state.
WITH r AS (
  SELECT side, basis, state, fiscal_year, ROUND(SUM(obligations), 0) AS rollup_total
  FROM district_annual WHERE fiscal_year BETWEEN 2021 AND 2025 GROUP BY 1, 2, 3, 4
), a AS (
  SELECT 'pop' AS side, pop_state AS state, fiscal_year, ROUND(SUM(obligation_amount), 0) AS awards_total
  FROM awards WHERE fiscal_year BETWEEN 2021 AND 2025 AND pop_state IS NOT NULL GROUP BY 1, 2, 3
  UNION ALL
  SELECT 'recipient', recipient_state, fiscal_year, ROUND(SUM(obligation_amount), 0)
  FROM awards WHERE fiscal_year BETWEEN 2021 AND 2025 AND recipient_state IS NOT NULL GROUP BY 1, 2, 3
)
SELECT r.*, a.awards_total FROM r JOIN a USING (side, state, fiscal_year)
WHERE ABS(r.rollup_total - a.awards_total) > 1;

-- (e) spot check against the live filter (Codex, 2026-12-20, PR #3529): NC-06 current, place of
--     performance, FY2025. The live API's top-50 had 42 rows whose reported (original) district was
--     06 and 8 that were not. Expect a non-zero total here and the original-basis total to differ.
SELECT basis, district, ROUND(SUM(obligations), 2) AS obligations, SUM(txn_count) AS txns
FROM district_annual
WHERE side = 'pop' AND state = 'NC' AND district = '06' AND fiscal_year = 2025
GROUP BY 1, 2;
