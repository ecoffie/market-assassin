-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 05 — READ-ONLY verification after 01 (DDL) and 02 (backfill)           (safe to run any time)
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- Dry-run each block first (`bq query --dry_run`). All are reads. Report what they return; a fill
-- rate is a measurement of the loaded table, never a projection.

-- (a) Schema: exactly the 9 columns, the right types (expect 9 rows; number_of_offers_received INT64).
SELECT column_name, data_type, is_nullable
FROM `market-assasin.usaspending.INFORMATION_SCHEMA.COLUMNS`
WHERE table_name = 'awards'
  AND column_name IN ('extent_competed_code', 'extent_competed', 'solicitation_procedures_code',
    'number_of_offers_received', 'fair_opportunity_limited_sources_code', 'fair_opportunity_limited_sources',
    'other_than_full_and_open_competition_code', 'type_of_set_aside_code', 'fed_biz_opps_code')
ORDER BY ordinal_position;
-- and: npm run verify:oracles -- --only awards-schema   (competition=present, no problems)

-- (b) Fill rate per column, per fiscal_year. NULL = not loaded / not reported, so a low rate is a
--     coverage fact to report, not a zero. IDV rows legitimately leave some of these blank; split
--     contract vs IDV with award_id LIKE 'CONT_IDV_%' if the IDV columns are present.
SELECT
  fiscal_year,
  COUNT(*) AS txn_rows,
  ROUND(SAFE_DIVIDE(COUNTIF(extent_competed_code IS NOT NULL), COUNT(*)), 4) AS fill_extent_competed_code,
  ROUND(SAFE_DIVIDE(COUNTIF(extent_competed IS NOT NULL), COUNT(*)), 4) AS fill_extent_competed,
  ROUND(SAFE_DIVIDE(COUNTIF(solicitation_procedures_code IS NOT NULL), COUNT(*)), 4) AS fill_solicitation_procedures_code,
  ROUND(SAFE_DIVIDE(COUNTIF(number_of_offers_received IS NOT NULL), COUNT(*)), 4) AS fill_number_of_offers_received,
  ROUND(SAFE_DIVIDE(COUNTIF(fair_opportunity_limited_sources_code IS NOT NULL), COUNT(*)), 4) AS fill_fair_opportunity_limited_sources_code,
  ROUND(SAFE_DIVIDE(COUNTIF(fair_opportunity_limited_sources IS NOT NULL), COUNT(*)), 4) AS fill_fair_opportunity_limited_sources,
  ROUND(SAFE_DIVIDE(COUNTIF(other_than_full_and_open_competition_code IS NOT NULL), COUNT(*)), 4) AS fill_other_than_full_and_open_competition_code,
  ROUND(SAFE_DIVIDE(COUNTIF(type_of_set_aside_code IS NOT NULL), COUNT(*)), 4) AS fill_type_of_set_aside_code,
  ROUND(SAFE_DIVIDE(COUNTIF(fed_biz_opps_code IS NOT NULL), COUNT(*)), 4) AS fill_fed_biz_opps_code
FROM `market-assasin.usaspending.awards`
GROUP BY fiscal_year
ORDER BY fiscal_year;

-- (c) Invariants — every count must be 0. '' must never be stored (NULLIF); offers never negative.
SELECT
  COUNTIF(extent_competed_code = '' OR extent_competed = '' OR solicitation_procedures_code = ''
    OR fair_opportunity_limited_sources_code = '' OR fair_opportunity_limited_sources = ''
    OR other_than_full_and_open_competition_code = '' OR type_of_set_aside_code = ''
    OR fed_biz_opps_code = '') AS empty_strings_stored,
  COUNTIF(number_of_offers_received < 0) AS negative_offers,
  COUNTIF(extent_competed_code IS NULL AND extent_competed IS NOT NULL) AS description_without_code
FROM `market-assasin.usaspending.awards`
WHERE fiscal_year >= 2024;

