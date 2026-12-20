/**
 * `usaspending.award_district_facts` — one row per contract transaction (txn_id), carrying the
 * congressional districts and the business-type facts that `awards` does not keep
 * (Eric, 2026-12-20: district profile, Step 2 of the congressional district work).
 *
 * WHY A SIDE TABLE AND NOT MORE `awards` COLUMNS. `awards` is rebuilt by
 * scripts/usaspending-ingest/build-derived.sql from its own column list; every column group added
 * to it (IDV, competition) has to be threaded through the MERGE, the rebuild, the schema
 * classifier and the parity tests, and a missed thread silently DROPS data on the next rebuild.
 * This table is keyed by txn_id (= contract_transaction_unique_key, the same key `awards` uses),
 * so a rebuild of `awards` cannot drop it and nothing here can change an `awards` row.
 *
 * SOURCE. The USAspending bulk Contracts_PrimeTransactions CSV the weekly ingest already loads
 * into `awards_ingest_staging` (and that `awards_raw` holds for the full archive). No new data
 * source. Element names checked against the USAspending data dictionary on 2026-12-20:
 * `c8a_program_participant`, `black_american_owned_business`,
 * `contracting_officers_determination_of_business_size_code`. The four district columns and the
 * other ownership flags are read by name from the same CSV; 01-ddl's preflight query proves every
 * source column exists in staging before anything is created, and any statement that names a
 * missing column fails before writing.
 *
 * DISTRICTS. `_cd_current` is USAspending's mapping of the location to the CURRENT congressional
 * districts (the same field its API filters on with `district_current`), so every fiscal year is
 * measured against today's boundaries. `_cd_original` is the district reported at the time of
 * the award. Values are normalized to two digits ("6", "06", "6.0" → "06"; at-large "00";
 * delegate "98"); anything else is NULL = not reported. Never a guessed district.
 *
 * FLAGS. Per transaction, exactly as reported. TRUE / FALSE only when the CSV says so
 * (t/true/y/1, f/false/n/0); an empty or other value is NULL = unknown. A share computed from
 * these always reports how much of the money had a known value: unknown is never "no".
 */

export type FactsColumnType = 'STRING' | 'INT64' | 'BOOL' | 'TIMESTAMP';

export interface FactsColumn {
  readonly target: string;
  /** CSV header name in awards_ingest_staging / awards_raw. Null for columns this table computes. */
  readonly source: string | null;
  readonly type: FactsColumnType;
  readonly kind: 'key' | 'state' | 'district' | 'code' | 'flag' | 'meta';
}

export const FACTS_TABLE = 'award_district_facts';

export const FACTS_COLUMNS = [
  { target: 'txn_id', source: 'contract_transaction_unique_key', type: 'STRING', kind: 'key' },
  { target: 'fiscal_year', source: 'action_date_fiscal_year', type: 'INT64', kind: 'key' },
  { target: 'pop_state', source: 'primary_place_of_performance_state_code', type: 'STRING', kind: 'state' },
  { target: 'pop_cd_current', source: 'prime_award_transaction_place_of_performance_cd_current', type: 'STRING', kind: 'district' },
  { target: 'pop_cd_original', source: 'prime_award_transaction_place_of_performance_cd_original', type: 'STRING', kind: 'district' },
  { target: 'recipient_state', source: 'recipient_state_code', type: 'STRING', kind: 'state' },
  { target: 'recipient_cd_current', source: 'prime_award_transaction_recipient_cd_current', type: 'STRING', kind: 'district' },
  { target: 'recipient_cd_original', source: 'prime_award_transaction_recipient_cd_original', type: 'STRING', kind: 'district' },
  { target: 'co_business_size_code', source: 'contracting_officers_determination_of_business_size_code', type: 'STRING', kind: 'code' },
  { target: 'c8a_participant', source: 'c8a_program_participant', type: 'BOOL', kind: 'flag' },
  { target: 'minority_owned', source: 'minority_owned_business', type: 'BOOL', kind: 'flag' },
  { target: 'black_american_owned', source: 'black_american_owned_business', type: 'BOOL', kind: 'flag' },
  { target: 'woman_owned', source: 'woman_owned_business', type: 'BOOL', kind: 'flag' },
  { target: 'sdvosb', source: 'service_disabled_veteran_owned_business', type: 'BOOL', kind: 'flag' },
  { target: 'hubzone', source: 'historically_underutilized_business_zone_hubzone_firm', type: 'BOOL', kind: 'flag' },
  { target: 'source_last_modified', source: 'last_modified_date', type: 'STRING', kind: 'meta' },
  { target: 'load_source', source: null, type: 'STRING', kind: 'meta' },
  { target: 'loaded_at', source: null, type: 'TIMESTAMP', kind: 'meta' },
] as const satisfies readonly FactsColumn[];

export type FactsColumnName = (typeof FACTS_COLUMNS)[number]['target'];

/** Every CSV column the table reads. 01-ddl's preflight asserts staging has each one. */
export const FACTS_SOURCE_COLUMNS: readonly string[] = FACTS_COLUMNS
  .map((c) => c.source)
  .filter((s): s is NonNullable<typeof s> => s !== null);

