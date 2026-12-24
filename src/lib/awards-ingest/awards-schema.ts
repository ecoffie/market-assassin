/**
 * THE canonical schema of `market-assasin.usaspending.awards` — one list, every writer derives
 * from it (2026-09-23, awards schema-protection).
 *
 * Why this file exists. Four things write the shape of `awards`, and before this they each carried
 * their own copy of the column list:
 *
 *   1. the weekly MERGE           (src/lib/awards-ingest/merge-sql.ts)            — 41 columns
 *   2. the additive IDV DDL       (tasks/idv-vehicle-foundation/01-ddl-add-columns.sql)
 *      and competition DDL        (tasks/competition-fields/01-ddl-add-columns.sql)
 *   3. the IDV backfill/rollback  (tasks/idv-vehicle-foundation/02-…, 99-…)
 *      and competition backfill/rollback (tasks/competition-fields/02-…, 99-…)
 *   4. the full REBUILD           (scripts/usaspending-ingest/build-derived.sql)  — 51 columns,
 *                                  `CREATE OR REPLACE TABLE awards AS SELECT …`
 *
 * (4) is the dangerous one. It recreates the table from its own SELECT list, so any column added
 * by (2) that the rebuild does not select is DROPPED — with every value in it — and nothing fails.
 * Adding the 7 IDV identity columns without touching (4) would have made the next full rebuild
 * silently erase them. Parity between all four is now asserted by
 * `awards-schema-parity.unit.test.ts`, and the rebuild itself refuses to run if the live table
 * has any column outside `AWARDS_COLUMNS` (its first ASSERT).
 *
 * LIVE EVIDENCE for the 51 legacy columns (read-only INFORMATION_SCHEMA.COLUMNS, 2026-09-23,
 * dry-run 10 MiB): 51 columns, exactly this order and these data types; table partitioned
 * `RANGE_BUCKET(fiscal_year, GENERATE_ARRAY(2015, 2030, 1))` (NOT action_date), clustered
 * `recipient_uei, recipient_name`. Recorded in tasks/awards-schema-protection/live-schema-2026-09-23.json.
 */

export type AwardsColumnType = 'STRING' | 'INT64' | 'FLOAT64' | 'DATE';

export interface AwardsColumn {
  /** Column name in `awards`. */
  readonly target: string;
  /** Column name in `awards_raw` / `awards_ingest_staging` (the USASpending CSV header). */
  readonly source: string;
  /** BigQuery data type in `awards` (as INFORMATION_SCHEMA.COLUMNS.data_type reports it). */
  readonly type: AwardsColumnType;
}