-- (d) Code domains — REPORT values outside the documented lists (data dictionary, 2026-11-28).
--     Unexpected codes are a finding to investigate, not something to rewrite.
SELECT 'extent_competed_code' AS col, extent_competed_code AS code, COUNT(*) AS n
FROM `market-assasin.usaspending.awards` WHERE fiscal_year >= 2024 AND extent_competed_code IS NOT NULL
  AND extent_competed_code NOT IN ('A','B','C','D','E','F','G','CDO','NDO') GROUP BY 1, 2
UNION ALL
SELECT 'fed_biz_opps_code', fed_biz_opps_code, COUNT(*)
FROM `market-assasin.usaspending.awards` WHERE fiscal_year >= 2024 AND fed_biz_opps_code IS NOT NULL
  AND fed_biz_opps_code NOT IN ('Y','N','X') GROUP BY 1, 2
UNION ALL
SELECT 'solicitation_procedures_code', solicitation_procedures_code, COUNT(*)
FROM `market-assasin.usaspending.awards` WHERE fiscal_year >= 2024 AND solicitation_procedures_code IS NOT NULL
  AND solicitation_procedures_code NOT IN ('NP','SB','TS','SP1','AE','BR','AS','SSS','MAFO') GROUP BY 1, 2
UNION ALL
SELECT 'fair_opportunity_limited_sources_code', fair_opportunity_limited_sources_code, COUNT(*)
FROM `market-assasin.usaspending.awards` WHERE fiscal_year >= 2024 AND fair_opportunity_limited_sources_code IS NOT NULL
  AND fair_opportunity_limited_sources_code NOT IN ('URG','ONE','FOO','MG','OSA','FAIR','CSA','SS') GROUP BY 1, 2
ORDER BY col, n DESC;

-- (e) Spot-check transaction rows: 10 recent contract transactions carrying an offers count. Compare
--     each by hand with USASpending: GET https://api.usaspending.gov/api/v2/awards/<award_id>/
--     (latest_transaction_contract_data: extent_competed, number_of_offers_received,
--     solicitation_procedures, type_set_aside, …) — for the award's LATEST transaction only; older
--     transactions compare against /api/v2/transactions/ for that award.
SELECT txn_id, award_id, mod_number, action_date, extent_competed_code, extent_competed,
  solicitation_procedures_code, number_of_offers_received, fair_opportunity_limited_sources_code,
  other_than_full_and_open_competition_code, type_of_set_aside_code, set_aside, fed_biz_opps_code
FROM `market-assasin.usaspending.awards`
WHERE fiscal_year = 2026 AND number_of_offers_received IS NOT NULL
ORDER BY action_date DESC, txn_id
LIMIT 10;

-- (f) If awards_raw still exists (it is dropped by build-derived.sql): rows whose stored value
--     DISAGREES with the archive. Expect 0 for rows the backfill wrote; a non-zero count on rows
--     later re-written by the weekly MERGE means USASpending revised the transaction (report it).
-- SELECT T.fiscal_year, COUNT(*) AS disagreeing_rows
-- FROM `market-assasin.usaspending.awards` T
-- JOIN (
--   SELECT CAST(contract_transaction_unique_key AS STRING) AS txn_id,
--     SAFE_CAST(NULLIF(number_of_offers_received, '') AS INT64) AS number_of_offers_received,
--     CAST(NULLIF(extent_competed_code, '') AS STRING) AS extent_competed_code,
--     CAST(NULLIF(fed_biz_opps_code, '') AS STRING) AS fed_biz_opps_code
--   FROM `market-assasin.usaspending.awards_raw`
--   WHERE IFNULL(contract_transaction_unique_key, '') != ''
--   QUALIFY ROW_NUMBER() OVER (PARTITION BY contract_transaction_unique_key ORDER BY last_modified_date DESC) = 1
-- ) S ON T.txn_id = S.txn_id
-- WHERE T.number_of_offers_received IS DISTINCT FROM S.number_of_offers_received
--    OR T.extent_competed_code IS DISTINCT FROM S.extent_competed_code
--    OR T.fed_biz_opps_code IS DISTINCT FROM S.fed_biz_opps_code
-- GROUP BY 1 ORDER BY 1;