export const FACTS_PARTITIONING = 'RANGE_BUCKET(fiscal_year, GENERATE_ARRAY(2015, 2031, 1))';
export const FACTS_CLUSTERING = ['pop_state', 'pop_cd_current', 'recipient_state', 'recipient_cd_current'] as const;

/** A two-digit district, or NULL. The single definition every SQL statement here uses. */
export function districtExpr(source: string): string {
  return `CASE
      WHEN REGEXP_CONTAINS(TRIM(${source}), r'^[0-9]{1,2}(\\.0+)?$')
        THEN LPAD(REGEXP_EXTRACT(TRIM(${source}), r'^([0-9]{1,2})'), 2, '0')
      ELSE NULL END`;
}

/** TRUE / FALSE only for an explicit value; anything else is NULL (unknown). */
export function flagExpr(source: string): string {
  return `CASE
      WHEN LOWER(TRIM(${source})) IN ('t', 'true', 'y', 'yes', '1') THEN TRUE
      WHEN LOWER(TRIM(${source})) IN ('f', 'false', 'n', 'no', '0') THEN FALSE
      ELSE NULL END`;
}

/** Typed projection of one column from an all-STRING source (staging or awards_raw). */
export function factsSelectExpr(col: FactsColumn, loadSource: 'awards_raw' | 'weekly_staging'): string {
  if (col.target === 'load_source') return `'${loadSource}' AS load_source`;
  if (col.target === 'loaded_at') return 'CURRENT_TIMESTAMP() AS loaded_at';
  const src = col.source!;
  switch (col.kind) {
    case 'district': return `${districtExpr(src)} AS ${col.target}`;
    case 'flag': return `${flagExpr(src)} AS ${col.target}`;
    default:
      return col.type === 'INT64'
        ? `SAFE_CAST(NULLIF(TRIM(${src}), '') AS INT64) AS ${col.target}`
        : `NULLIF(UPPER(TRIM(${src})), '') AS ${col.target}`;
  }
}

/**
 * The deduplicated, typed source rows: one row per txn_id (latest last_modified_date, then the
 * greatest raw row by key so ties are deterministic). Shared VERBATIM by the backfill and the
 * weekly MERGE (asserted by facts-sql.unit.test.ts).
 */
export function factsSourceSelect(input: {
  sourceFq: string;
  loadSource: 'awards_raw' | 'weekly_staging';
  /** Restrict to one fiscal year (the backfill runs one partition per job). */
  fiscalYearParam?: string;
}): string {
  const select = FACTS_COLUMNS.map((c) => `        ${factsSelectExpr(c, input.loadSource)}`).join(',\n');
  const fy = input.fiscalYearParam
    ? `\n        AND SAFE_CAST(NULLIF(TRIM(action_date_fiscal_year), '') AS INT64) = ${input.fiscalYearParam}`
    : '';
  return `SELECT
${select}
      FROM \`${input.sourceFq}\`
      WHERE contract_transaction_unique_key IS NOT NULL
        AND contract_transaction_unique_key != ''${fy}
      QUALIFY ROW_NUMBER() OVER (
        PARTITION BY contract_transaction_unique_key
        ORDER BY SAFE.PARSE_TIMESTAMP('%Y-%m-%d %H:%M:%S', SUBSTR(last_modified_date, 1, 19)) DESC NULLS LAST,
                 last_modified_date DESC
      ) = 1`;
}

/** The MERGE the weekly ingest runs after the awards MERGE (update on match, insert on miss). */
export function buildFactsMergeSql(input: { factsFq: string; stagingFq: string }): string {
  const cols = FACTS_COLUMNS.map((c) => c.target);
  const update = cols.filter((c) => c !== 'txn_id').map((c) => `${c} = S.${c}`).join(',\n        ');
  return `
    MERGE \`${input.factsFq}\` T
    USING (
      ${factsSourceSelect({ sourceFq: input.stagingFq, loadSource: 'weekly_staging' })}
    ) S
    ON T.txn_id = S.txn_id
    WHEN MATCHED THEN UPDATE SET
        ${update}
    WHEN NOT MATCHED THEN INSERT (${cols.join(', ')})
      VALUES (${cols.map((c) => `S.${c}`).join(', ')})
  `;
}

/** CREATE TABLE for 01-ddl (asserted equal to the file by facts-sql.unit.test.ts). */
export function buildFactsDdl(factsFq: string): string {
  const cols = FACTS_COLUMNS.map((c) => `  ${c.target} ${c.type}${c.target === 'txn_id' ? ' NOT NULL' : ''}`).join(',\n');
  return `CREATE TABLE IF NOT EXISTS \`${factsFq}\` (
${cols}
)
PARTITION BY ${FACTS_PARTITIONING}
CLUSTER BY ${FACTS_CLUSTERING.join(', ')}
OPTIONS (description = 'Congressional districts (current and original) and business-type facts per contract transaction, from the USAspending Contracts_PrimeTransactions CSV. Keyed by txn_id = awards.txn_id. tasks/district-profile/README.md');`;
}