/** The 51 columns live in `awards` today, in table order (ordinal_position 1..51). */
export const AWARDS_LEGACY_COLUMNS = [
  { target: 'txn_id', source: 'contract_transaction_unique_key', type: 'STRING' },
  { target: 'award_id', source: 'contract_award_unique_key', type: 'STRING' },
  { target: 'piid', source: 'award_id_piid', type: 'STRING' },
  { target: 'mod_number', source: 'modification_number', type: 'STRING' },
  { target: 'parent_piid', source: 'parent_award_id_piid', type: 'STRING' },
  { target: 'fiscal_year', source: 'action_date_fiscal_year', type: 'INT64' },
  { target: 'action_date', source: 'action_date', type: 'DATE' },
  { target: 'pop_start_date', source: 'period_of_performance_start_date', type: 'DATE' },
  { target: 'pop_end_date', source: 'period_of_performance_current_end_date', type: 'DATE' },
  { target: 'obligation_amount', source: 'federal_action_obligation', type: 'FLOAT64' },
  { target: 'total_obligated', source: 'total_dollars_obligated', type: 'FLOAT64' },
  { target: 'current_award_value', source: 'current_total_value_of_award', type: 'FLOAT64' },
  { target: 'potential_award_value', source: 'potential_total_value_of_award', type: 'FLOAT64' },
  { target: 'recipient_uei', source: 'recipient_uei', type: 'STRING' },
  { target: 'recipient_name', source: 'recipient_name', type: 'STRING' },
  { target: 'parent_uei', source: 'recipient_parent_uei', type: 'STRING' },
  { target: 'parent_name', source: 'recipient_parent_name', type: 'STRING' },
  { target: 'cage_code', source: 'cage_code', type: 'STRING' },
  { target: 'recipient_address', source: 'recipient_address_line_1', type: 'STRING' },
  { target: 'recipient_city', source: 'recipient_city_name', type: 'STRING' },
  { target: 'recipient_state', source: 'recipient_state_code', type: 'STRING' },
  { target: 'recipient_zip', source: 'recipient_zip_4_code', type: 'STRING' },
  { target: 'recipient_country', source: 'recipient_country_code', type: 'STRING' },
  { target: 'awarding_agency_code', source: 'awarding_agency_code', type: 'STRING' },
  { target: 'awarding_agency', source: 'awarding_agency_name', type: 'STRING' },
  { target: 'awarding_sub_agency_code', source: 'awarding_sub_agency_code', type: 'STRING' },
  { target: 'awarding_sub_agency', source: 'awarding_sub_agency_name', type: 'STRING' },
  { target: 'awarding_office_code', source: 'awarding_office_code', type: 'STRING' },
  { target: 'awarding_office', source: 'awarding_office_name', type: 'STRING' },
  { target: 'funding_agency', source: 'funding_agency_name', type: 'STRING' },
  { target: 'funding_office', source: 'funding_office_name', type: 'STRING' },
  { target: 'naics_code', source: 'naics_code', type: 'STRING' },
  { target: 'naics_description', source: 'naics_description', type: 'STRING' },
  { target: 'psc_code', source: 'product_or_service_code', type: 'STRING' },
  { target: 'psc_description', source: 'product_or_service_code_description', type: 'STRING' },
  { target: 'contract_pricing_type', source: 'type_of_contract_pricing', type: 'STRING' },
  { target: 'set_aside', source: 'type_of_set_aside', type: 'STRING' },
  { target: 'pop_state', source: 'primary_place_of_performance_state_code', type: 'STRING' },
  { target: 'pop_city', source: 'primary_place_of_performance_city_name', type: 'STRING' },
  { target: 'pop_country', source: 'primary_place_of_performance_country_code', type: 'STRING' },
  { target: 'description', source: 'prime_award_base_transaction_description', type: 'STRING' },
  { target: 'exec_1_name', source: 'highly_compensated_officer_1_name', type: 'STRING' },
  { target: 'exec_1_amount', source: 'highly_compensated_officer_1_amount', type: 'FLOAT64' },
  { target: 'exec_2_name', source: 'highly_compensated_officer_2_name', type: 'STRING' },
  { target: 'exec_2_amount', source: 'highly_compensated_officer_2_amount', type: 'FLOAT64' },
  { target: 'exec_3_name', source: 'highly_compensated_officer_3_name', type: 'STRING' },
  { target: 'exec_3_amount', source: 'highly_compensated_officer_3_amount', type: 'FLOAT64' },
  { target: 'exec_4_name', source: 'highly_compensated_officer_4_name', type: 'STRING' },
  { target: 'exec_4_amount', source: 'highly_compensated_officer_4_amount', type: 'FLOAT64' },
  { target: 'exec_5_name', source: 'highly_compensated_officer_5_name', type: 'STRING' },
  { target: 'exec_5_amount', source: 'highly_compensated_officer_5_amount', type: 'FLOAT64' },
] as const satisfies readonly AwardsColumn[];

