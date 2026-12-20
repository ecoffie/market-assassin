-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 03 — BUILD the district rollups (derived, replaceable)   ⛔ NOT EXECUTED
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- Rebuilds district_annual and district_top from `awards` LEFT JOIN `award_district_facts`. Both
-- are derived tables: CREATE OR REPLACE, no other table touched, safe to re-run. Statements are
-- asserted equal to buildDistrictAnnualSql() / buildDistrictTopSql() by facts-sql.unit.test.ts.
-- Re-run after each weekly ingest (or at least after each backfill) so the profile is current;
-- scheduling it is a follow-up decision, see README.md.
--
-- Cost: two bulk statements, each scanning the `awards` columns used here (FY2015+) and
-- `award_district_facts` (check with --dry_run first). States come from `awards`
-- (pop_state / recipient_state), the same columns every other awards rollup uses.
-- Run (ONLY after Eric approves):
--   bq --project_id=market-assasin query --nouse_legacy_sql --dataset_id=market-assasin:usaspending < tasks/district-profile/03-build-rollups.sql

CREATE OR REPLACE TABLE `district_annual`
CLUSTER BY state, district, side, basis AS
WITH base AS (
    SELECT
      a.fiscal_year, a.award_id, a.obligation_amount,
      a.awarding_agency, a.awarding_sub_agency,
      COALESCE(a.parent_uei, a.recipient_uei) AS recipient_key,
      COALESCE(a.parent_name, a.recipient_name) AS recipient_label,
      a.naics_code, a.naics_description, a.set_aside,
      f.txn_id AS facts_txn_id, f.co_business_size_code, f.c8a_participant, f.minority_owned,
      f.black_american_owned, f.woman_owned, f.sdvosb, f.hubzone,
      g.side, g.basis, g.state, g.district
    FROM `awards` a
    LEFT JOIN `award_district_facts` f
      ON f.txn_id = a.txn_id
    CROSS JOIN UNNEST([
      STRUCT('pop' AS side, 'current' AS basis, a.pop_state AS state, CASE WHEN f.txn_id IS NULL THEN '__NOT_LOADED__' ELSE COALESCE(f.pop_cd_current, '__NOT_REPORTED__') END AS district),
      STRUCT('pop', 'original', a.pop_state, CASE WHEN f.txn_id IS NULL THEN '__NOT_LOADED__' ELSE COALESCE(f.pop_cd_original, '__NOT_REPORTED__') END),
      STRUCT('recipient', 'current', a.recipient_state, CASE WHEN f.txn_id IS NULL THEN '__NOT_LOADED__' ELSE COALESCE(f.recipient_cd_current, '__NOT_REPORTED__') END),
      STRUCT('recipient', 'original', a.recipient_state, CASE WHEN f.txn_id IS NULL THEN '__NOT_LOADED__' ELSE COALESCE(f.recipient_cd_original, '__NOT_REPORTED__') END)
    ]) g
    WHERE a.fiscal_year >= 2015
  )
SELECT
      side, basis, state, district, fiscal_year,
      SUM(obligation_amount) AS obligations,
      COUNT(*) AS txn_count,
      COUNT(DISTINCT award_id) AS award_count,
      SUM(IF(co_business_size_code = 'S', obligation_amount, 0)) AS small_business_obl,
      SUM(IF(co_business_size_code IN ('S', 'O'), obligation_amount, 0)) AS small_business_known_obl,
      SUM(IF(c8a_participant, obligation_amount, 0)) AS c8a_obl,
      SUM(IF(c8a_participant IS NOT NULL, obligation_amount, 0)) AS c8a_known_obl,
      SUM(IF(minority_owned, obligation_amount, 0)) AS minority_owned_obl,
      SUM(IF(minority_owned IS NOT NULL, obligation_amount, 0)) AS minority_owned_known_obl,
      SUM(IF(black_american_owned, obligation_amount, 0)) AS black_american_owned_obl,
      SUM(IF(black_american_owned IS NOT NULL, obligation_amount, 0)) AS black_american_owned_known_obl,
      SUM(IF(woman_owned, obligation_amount, 0)) AS woman_owned_obl,
      SUM(IF(woman_owned IS NOT NULL, obligation_amount, 0)) AS woman_owned_known_obl,
      SUM(IF(sdvosb, obligation_amount, 0)) AS sdvosb_obl,
      SUM(IF(sdvosb IS NOT NULL, obligation_amount, 0)) AS sdvosb_known_obl,
      SUM(IF(hubzone, obligation_amount, 0)) AS hubzone_obl,
      SUM(IF(hubzone IS NOT NULL, obligation_amount, 0)) AS hubzone_known_obl,
      CURRENT_TIMESTAMP() AS built_at
