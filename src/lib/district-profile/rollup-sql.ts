/**
 * Rollups the district profile reads at request time (a few MB per district, clustered), built
 * by ONE bulk job from `awards` LEFT JOIN `award_district_facts` (tasks/district-profile/03).
 *
 *   district_annual  one row per (side, basis, state, district, fiscal_year): obligations, counts,
 *                    and for each business-type fact the obligations where it is TRUE and the
 *                    obligations where it is KNOWN (TRUE or FALSE). A share is TRUE ÷ KNOWN, with
 *                    KNOWN ÷ total reported beside it. Unknown is never counted as "no".
 *   district_top     the top TOP_PER_YEAR agencies, sub-agencies, recipients (parent rollup),
 *                    NAICS codes and set-aside types per (side, basis, state, district, year).
 *
 * side   'pop'        place of performance (where the work is done)
 *        'recipient'  the contractor's address
 * basis  'current'    today's district boundaries, applied to every year (USAspending `_cd_current`)
 *        'original'   the district reported when the award was made (`_cd_original`)
 *
 * Two sentinel districts keep the state's whole total visible, so coverage is measurable:
 *   NOT_REPORTED  the facts row exists but carries no usable district
 *   NOT_LOADED    `awards` has the transaction but `award_district_facts` has no row for it yet
 * Their money is never assigned to a district.
 */

export const DISTRICT_ANNUAL_TABLE = 'district_annual';
export const DISTRICT_TOP_TABLE = 'district_top';
export const NOT_REPORTED = '__NOT_REPORTED__';
export const NOT_LOADED = '__NOT_LOADED__';
export const TOP_PER_YEAR = 200;

export const FLAG_MEASURES = [
  { key: 'small_business', when: "f.co_business_size_code = 'S'", known: "f.co_business_size_code IN ('S', 'O')" },
  { key: 'c8a', when: 'f.c8a_participant', known: 'f.c8a_participant IS NOT NULL' },
  { key: 'minority_owned', when: 'f.minority_owned', known: 'f.minority_owned IS NOT NULL' },
  { key: 'black_american_owned', when: 'f.black_american_owned', known: 'f.black_american_owned IS NOT NULL' },
  { key: 'woman_owned', when: 'f.woman_owned', known: 'f.woman_owned IS NOT NULL' },
  { key: 'sdvosb', when: 'f.sdvosb', known: 'f.sdvosb IS NOT NULL' },
  { key: 'hubzone', when: 'f.hubzone', known: 'f.hubzone IS NOT NULL' },
] as const;

export type FlagMeasure = (typeof FLAG_MEASURES)[number]['key'];

export const TOP_DIMENSIONS = ['agency', 'sub_agency', 'recipient', 'naics', 'set_aside'] as const;
export type TopDimension = (typeof TOP_DIMENSIONS)[number];

/** Columns of district_annual, in table order (the reader selects exactly these). */
export const DISTRICT_ANNUAL_COLUMNS = [
  'side', 'basis', 'state', 'district', 'fiscal_year',
  'obligations', 'txn_count', 'award_count',
  ...FLAG_MEASURES.flatMap((m) => [`${m.key}_obl`, `${m.key}_known_obl`]),
  'built_at',
] as const;

export const DISTRICT_TOP_COLUMNS = [
  'side', 'basis', 'state', 'district', 'fiscal_year', 'dim', 'key', 'label', 'obligations', 'award_count', 'built_at',
] as const;

function districtOf(col: string): string {
  return `CASE WHEN f.txn_id IS NULL THEN '${NOT_LOADED}' ELSE COALESCE(${col}, '${NOT_REPORTED}') END`;
}

/** The shared base: one row per (transaction × side × basis). */
function baseCte(input: { awardsFq: string; factsFq: string; fromFy: number }): string {
  return `base AS (
    SELECT
      a.fiscal_year, a.award_id, a.obligation_amount,
      a.awarding_agency, a.awarding_sub_agency,
      COALESCE(a.parent_uei, a.recipient_uei) AS recipient_key,
      COALESCE(a.parent_name, a.recipient_name) AS recipient_label,
      a.naics_code, a.naics_description, a.set_aside,
      f.txn_id AS facts_txn_id, f.co_business_size_code, f.c8a_participant, f.minority_owned,
      f.black_american_owned, f.woman_owned, f.sdvosb, f.hubzone,
      g.side, g.basis, g.state, g.district
    FROM \`${input.awardsFq}\` a
    LEFT JOIN \`${input.factsFq}\` f
      ON f.txn_id = a.txn_id
    CROSS JOIN UNNEST([
      STRUCT('pop' AS side, 'current' AS basis, a.pop_state AS state, ${districtOf('f.pop_cd_current')} AS district),
      STRUCT('pop', 'original', a.pop_state, ${districtOf('f.pop_cd_original')}),
      STRUCT('recipient', 'current', a.recipient_state, ${districtOf('f.recipient_cd_current')}),
      STRUCT('recipient', 'original', a.recipient_state, ${districtOf('f.recipient_cd_original')})
    ]) g
    WHERE a.fiscal_year >= ${input.fromFy}
  )`;
}

export function buildDistrictAnnualSql(input: { awardsFq: string; factsFq: string; annualFq: string; fromFy: number }): string {
  const measures = FLAG_MEASURES.map((m) => {
    const when = m.when.replace(/\bf\./g, '');
    const known = m.known.replace(/\bf\./g, '');
    return `      SUM(IF(${when}, obligation_amount, 0)) AS ${m.key}_obl,\n      SUM(IF(${known}, obligation_amount, 0)) AS ${m.key}_known_obl`;
  }).join(',\n');
  return `CREATE OR REPLACE TABLE \`${input.annualFq}\`
CLUSTER BY state, district, side, basis AS
WITH ${baseCte(input)}
SELECT
      side, basis, state, district, fiscal_year,
      SUM(obligation_amount) AS obligations,
      COUNT(*) AS txn_count,
      COUNT(DISTINCT award_id) AS award_count,
${measures},
      CURRENT_TIMESTAMP() AS built_at
FROM base
WHERE state IS NOT NULL
GROUP BY side, basis, state, district, fiscal_year;`;
}

export function buildDistrictTopSql(input: { awardsFq: string; factsFq: string; topFq: string; fromFy: number }): string {
  return `CREATE OR REPLACE TABLE \`${input.topFq}\`
CLUSTER BY state, district, side, basis AS
WITH ${baseCte(input)},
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
  WHERE state IS NOT NULL AND district NOT IN ('${NOT_LOADED}', '${NOT_REPORTED}') AND d.key IS NOT NULL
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
) <= ${TOP_PER_YEAR};`;
}