/**
 * IDV vehicle-identity columns retained from the USASpending bulk CSV (2026-09-23, PR #1658).
 *
 * Every one of these is already a column of `awards_ingest_staging` (the CSV the weekly ingest
 * downloads) and of `awards_raw` (the full-archive CSV the rebuild reads). Without them `awards`
 * cannot answer "who else holds this vehicle" (no solicitation to group holders by), "until when
 * can it be ordered against" (`pop_end_date` is 0% filled on IDV rows — the IDV's end is its
 * ORDERING end, which the CSV carries as `ordering_period_end_date`) or "is this a
 * multiple-award vehicle".
 *
 * Measured in staging (load of 2026-09-20, action_date 2026-06-03..2026-09-18, 72,024 IDV
 * transaction rows): solicitation_identifier 88.4% (63,660), ordering_period_end_date 100%,
 * multiple_or_single_award_idv_code 99.98% (72,007).
 *
 * Values are per TRANSACTION, exactly as reported. The award-level value is the one on the
 * award's latest transaction (by action_date, then mod) that carries it — readers derive it; the
 * ingest never propagates a value to rows that did not report it.
 *
 * `parent_award_agency_id` completes the canonical parent id for an order:
 * `CONT_IDV_<parent_piid>_<parent_award_agency_id>` (e.g. CONT_IDV_FA850124D0005_9700).
 */
export const IDV_IDENTITY_COLUMNS = [
  { source: 'solicitation_identifier', target: 'solicitation_identifier', type: 'STRING' },
  { source: 'ordering_period_end_date', target: 'ordering_period_end_date', type: 'DATE' },
  { source: 'award_or_idv_flag', target: 'award_or_idv_flag', type: 'STRING' },
  { source: 'idv_type_code', target: 'idv_type_code', type: 'STRING' },
  { source: 'multiple_or_single_award_idv_code', target: 'multiple_or_single_award_idv_code', type: 'STRING' },
  { source: 'parent_award_agency_id', target: 'parent_award_agency_id', type: 'STRING' },
  { source: 'parent_award_single_or_multiple_code', target: 'parent_award_single_or_multiple_code', type: 'STRING' },
] as const satisfies readonly AwardsColumn[];

export type IdvIdentityColumn = (typeof IDV_IDENTITY_COLUMNS)[number]['target'];

/**
 * FPDS competition columns retained from the USASpending bulk CSV (2026-11-28,
 * tasks/competition-fields/).
 *
 * Why: `awards` cannot answer "was this competed", "how many offers did the buyer receive", "why
 * was competition limited" or "was the requirement synopsized on SAM" — the marquee
 * competition-health metrics (average bidders, single-bid rate, share not synopsized) are today
 * sampled per award from the USASpending detail API instead of read from the warehouse. Every one
 * of these is a column of the Contracts_PrimeTransactions CSV, so it is already present in
 * `awards_ingest_staging` (the weekly download; staging schema = the full CSV header, see
 * staging-schema.ts) and in `awards_raw` (the full archive the rebuild reads). No new data source.
 * Names and meanings checked against the USASpending data dictionary
 * (api.usaspending.gov/api/v2/references/data_dictionary/, 2026-11-28).
 *
 *   extent_competed_code / extent_competed — FPDS ExtentCompeted (A, B, C, D, E, F, G, CDO, NDO) + its description
 *   solicitation_procedures_code           — NP, SB, TS, SP1, AE, BR, AS, SSS, MAFO
 *   number_of_offers_received              — INT64; an empty or non-integer field is NULL (unknown), NEVER 0
 *   fair_opportunity_limited_sources_code / fair_opportunity_limited_sources — FAR 16.505 exception + description
 *   other_than_full_and_open_competition_code — FAR 6.3 authority (UNQ, FOC, …, SP2, BND)
 *   type_of_set_aside_code                 — the CODE (NONE, SBA, 8A, …); `set_aside` already holds the description
 *   fed_biz_opps_code                      — Y / N / X: was the FAR 5.2 synopsis requirement observed
 *                                            (the "share not synopsized on SAM" denominator)
 *
 * Values are per TRANSACTION, exactly as reported. NULL means "not loaded" (rows written before
 * the DDL + backfill) or "not reported on this transaction" — never a value, never 0 / ''. Readers
 * derive an award-level value from the award's transactions; the ingest never propagates one.
 */
