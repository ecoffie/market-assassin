-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 05: READ-ONLY verification after 01 (DDL) and 02 (backfill)          (safe to run any time)
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- Dry-run each block first (`bq query --dry_run`). All are reads. A fill rate is a measurement of
-- the loaded table, never a projection. NULL = not loaded / not reported, never zero.

-- (a) Schema: exactly the 5 columns with the right types (expect 5 rows).
SELECT column_name, data_type, is_nullable
FROM `market-assasin.usaspending.INFORMATION_SCHEMA.COLUMNS`
WHERE table_name = 'awards'
  AND column_name IN ('base_and_all_options_value', 'pop_potential_end_date',
    'recipient_congressional_district', 'federal_accounts_funding_this_award',
    'treasury_accounts_funding_this_award')
ORDER BY ordinal_position;
-- and: npm run verify:oracles -- --only awards-schema   (award_terms=present, no problems)

-- (b) Fill rate per column, per fiscal_year.
SELECT
  fiscal_year,
  COUNT(*) AS txn_rows,
  ROUND(SAFE_DIVIDE(COUNTIF(base_and_all_options_value IS NOT NULL), COUNT(*)), 4) AS fill_base_and_all_options_value,
  ROUND(SAFE_DIVIDE(COUNTIF(pop_potential_end_date IS NOT NULL), COUNT(*)), 4) AS fill_pop_potential_end_date,
  ROUND(SAFE_DIVIDE(COUNTIF(recipient_congressional_district IS NOT NULL), COUNT(*)), 4) AS fill_recipient_congressional_district,
  ROUND(SAFE_DIVIDE(COUNTIF(federal_accounts_funding_this_award IS NOT NULL), COUNT(*)), 4) AS fill_federal_accounts,
  ROUND(SAFE_DIVIDE(COUNTIF(treasury_accounts_funding_this_award IS NOT NULL), COUNT(*)), 4) AS fill_treasury_accounts
FROM `market-assasin.usaspending.awards`
GROUP BY fiscal_year
ORDER BY fiscal_year;

-- (c) Awards whose summed ceiling is trusted (every action has a delta) vs unknown, per FY.
--     Unknown awards read NULL ceiling in awardCeilingSql(true). They are reported, never 0.
SELECT fiscal_year,
  COUNTIF(missing = 0) AS awards_ceiling_known,
  COUNTIF(missing > 0) AS awards_ceiling_unknown
FROM (
  SELECT award_id, MIN(fiscal_year) AS fiscal_year, COUNTIF(base_and_all_options_value IS NULL) AS missing
  FROM `market-assasin.usaspending.awards`
  GROUP BY award_id
)
GROUP BY fiscal_year ORDER BY fiscal_year;

-- (d) Spot check: the Halvik award that exposed the stale ceiling
--     (tasks/diligence-register-halvik-scorecard-2026-10-07.md: snapshot $76.2M vs live $93.4M).
--     Expect the summed ceiling to equal the live award API's base_and_all_options.
SELECT award_id,
  IF(COUNTIF(base_and_all_options_value IS NULL) = 0, SUM(base_and_all_options_value), NULL) AS summed_ceiling,
  ARRAY_AGG(potential_award_value IGNORE NULLS ORDER BY action_date DESC, mod_number DESC LIMIT 1)[SAFE_OFFSET(0)] AS old_snapshot,
  MAX(pop_potential_end_date) AS max_potential_end_date,
  COUNT(*) AS actions
FROM `market-assasin.usaspending.awards`
WHERE UPPER(TRIM(piid)) = 'H9240421F0077'
GROUP BY award_id;