FROM base
WHERE state IS NOT NULL
GROUP BY side, basis, state, district, fiscal_year;

CREATE OR REPLACE TABLE `district_top`
CLUSTER BY state, district, side, basis AS
WITH base AS (
    SELECT
      a.fiscal_year, a.award_id, a.obligation_amount,
      a.awarding_agency, a.awarding_sub_agency,
      COALESCE(a.parent_uei, a.recipient_uei) AS recipient_key,
      COALESCE(a.parent_name, a.recipient_name) AS recipient_label,
      a.naics_code, a.naics_description, a.set_aside,
      f.txn_id AS facts_txn_id, f.co_business_size_code, f.c8a_participant, f.minority_owned,
      f.black_american_owned, f.woman_owned, f.sdvosb, f.hubzone,
      g.side, g.basis, g.state, g.district
    FROM `awards` a
    LEFT JOIN `award_district_facts` f
      ON f.txn_id = a.txn_id
    CROSS JOIN UNNEST([
      STRUCT('pop' AS side, 'current' AS basis, a.pop_state AS state, CASE WHEN f.txn_id IS NULL THEN '__NOT_LOADED__' ELSE COALESCE(f.pop_cd_current, '__NOT_REPORTED__') END AS district),
      STRUCT('pop', 'original', a.pop_state, CASE WHEN f.txn_id IS NULL THEN '__NOT_LOADED__' ELSE COALESCE(f.pop_cd_original, '__NOT_REPORTED__') END),
      STRUCT('recipient', 'current', a.recipient_state, CASE WHEN f.txn_id IS NULL THEN '__NOT_LOADED__' ELSE COALESCE(f.recipient_cd_current, '__NOT_REPORTED__') END),
      STRUCT('recipient', 'original', a.recipient_state, CASE WHEN f.txn_id IS NULL THEN '__NOT_LOADED__' ELSE COALESCE(f.recipient_cd_original, '__NOT_REPORTED__') END)
    ]) g
    WHERE a.fiscal_year >= 2015
  ),
dims AS (
  SELECT side, basis, state, district, fiscal_year, d.dim, d.key, d.label, obligation_amount, award_id
  FROM base
  CROSS JOIN UNNEST([
    STRUCT('agency' AS dim, awarding_agency AS key, awarding_agency AS label),
    STRUCT('sub_agency', awarding_sub_agency, awarding_sub_agency),
    STRUCT('recipient', recipient_key, recipient_label),
    STRUCT('naics', naics_code, naics_description),
    STRUCT('set_aside', set_aside, set_aside)
  ]) d
  WHERE state IS NOT NULL AND district NOT IN ('__NOT_LOADED__', '__NOT_REPORTED__') AND d.key IS NOT NULL
),
agg AS (
  SELECT side, basis, state, district, fiscal_year, dim, key,
    ARRAY_AGG(label IGNORE NULLS ORDER BY obligation_amount DESC LIMIT 1)[SAFE_OFFSET(0)] AS label,
    SUM(obligation_amount) AS obligations,
    COUNT(DISTINCT award_id) AS award_count
  FROM dims
  GROUP BY side, basis, state, district, fiscal_year, dim, key
)
SELECT side, basis, state, district, fiscal_year, dim, key, label, obligations, award_count,
  CURRENT_TIMESTAMP() AS built_at
FROM agg
QUALIFY ROW_NUMBER() OVER (
  PARTITION BY side, basis, state, district, fiscal_year, dim ORDER BY obligations DESC, key
) <= 200;