export const COMPETITION_COLUMNS = [
  { source: 'extent_competed_code', target: 'extent_competed_code', type: 'STRING' },
  { source: 'extent_competed', target: 'extent_competed', type: 'STRING' },
  { source: 'solicitation_procedures_code', target: 'solicitation_procedures_code', type: 'STRING' },
  { source: 'number_of_offers_received', target: 'number_of_offers_received', type: 'INT64' },
  { source: 'fair_opportunity_limited_sources_code', target: 'fair_opportunity_limited_sources_code', type: 'STRING' },
  { source: 'fair_opportunity_limited_sources', target: 'fair_opportunity_limited_sources', type: 'STRING' },
  { source: 'other_than_full_and_open_competition_code', target: 'other_than_full_and_open_competition_code', type: 'STRING' },
  { source: 'type_of_set_aside_code', target: 'type_of_set_aside_code', type: 'STRING' },
  { source: 'fed_biz_opps_code', target: 'fed_biz_opps_code', type: 'STRING' },
] as const satisfies readonly AwardsColumn[];

export type CompetitionColumn = (typeof COMPETITION_COLUMNS)[number]['target'];

/**
 * Award-terms columns retained from the USASpending bulk CSV (2026-12-24, tasks/award-terms-fields/).
 *
 * Why: when live USAspending does not answer, the award panel and MCP get_award_detail fall back to
 * this warehouse, which could not give the ceiling, the end date with options, the recipient's
 * congressional district or the funding account. And the ceiling it does hold is wrong:
 * `potential_award_value` (CSV potential_total_value_of_award) is an award-level SNAPSHOT copied onto
 * each transaction when that row was loaded, so it differs row to row within one award (measured on
 * H9240421F0077: $76.2M on the row vs $93.4M live, tasks/diligence-register-halvik-scorecard-2026-10-07.md).
 *
 *   base_and_all_options_value  — FPDS BaseAndAllOptionsValue for THIS action: on a modification it is
 *                                 the CHANGE (positive or negative). The award's ceiling is the SUM over
 *                                 every action of the award (matched the live award API exactly on
 *                                 Halvik). Replaces potential_award_value as the ceiling (awardCeilingSql).
 *   pop_potential_end_date      — period_of_performance_potential_end_date: the end if every option is
 *                                 exercised (not defined for IDVs).
 *   recipient_congressional_district — as reported on THIS transaction.
 *   federal_accounts_funding_this_award / treasury_accounts_funding_this_award — the account codes
 *                                 funding the award, as the CSV lists them (codes, not names).
 *
 * Names and meanings checked against the USASpending data dictionary
 * (api.usaspending.gov/api/v2/references/data_dictionary/, 2026-12-24). Values are per TRANSACTION.
 * NULL = not loaded (rows before the DDL + backfill) or not reported — never 0 and never ''.
 */
export const AWARD_TERMS_COLUMNS = [
  { source: 'base_and_all_options_value', target: 'base_and_all_options_value', type: 'FLOAT64' },
  { source: 'period_of_performance_potential_end_date', target: 'pop_potential_end_date', type: 'DATE' },
  { source: 'recipient_congressional_district', target: 'recipient_congressional_district', type: 'STRING' },
  { source: 'federal_accounts_funding_this_award', target: 'federal_accounts_funding_this_award', type: 'STRING' },
  { source: 'treasury_accounts_funding_this_award', target: 'treasury_accounts_funding_this_award', type: 'STRING' },
] as const satisfies readonly AwardsColumn[];

export type AwardTermsColumn = (typeof AWARD_TERMS_COLUMNS)[number]['target'];

/**
 * All 72 columns, in the order the full rebuild creates them (legacy 51, then the 7 IDV, then the
 * 9 competition columns, then the 5 award-terms columns).
 */
export const AWARDS_COLUMNS: readonly AwardsColumn[] = [
  ...AWARDS_LEGACY_COLUMNS, ...IDV_IDENTITY_COLUMNS, ...COMPETITION_COLUMNS, ...AWARD_TERMS_COLUMNS,
];

/** Legacy 51 + IDV 7 = 58: the column count the IDV foundation DDL produces on its own. */
export const AWARDS_COLUMNS_THROUGH_IDV = AWARDS_LEGACY_COLUMNS.length + IDV_IDENTITY_COLUMNS.length;

/**
 * Columns the weekly MERGE never writes: the FFATA executive-compensation fields are NOT in the
 * USASpending bulk-download CSV, so incremental rows leave them NULL. Only the full rebuild
 * (awards_raw carries them) populates them.
 */
export const MERGE_EXEMPT: ReadonlySet<string> = new Set([
  'exec_1_name', 'exec_1_amount', 'exec_2_name', 'exec_2_amount', 'exec_3_name',
  'exec_3_amount', 'exec_4_name', 'exec_4_amount', 'exec_5_name', 'exec_5_amount',
]);

/**
 * Columns the weekly MERGE inserts, in order: the legacy 41 (51 − MERGE_EXEMPT), then the 7 IDV
 * columns when on, then the 9 competition columns when on, then the 5 award-terms columns when on.
 */
export function mergeColumns(opts: { idvIdentityColumns: boolean; competitionColumns?: boolean; awardTermsColumns?: boolean }): readonly AwardsColumn[] {
  const base = AWARDS_LEGACY_COLUMNS.filter((c) => !MERGE_EXEMPT.has(c.target));
  return [
    ...base,
    ...(opts.idvIdentityColumns ? IDV_IDENTITY_COLUMNS : []),
    ...(opts.competitionColumns === true ? COMPETITION_COLUMNS : []),
    ...(opts.awardTermsColumns === true ? AWARD_TERMS_COLUMNS : []),
  ];
}

/**
 * Must the live table carry the 7 IDV identity columns?
 *
 * FALSE until tasks/idv-vehicle-foundation/01-ddl-add-columns.sql has landed in production.
 * Flip to TRUE in the commit AFTER that DDL is applied and verified (INFORMATION_SCHEMA shows all
 * 7 with the right types). From then on the ingest REFUSES to run against a table missing them
 * (instead of silently falling back to the 41-column MERGE), post-apply verify requires ≥ 58
 * columns, and `verify:oracles --only awards-schema` enforces 58.
 */
export const IDV_IDENTITY_REQUIRED = false;

/**
 * Must the live table carry the 9 competition columns?
 *
 * FALSE until tasks/competition-fields/01-ddl-add-columns.sql has landed in production. Flip to
 * TRUE in the commit AFTER that DDL is applied and verified (INFORMATION_SCHEMA shows all 9 with
 * the right types — number_of_offers_received INT64). From then on the ingest REFUSES to run
 * against a table missing them instead of silently leaving them out of the MERGE.
 */
export const COMPETITION_COLUMNS_REQUIRED = false;

/**
 * Must the live table carry the 5 award-terms columns?
 *
 * FALSE until tasks/award-terms-fields/01-ddl-add-columns.sql has landed in production AND
 * 02-backfill-from-raw.sql has filled base_and_all_options_value. Flip to TRUE in the commit AFTER
 * 05-verify-after-execution.sql passes. Flipping it also switches every warehouse ceiling reader
 * from the stale potential_award_value snapshot to the summed per-action values (awardCeilingSql).
 */
export const AWARD_TERMS_COLUMNS_REQUIRED = false;

/**
 * The award's ceiling, as a SQL aggregate over its transactions (aggregate context, one award per
 * group). `alias` is the table alias of `awards` (or '' for none).
 *
 *   * award terms loaded (AWARD_TERMS_COLUMNS_REQUIRED): SUM of base_and_all_options_value — but NULL
 *     (unknown) when ANY transaction of the award did not report it, never a partial sum and never 0.
 *   * not loaded yet: the legacy snapshot (latest transaction's potential_award_value), unchanged, so
 *     no reader regresses before the DDL + backfill.
 */
export function awardCeilingSql(alias = '', loaded: boolean = AWARD_TERMS_COLUMNS_REQUIRED): string {
  // branch-tests-ok: award-terms branches (awardCeilingSql, awardTermsSelectExpr, classify gate) are exercised in awards-schema-parity.unit.test.ts
  const a = alias ? `${alias}.` : '';
  return loaded
    ? `IF(COUNTIF(${a}base_and_all_options_value IS NULL) = 0, SUM(${a}base_and_all_options_value), NULL)`
    : `ARRAY_AGG(${a}potential_award_value IGNORE NULLS ORDER BY ${a}action_date DESC, ${a}mod_number DESC LIMIT 1)[SAFE_OFFSET(0)]`;
}

/** Partitioning / clustering of the live table (INFORMATION_SCHEMA.TABLES.ddl, 2026-09-23). */
export const AWARDS_PARTITIONING = 'RANGE_BUCKET(fiscal_year, GENERATE_ARRAY(2015, 2030, 1))';
export const AWARDS_CLUSTERING = ['recipient_uei', 'recipient_name'] as const;

/**
 * Typed projection of one IDV identity column from an all-STRING source table (staging or
 * awards_raw). Used VERBATIM by the MERGE and by build-derived.sql (asserted byte-equal).
 */
export function idvIdentitySelectExpr(col: (typeof IDV_IDENTITY_COLUMNS)[number]): string {
  // NULLIF: the CSV encodes "not reported" as an empty field; unknown stays NULL, never ''.
  return col.type === 'DATE'
    ? `SAFE_CAST(NULLIF(${col.source}, '') AS DATE) AS ${col.target}`
    : `CAST(NULLIF(${col.source}, '') AS STRING) AS ${col.target}`;
}

/**
 * Typed projection of one competition column from an all-STRING source table (staging or
 * awards_raw). Used VERBATIM by the MERGE and by build-derived.sql (asserted byte-equal).
 */
export function competitionSelectExpr(col: (typeof COMPETITION_COLUMNS)[number]): string {
  // NULLIF: an empty CSV field is "not reported" → NULL, never '' and never 0. SAFE_CAST: a
  // non-integer offers count is unparseable → NULL (unknown), never a guessed number.
  return col.type === 'INT64'
    ? `SAFE_CAST(NULLIF(${col.source}, '') AS INT64) AS ${col.target}`
    : `CAST(NULLIF(${col.source}, '') AS STRING) AS ${col.target}`;
}

/**
 * Typed projection of one award-terms column from an all-STRING source table (staging or
 * awards_raw). Used VERBATIM by the MERGE and by build-derived.sql (asserted byte-equal).
 */
export function awardTermsSelectExpr(col: (typeof AWARD_TERMS_COLUMNS)[number]): string {
  // NULLIF: an empty CSV field is "not reported" → NULL, never '' and never 0. SAFE_CAST: an
  // unparseable amount or date → NULL (unknown). A reported "0" delta stays 0 (a real no-change action).
  return col.type === 'STRING'
    ? `CAST(NULLIF(${col.source}, '') AS STRING) AS ${col.target}`
    : `SAFE_CAST(NULLIF(${col.source}, '') AS ${col.type}) AS ${col.target}`;
}

const IDV_TARGETS: ReadonlySet<string> = new Set(IDV_IDENTITY_COLUMNS.map((c) => c.target));
const AWARD_TERMS_TARGETS: ReadonlySet<string> = new Set(AWARD_TERMS_COLUMNS.map((c) => c.target));
const COMPETITION_TARGETS: ReadonlySet<string> = new Set(COMPETITION_COLUMNS.map((c) => c.target));

/** MERGE projection from the all-STRING staging table (legacy columns keep their historical form). */
export function mergeSelectExpr(col: AwardsColumn): string {
  if (IDV_TARGETS.has(col.target)) {
    return idvIdentitySelectExpr(col as (typeof IDV_IDENTITY_COLUMNS)[number]);
  }
  if (COMPETITION_TARGETS.has(col.target)) {
    return competitionSelectExpr(col as (typeof COMPETITION_COLUMNS)[number]);
  }
  if (AWARD_TERMS_TARGETS.has(col.target)) {
    return awardTermsSelectExpr(col as (typeof AWARD_TERMS_COLUMNS)[number]);
  }
  return col.type === 'STRING'
    ? `CAST(${col.source} AS STRING) AS ${col.target}`
    : `SAFE_CAST(${col.source} AS ${col.type}) AS ${col.target}`;
}

/** build-derived.sql step-1 projection from the all-STRING awards_raw (asserted by the parity test). */
export function rebuildSelectExpr(col: AwardsColumn): string {
  if (IDV_TARGETS.has(col.target)) {
    return idvIdentitySelectExpr(col as (typeof IDV_IDENTITY_COLUMNS)[number]);
  }
  if (COMPETITION_TARGETS.has(col.target)) {
    return competitionSelectExpr(col as (typeof COMPETITION_COLUMNS)[number]);
  }
  if (AWARD_TERMS_TARGETS.has(col.target)) {
    return awardTermsSelectExpr(col as (typeof AWARD_TERMS_COLUMNS)[number]);
  }
  if (col.type === 'STRING') return `${col.source} AS ${col.target}`;
  if (col.type === 'DATE') return `SAFE.PARSE_DATE('%Y-%m-%d', ${col.source}) AS ${col.target}`;
  return `SAFE_CAST(${col.source} AS ${col.type}) AS ${col.target}`;
}

// ─── Live-schema classification (INFORMATION_SCHEMA.COLUMNS) ────────────────────────────────

/** One row of `INFORMATION_SCHEMA.COLUMNS` for `awards`: names AND types, never names only. */
export interface LiveAwardsColumn {
  name: string;
  dataType: string;
}

/** SQL that reads the live column list + types (INFORMATION_SCHEMA; ~10 MiB billed minimum). */
export function awardsColumnsQuery(project = 'market-assasin', dataset = 'usaspending'): string {
  return `SELECT column_name, data_type FROM \`${project}.${dataset}.INFORMATION_SCHEMA.COLUMNS\` `
    + `WHERE table_name = 'awards' ORDER BY ordinal_position`;
}

export interface AwardsSchemaState {
  columnCount: number;
  /** 'present' = all 7 IDV identity columns; 'absent' = none; 'partial' = some (a config error). */
  idvMode: 'present' | 'absent' | 'partial';
  missingLegacy: string[];
  missingIdv: string[];
  /** 'present' = all 9 competition columns; 'absent' = none; 'partial' = some (a config error). */
  competitionMode: 'present' | 'absent' | 'partial';
  missingCompetition: string[];
  /** `name: live TYPE ≠ expected TYPE` for every known column whose live type is wrong. */
  typeMismatches: string[];
  /** Live columns the canonical schema does not know — a full rebuild would DROP these. */
  unknownColumns: string[];
  /** IDV identity columns required (IDV_IDENTITY_REQUIRED unless overridden). */
  required: boolean;
  /** Competition columns required (COMPETITION_COLUMNS_REQUIRED unless overridden). */
  competitionRequired: boolean;
  /** 'present' = all 5 award-terms columns; 'absent' = none; 'partial' = some (a config error). */
  awardTermsMode: 'present' | 'absent' | 'partial';
  missingAwardTerms: string[];
  /** Award-terms columns required (AWARD_TERMS_COLUMNS_REQUIRED unless overridden). */
  awardTermsRequired: boolean;
  /**
   * No missing legacy, no type mismatch, no group partial, and each group present when
   * required.
   */
  ok: boolean;
  problems: string[];
}

export function classifyAwardsSchema(
  live: readonly LiveAwardsColumn[],
  opts: { required?: boolean; competitionRequired?: boolean; awardTermsRequired?: boolean } = {},
): AwardsSchemaState {
  const required = opts.required ?? IDV_IDENTITY_REQUIRED;
  const competitionRequired = opts.competitionRequired ?? COMPETITION_COLUMNS_REQUIRED;
  const awardTermsRequired = opts.awardTermsRequired ?? AWARD_TERMS_COLUMNS_REQUIRED;
  const byName = new Map(live.map((c) => [c.name.toLowerCase(), c.dataType.toUpperCase()]));
  const known = new Set(AWARDS_COLUMNS.map((c) => c.target));

  const missingLegacy = AWARDS_LEGACY_COLUMNS.filter((c) => !byName.has(c.target)).map((c) => c.target);
  const missingIdv = IDV_IDENTITY_COLUMNS.filter((c) => !byName.has(c.target)).map((c) => c.target);
  const typeMismatches = AWARDS_COLUMNS
    .filter((c) => byName.has(c.target) && byName.get(c.target) !== c.type)
    .map((c) => `${c.target}: live ${byName.get(c.target)} ≠ expected ${c.type}`);
  const unknownColumns = [...byName.keys()].filter((n) => !known.has(n));
  const idvMode = missingIdv.length === 0
    ? 'present'
    : missingIdv.length === IDV_IDENTITY_COLUMNS.length ? 'absent' : 'partial';
  const missingCompetition = COMPETITION_COLUMNS.filter((c) => !byName.has(c.target)).map((c) => c.target);
  const competitionMode = missingCompetition.length === 0
    ? 'present'
    : missingCompetition.length === COMPETITION_COLUMNS.length ? 'absent' : 'partial';

  const missingAwardTerms = AWARD_TERMS_COLUMNS.filter((c) => !byName.has(c.target)).map((c) => c.target);
  const awardTermsMode = missingAwardTerms.length === 0
    ? 'present'
    : missingAwardTerms.length === AWARD_TERMS_COLUMNS.length ? 'absent' : 'partial';

  const problems: string[] = [];
  if (missingLegacy.length) problems.push(`missing legacy column(s): ${missingLegacy.join(', ')}`);
  if (typeMismatches.length) problems.push(`type mismatch: ${typeMismatches.join('; ')}`);
  if (idvMode === 'partial') {
    problems.push(`PARTIAL IDV identity schema (missing: ${missingIdv.join(', ')}) — finish `
      + 'tasks/idv-vehicle-foundation/01-ddl-add-columns.sql');
  }
  if (required && idvMode === 'absent') {
    problems.push('IDV identity columns are REQUIRED (IDV_IDENTITY_REQUIRED=true) but absent from awards — '
      + `apply tasks/idv-vehicle-foundation/01-ddl-add-columns.sql (missing: ${missingIdv.join(', ')})`);
  }
  if (competitionMode === 'partial') {
    problems.push(`PARTIAL competition schema (missing: ${missingCompetition.join(', ')}) — finish `
      + 'tasks/competition-fields/01-ddl-add-columns.sql');
  }
  if (competitionRequired && competitionMode === 'absent') {
    problems.push('competition columns are REQUIRED (COMPETITION_COLUMNS_REQUIRED=true) but absent from awards — '
      + `apply tasks/competition-fields/01-ddl-add-columns.sql (missing: ${missingCompetition.join(', ')})`);
  }

  if (awardTermsMode === 'partial') {
    problems.push(`PARTIAL award-terms schema (missing: ${missingAwardTerms.join(', ')}) — finish `
      + 'tasks/award-terms-fields/01-ddl-add-columns.sql');
  }
  if (awardTermsRequired && awardTermsMode === 'absent') {
    problems.push('award-terms columns are REQUIRED (AWARD_TERMS_COLUMNS_REQUIRED=true) but absent from awards — '
      + `apply tasks/award-terms-fields/01-ddl-add-columns.sql (missing: ${missingAwardTerms.join(', ')})`);
  }

  return {
    columnCount: live.length,
    idvMode,
    missingLegacy,
    missingIdv,
    competitionMode,
    missingCompetition,
    typeMismatches,
    unknownColumns,
    required,
    competitionRequired,
    awardTermsMode,
    missingAwardTerms,
    awardTermsRequired,
    ok: problems.length === 0,
    problems,
  };
}
