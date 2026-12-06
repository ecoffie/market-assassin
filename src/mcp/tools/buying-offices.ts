/**
 * Ask Mindy tool: get_buying_offices — WHO buys this, in this place, ranked by obligated dollars.
 *
 * The question it answers: "Who buys staffing and clerical services in the Memphis metro?" No
 * other tool ranks CONTRACTING OFFICES for a city or metro; the ranking needs the awarding
 * office, the funding office and the place of performance together, which only the BigQuery
 * award warehouse (`usaspending.awards`, one row per contract action) carries.
 *
 * Honesty rules built in:
 *   - Location is PLACE OF PERFORMANCE (pop_state / pop_city). The warehouse does not record
 *     where the awarding office sits, so an office in Norfolk that buys work performed in
 *     Millington is ranked for Millington, and the result says so (top_places).
 *   - The AWARDING office (the contracting shop that signs) and the FUNDING office (the customer
 *     whose money it is) are different organizations. Each ranked office lists its top
 *     counterpart offices so neither is hidden; `rank_by:"funding"` ranks customers instead.
 *   - Dollars are NET obligations inside the window (de-obligations subtract), never lifetime
 *     award values.
 *   - A scope too broad to scan safely is refused with its measured size (`scope_too_broad`),
 *     never returned as zero. A BigQuery failure is `degraded`, never zero.
 *
 * Registered in the shared registry for Ask Mindy only. Hidden from the public MCP catalog
 * (public-catalog-config.ts) until an owner review decides otherwise.
 */
import { voteOfficeIdentity, type OfficeIdentityBasis } from '@/lib/gov-contacts/office-identity';
import { loadAwardsWarehouseCoverage, type AwardsWarehouseCoverage } from '@/lib/awards-ingest/read-warehouse-coverage';
import {
  bqDateString,
  normalizeCities,
  expandMetroCities,
  metroCoreStates,
  DEFAULT_METRO_RADIUS_MILES,
  normalizeNaicsPrefixes,
  normalizePscPrefixes,
  normalizeStateArg,
  num,
  resolveFyWindow,
  round2,
  windowLabel,
  windowParams,
  windowPredicate,
} from '@/lib/bigquery/award-scope';
import { runScopedAggregate, type ScopedAggregateDeps } from '@/lib/bigquery/scoped-aggregate';
import type { IgnoredArg } from '@/lib/mcp/result-contract';
import { type DirectoryOfficeName } from '@/lib/gov-contacts/directory-office-name';
import { isDodAgency, warehouseDefenseLag, windowReachesDefenseLag, type WarehouseDefenseLag } from '@/lib/usaspending/freshness';

const AWARDS_TABLE = '`market-assasin.usaspending.awards`';
const NOT_REPORTED = '(not reported)';
const VALIDATION_ERROR =
  'Give at least a state, a NAICS code/prefix, or a PSC code/prefix. A nationwide all-industry office ranking is not a useful or safe scan.';

export interface BuyingOfficesInput {
  state?: unknown;
  city?: unknown;
  cities?: unknown;
  /** Radius (miles) for expanding a single core `city` to its metro (default 30; 0 = exact city only). */
  metro_radius_miles?: unknown;
  naics?: unknown;
  psc?: unknown;
  fiscal_year?: unknown;
  fiscal_year_from?: unknown;
  fiscal_year_to?: unknown;
  date_from?: unknown;
  date_to?: unknown;
  rank_by?: unknown;
  limit?: unknown;
}

export interface BuyingOfficeRow {
  rank: number;
  office_name: string | null;
  /**
   * award_record: the warehouse supplied the name.
   * directory_sam / directory_fpds: dodaac_directory, SAM current name first, else the FPDS historical name.
   * code_only: a code and no name in either source. not_reported: the award row had no code.
   * Never invented.
   */
  name_provenance: 'award_record' | 'directory_sam' | 'directory_fpds' | 'code_only' | 'not_reported';
  office_code: string | null;
  /** dodaac for Department of Defense awarding offices; agency_office_code otherwise; null for funding offices (the source carries no funding-office code). */
  office_code_type: 'dodaac' | 'agency_office_code' | null;
  agency: string | null;
  sub_agency: string | null;
  award_count: number;
  transaction_count: number;
  obligated: number;
  share_pct: number;
  top_naics: Array<{ code: string | null; obligated: number }>;
  example_awards: Array<{ award_id: string; piid: string | null; obligated: number; url: string }>;
  /** rank_by awarding: the customers (funding offices) behind this contracting office. */
  top_funding_offices?: Array<{ name: string | null; obligated: number }>;
  /** rank_by funding: the contracting offices that bought for this customer. */
  top_awarding_offices?: Array<{ code: string | null; name: string | null; agency: string | null; obligated: number }>;
  top_places: Array<{ city: string | null; state: string | null; obligated: number }>;
}

export interface BuyingOfficesResult {
  scope: {
    location_basis: 'place_of_performance';
    state: string | null;
    cities: string[];
    naics: string[];
    psc: string[];
    window: string;
    rank_by: 'awarding' | 'funding';
  };
  offices: BuyingOfficeRow[];
  totals: { obligated: number; award_count: number; office_count: number; offices_returned: number; returned_share_pct: number } | null;
  /** Per requested city, what matched (only when cities were given). */
  cities_matched?: Array<{ city: string; obligated: number; award_count: number }>;
  /** Requested cities with no rows in scope: reported, never dropped silently. */
  cities_without_rows?: string[];
  notes: string[];
  validation_error?: string;
  _meta: {
    grounded: boolean;
    degraded: boolean;
    count: number;
    source: string;
    applied_filters: Record<string, unknown>;
    ignored_args: IgnoredArg[];
    /** Kept for existing readers: the latest action loaded for the LAST fiscal year in the window (FY end once complete). */
    as_of: string | null;
    /** The fiscal-year window the ranking covers (FY = Oct 1 to Sep 30). as_of is bounded by it. */
    window: { fy_from: number; fy_to: number; date_from: string | null; date_to: string | null; label: string; defaulted: boolean };
    /**
     * How current the award warehouse is (its latest loaded action date), independent of the window. Show THIS as data
     * freshness; null = the coverage clock could not be read (unknown, not stale).
     */
    data_current_through: string | null;
    lag_note: string;
    /** Defense publication lag, only when a Defense office is in the returned rows; null otherwise. */
    defense_lag?: WarehouseDefenseLag | null;
    result_state?: 'unavailable' | 'not_reported';
    validation_error?: string;
    incomplete_reason?: string;
    scan_gib?: number;
  };
}

interface Row {
  office_key: string;
  award_count: number;
  transaction_count: number;
  obligated: number;
  top_naics: Array<{ code: string | null; obligated: number }> | null;
  example_awards: Array<{ award_id: string; obligated: number }> | null;
  counterparts: Array<{ key: string | null; obligated: number }> | null;
  top_places: Array<{ city: string | null; state: string | null; obligated: number }> | null;
  total_obligated: number;
  total_awards: number;
  total_offices: number;
  as_of: unknown;
  scope_cities: Array<{ city: string; obligated: number; award_count: number }> | null;
}

const LAG_NOTE =
  'Source: USASpending contract actions in the Mindy BigQuery warehouse (prime contracts only; ingested weekly). ' +
  'as_of is the latest action date loaded for the last fiscal year in the window, not today; data_current_through is how current the warehouse is.';

/**
 * Office key expressions per ranking role. A fixed whitelist: no user text reaches SQL structure.
 *
 * Byte budget (measured 2026-11-14 by dry run over FY2024-FY2026). The table is partitioned by
 * fiscal_year and clustered by recipient, so a state/city/NAICS filter prunes NOTHING and every
 * referenced column is read in full for each partition: award_id 0.99 GiB, naics_description
 * 0.96, funding_office 0.78, awarding_office 0.78, awarding_sub_agency 0.71, awarding_agency
 * 0.70, recipient_name 0.70, piid 0.53, pop_city 0.45, awarding_office_code 0.42, obligation
 * 0.42, action_date 0.42, naics_code 0.30, pop_state 0.30. Reading every display column in one
 * scan is ~10 GiB, over the 5 GiB runtime ceiling. So the ranking scan reads only keys, codes
 * and amounts (~3.7 GiB for three FYs), and names are resolved afterwards for the few ranked
 * keys from one partition at a time (resolveNames, ~0.9 GiB per partition).
 */
const ROLE_SQL = {
  awarding: {
    key: `IFNULL(NULLIF(TRIM(awarding_office_code), ''), '${NOT_REPORTED}')`,
    cp: "NULLIF(TRIM(funding_office), '')",
  },
  funding: {
    key: `IFNULL(NULLIF(TRIM(funding_office), ''), '${NOT_REPORTED}')`,
    cp: "NULLIF(TRIM(awarding_office_code), '')",
  },
} as const;

const CITY_EXPR = "UPPER(REGEXP_REPLACE(TRIM(IFNULL(pop_city, '')), r'\\s+', ' '))";

export function buildBuyingOfficesQuery(opts: {
  role: 'awarding' | 'funding';
  hasState: boolean;
  hasCities: boolean;
  hasNaics: boolean;
  hasPsc: boolean;
  windowSql: string;
}): string {
  const r = ROLE_SQL[opts.role];
  // Scope filters sit INSIDE `base`, before any ranking or LIMIT (rank-then-filter rule).
  const where = [opts.windowSql];
  if (opts.hasState) where.push('pop_state = @state');
  if (opts.hasCities) where.push(`${CITY_EXPR} IN UNNEST(@cities)`);
  if (opts.hasNaics) where.push("EXISTS (SELECT 1 FROM UNNEST(@naics) p WHERE STARTS_WITH(IFNULL(naics_code, ''), p))");
  if (opts.hasPsc) where.push("EXISTS (SELECT 1 FROM UNNEST(@psc) p WHERE STARTS_WITH(UPPER(IFNULL(psc_code, '')), p))");
  return `
WITH base AS (
  SELECT
    ${r.key} AS office_key,
    ${r.cp} AS cp_key,
    award_id, naics_code,
    ${CITY_EXPR} AS city,
    pop_state,
    obligation_amount AS obl
  FROM ${AWARDS_TABLE}
  WHERE ${where.join('\n    AND ')}
),
offices AS (
  SELECT office_key, COUNT(DISTINCT award_id) AS award_count, COUNT(*) AS transaction_count, SUM(obl) AS obligated
  FROM base GROUP BY office_key
),
ranked AS (SELECT * FROM offices ORDER BY obligated DESC LIMIT @limit),
naics AS (
  SELECT office_key, ARRAY_AGG(STRUCT(naics_code AS code, o AS obligated) ORDER BY o DESC LIMIT 3) AS top_naics
  FROM (SELECT b.office_key, b.naics_code, SUM(b.obl) AS o FROM base b JOIN ranked USING (office_key) GROUP BY 1, 2)
  GROUP BY office_key
),
awards AS (
  SELECT office_key, ARRAY_AGG(STRUCT(award_id, o AS obligated) ORDER BY o DESC LIMIT 3) AS example_awards
  FROM (SELECT b.office_key, b.award_id, SUM(b.obl) AS o FROM base b JOIN ranked USING (office_key)
        WHERE b.award_id IS NOT NULL GROUP BY 1, 2)
  GROUP BY office_key
),
counterparts AS (
  SELECT office_key, ARRAY_AGG(STRUCT(cp_key AS key, o AS obligated) ORDER BY o DESC LIMIT 3) AS counterparts
  FROM (SELECT b.office_key, b.cp_key, SUM(b.obl) AS o FROM base b JOIN ranked USING (office_key) GROUP BY 1, 2)
  GROUP BY office_key
),
places AS (
  SELECT office_key, ARRAY_AGG(STRUCT(city, state, o AS obligated) ORDER BY o DESC LIMIT 3) AS top_places
  FROM (SELECT b.office_key, NULLIF(b.city, '') AS city, b.pop_state AS state, SUM(b.obl) AS o
        FROM base b JOIN ranked USING (office_key) GROUP BY 1, 2, 3)
  GROUP BY office_key
),
tot AS (
  SELECT SUM(obl) AS total_obligated, COUNT(DISTINCT award_id) AS total_awards, COUNT(DISTINCT office_key) AS total_offices
  FROM base
),
city_tot AS (
  SELECT ARRAY_AGG(STRUCT(city, o AS obligated, n AS award_count) ORDER BY o DESC LIMIT 50) AS scope_cities
  FROM (SELECT city, SUM(obl) AS o, COUNT(DISTINCT award_id) AS n FROM base GROUP BY city)
),
fresh AS (
  -- Warehouse freshness from ONE partition (cheap): the latest action date loaded for the window's last FY.
  SELECT MAX(action_date) AS as_of FROM ${AWARDS_TABLE} WHERE fiscal_year = @fyTo
)
SELECT ranked.*, naics.top_naics, awards.example_awards, counterparts.counterparts, places.top_places,
  tot.total_obligated, tot.total_awards, tot.total_offices, fresh.as_of, city_tot.scope_cities
FROM ranked
LEFT JOIN naics USING (office_key)
LEFT JOIN awards USING (office_key)
LEFT JOIN counterparts USING (office_key)
LEFT JOIN places USING (office_key)
CROSS JOIN tot
CROSS JOIN city_tot
CROSS JOIN fresh
ORDER BY ranked.obligated DESC`;
}

/** Name lookup for awarding-office codes, one fiscal-year partition per query. */
export function buildOfficeNameQuery(): string {
  // One row per (code, name, agency, sub_agency) with its row count: the identity is decided by
  // voteOfficeIdentity, never ANY_VALUE (which mixed agencies across rows — 70B01C read as the FTC).
  return `SELECT awarding_office_code AS code, awarding_office AS name,
  awarding_agency AS agency, awarding_sub_agency AS sub_agency, COUNT(*) AS n
FROM ${AWARDS_TABLE}
WHERE fiscal_year = @fy AND awarding_office_code IN UNNEST(@codes)
GROUP BY 1, 2, 3, 4`;
}

/** Agency lookup for funding-office names, one fiscal-year partition per query. */
export function buildFundingAgencyQuery(): string {
  return `SELECT funding_office AS name, ANY_VALUE(funding_agency) AS agency
FROM ${AWARDS_TABLE}
WHERE fiscal_year = @fy AND funding_office IN UNNEST(@names)
GROUP BY 1`;
}

interface NameRow {
  code?: string | null; name: string | null; agency: string | null; sub_agency?: string | null;
  /** Office rows only: vote counts per (name, agency, sub_agency). */
  n?: number | string;
  identity_basis?: OfficeIdentityBasis;
  agency_share?: number;
}

/**
 * Resolve names for a small set of keys, newest partition first, stopping once all are found.
 * Names are display data: a failed lookup keeps the ranking and is noted; it never voids it.
 */
async function resolveNames(
  kind: 'office' | 'funding',
  keys: string[],
  fyFrom: number,
  fyTo: number,
  deps?: ScopedAggregateDeps,
): Promise<{ map: Map<string, NameRow>; failed: boolean }> {
  const map = new Map<string, NameRow>();
  let failed = false;
  let missing = [...new Set(keys.filter((k) => k && k !== NOT_REPORTED))];
  for (let fy = fyTo; fy >= fyFrom && missing.length; fy--) {
    const sorted = [...missing].sort();
    const outcome = await runScopedAggregate<NameRow>(
      kind === 'office'
        ? { cacheKey: `ask:office-names:v2:${fy}:${sorted.join('|')}`, query: buildOfficeNameQuery(), params: { fy, codes: sorted }, tool: 'get_buying_offices', family: 'office_names' }
        : { cacheKey: `ask:funding-agency:v1:${fy}:${sorted.join('|')}`, query: buildFundingAgencyQuery(), params: { fy, names: sorted }, tool: 'get_buying_offices', family: 'funding_agency' },
      deps,
    );
    if (outcome.status !== 'ok') {
      failed = true;
      break;
    }
    if (kind === 'office') {
      for (const [code, id] of voteOfficeIdentity(outcome.rows.map((r) => ({ code: r.code ?? null, name: r.name, agency: r.agency, sub_agency: r.sub_agency ?? null, n: r.n ?? 1 })))) {
        if (!map.has(code)) map.set(code, { code, name: id.name, agency: id.agency, sub_agency: id.sub_agency, identity_basis: id.identity_basis, agency_share: id.agency_share });
      }
    } else {
      for (const r of outcome.rows) {
        if (r.name && !map.has(r.name)) map.set(r.name, r);
      }
    }
    missing = missing.filter((k) => !map.has(k));
  }
  return { map, failed };
}

function awardUrl(id: string): string {
  return `https://www.usaspending.gov/award/${encodeURIComponent(id)}`;
}

/** USASpending award ids are CONT_AWD_<PIID>_<AGENCY>_<PARENT PIID>_<AGENCY>; the PIID is the 3rd segment. */
export function piidFromAwardId(id: string): string | null {
  const m = /^CONT_(?:AWD|IDV)_([^_]+)_/.exec(id);
  return m ? m[1] : null;
}

function isDodOffice(agency: string | null | undefined): boolean {
  return /department of defense/i.test(agency ?? '');
}

export async function getBuyingOffices(
  input: BuyingOfficesInput,
  deps?: ScopedAggregateDeps,
  now: Date = new Date(),
  directory?: {
    lookup: (codes: string[]) => Promise<{ names: Map<string, DirectoryOfficeName>; failed: boolean }>;
  },
  coverage: () => Promise<AwardsWarehouseCoverage | null> = loadAwardsWarehouseCoverage,
): Promise<BuyingOfficesResult> {
  const ignored: IgnoredArg[] = [];
  const st = normalizeStateArg(input.state);
  ignored.push(...st.ignored);
  // A single core `city` expands deterministically to every city within metro_radius_miles in the
  // requested state (Mindy's city list), so a metro never depends on which suburbs a model recalls.
  const explicitCities = normalizeCities(input.cities);
  const coreCities = normalizeCities(input.city);
  const radiusRaw = input.metro_radius_miles == null ? NaN : Number(input.metro_radius_miles);
  const radius = Number.isFinite(radiusRaw) && radiusRaw >= 0 ? Math.min(radiusRaw, 100) : DEFAULT_METRO_RADIUS_MILES;
  // acc7 R4: one city passed as `cities` WITH an explicit metro_radius_miles is a metro request too.
  // Before, it searched the city only while applied_filters still reported the radius (a filter
  // reported as applied that was not).
  const metroCore = coreCities.length === 1 ? coreCities[0]
    : !coreCities.length && explicitCities.length === 1 && input.metro_radius_miles != null ? explicitCities[0] : null;
  const metro = metroCore && radius > 0 ? expandMetroCities(metroCore, st.state ? [st.state] : [], radius) : null;
  // A metro is always pinned to one state: the expansion returns bare city NAMES, so without a state
  // filter they matched same-name cities nationwide (2026-11-15: a "Birmingham metro" total included
  // Leeds MA, Fairfield PA and Cordova AK). With no state given, the core city's only state is used;
  // an ambiguous core name (Birmingham: AL, IA, MI, NJ, OH) is not expanded at all.
  const state: string | null = st.state ?? metro?.state ?? null;
  const metroStatePinned = !st.state && !!metro;
  const metroAmbiguousStates = metroCore && radius > 0 && !st.state && !metro ? metroCoreStates(metroCore) : [];
  const requestedCities = Array.from(new Set([...coreCities, ...explicitCities]));
  const cities = metro ? Array.from(new Set([...metro.cities, ...requestedCities])) : requestedCities;
  const naics = normalizeNaicsPrefixes(input.naics);
  ignored.push(...naics.ignored);
  const psc = normalizePscPrefixes(input.psc);
  ignored.push(...psc.ignored);
  const fy = resolveFyWindow(input, now);
  ignored.push(...fy.ignored);
  let role: 'awarding' | 'funding' = 'awarding';
  if (input.rank_by === 'funding') role = 'funding';
  else if (input.rank_by != null && input.rank_by !== 'awarding') {
    ignored.push({ arg: 'rank_by', value: String(input.rank_by), reason: 'invalid_value', detail: 'allowed: awarding, funding' });
  }
  const limitRaw = typeof input.limit === 'number' ? input.limit : Number(input.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw >= 1 ? Math.min(Math.floor(limitRaw), 50) : 10;

  const applied: Record<string, unknown> = {
    window: windowLabel(fy.window),
    fiscal_year_from: fy.window.fy_from,
    fiscal_year_to: fy.window.fy_to,
    location_basis: 'place_of_performance',
    rank_by: role,
    limit,
  };
  if (fy.window.date_from) applied.date_from = fy.window.date_from;
  if (fy.window.date_to) applied.date_to = fy.window.date_to;
  if (state) applied.state = state;
  if (cities.length) {
    if (input.city != null) applied.city = coreCities;
    if (input.cities != null) applied.cities = explicitCities;
    if (metro) applied.metro = { core_city: metroCore, center: metro.center, state: metro.state, state_source: metroStatePinned ? 'core_city' : 'given', radius_miles: radius, cities_included: metro.cities.length };
  }
  if (input.metro_radius_miles != null) {
    if (metro || radius === 0) applied.metro_radius_miles = radius;
    else ignored.push({ arg: 'metro_radius_miles', value: String(input.metro_radius_miles), reason: 'unsupported_value', detail: metroAmbiguousStates.length > 1
      ? `the city name exists in several states (${metroAmbiguousStates.join(', ')}); pass state to expand one metro. The city was matched exactly`
      : 'a metro radius applies to one core city; the cities were matched exactly' });
  }
  if (naics.codes.length) applied.naics = naics.codes;
  if (psc.codes.length) applied.psc = psc.codes;

  const scope: BuyingOfficesResult['scope'] = {
    location_basis: 'place_of_performance',
    state,
    cities,
    naics: naics.codes,
    psc: psc.codes,
    window: windowLabel(fy.window),
    rank_by: role,
  };
  const notes: string[] = [
    'Location is PLACE OF PERFORMANCE. The source does not record where the awarding office sits, so an office located elsewhere is ranked here when the work it bought is performed here (see top_places).',
    role === 'awarding'
      ? 'Ranked by AWARDING (contracting) office. top_funding_offices names the customer organization whose money it was; the two often differ (a regional contracting center buying for a local command).'
      : 'Ranked by FUNDING office (the customer). top_awarding_offices names the contracting offices that bought for it. Funding offices carry no office code in the source.',
    'Dollars are net obligations inside the window (de-obligations subtract), not lifetime award values.',
    'This ranking does not include people, phone numbers, or email. A missing office name was not in the award record and is not filled in.',
  ];
  if (metroStatePinned && metro) notes.push(`No state was given; ${metroCore} is only in ${metro.state} in Mindy's city list, so the metro is ${metro.state} only.`);
  if (metroAmbiguousStates.length > 1) notes.push(`${metroCore} is a city name in ${metroAmbiguousStates.join(', ')}. No metro was expanded because no state was given; pass state for one metro.`);
  if (cities.length && !state) notes.push('City matched in every state because no state was given; pass state to disambiguate.');
  if (fy.window.defaulted) notes.push(`No window given: defaulted to the latest three complete fiscal years (${windowLabel(fy.window)}).`);

  // Warehouse freshness, separate from the window (Eric's EFS Digital chip read "as of 2026-09-30" = FY2026's end, while
  // the warehouse held actions through 2026-11-20). Soft read: an unreadable clock is unknown, never a stale date.
  const warehouse = await coverage().catch(() => null);
  const baseMeta = {
    source: 'BigQuery usaspending.awards (USASpending contract actions)',
    applied_filters: applied,
    ignored_args: ignored,
    window: {
      fy_from: fy.window.fy_from, fy_to: fy.window.fy_to,
      date_from: fy.window.date_from ?? null, date_to: fy.window.date_to ?? null,
      label: windowLabel(fy.window), defaulted: !!fy.window.defaulted,
    },
    data_current_through: warehouse?.clocks?.sourceActionMax ?? null,
    lag_note: LAG_NOTE,
  };

  if (!state && !naics.codes.length && !psc.codes.length) {
    return {
      scope,
      offices: [],
      totals: null,
      notes,
      validation_error: VALIDATION_ERROR,
      // _meta.validation_error makes the call non-billable (credit-integrity classifyBillingOutcome).
      _meta: { ...baseMeta, grounded: false, degraded: false, count: 0, as_of: null, result_state: 'not_reported', validation_error: VALIDATION_ERROR },
    };
  }

  const query = buildBuyingOfficesQuery({
    role,
    hasState: !!state,
    hasCities: cities.length > 0,
    hasNaics: naics.codes.length > 0,
    hasPsc: psc.codes.length > 0,
    windowSql: windowPredicate(fy.window),
  });
  const params: Record<string, unknown> = { ...windowParams(fy.window), limit };
  if (state) params.state = state;
  if (cities.length) params.cities = cities;
  if (naics.codes.length) params.naics = naics.codes;
  if (psc.codes.length) params.psc = psc.codes;

  const cacheKey = `ask:buying-offices:v2:${role}:${state ?? '-'}:${cities.join('|') || '-'}:${naics.codes.join('|') || '-'}:${psc.codes.join('|') || '-'}:${fy.window.fy_from}-${fy.window.fy_to}:${fy.window.date_from ?? ''}:${fy.window.date_to ?? ''}:${limit}`;
  const outcome = await runScopedAggregate<Row>({ cacheKey, query, params, tool: 'get_buying_offices', family: `buying_offices_${role}` }, deps);

  if (outcome.status === 'too_broad') {
    return {
      scope,
      offices: [],
      totals: null,
      notes: [...notes, `Scope too broad to scan safely (${outcome.gib.toFixed(1)} GiB). Narrow the fiscal-year window (for example one or two fiscal years). This is NOT a zero.`],
      _meta: { ...baseMeta, grounded: false, degraded: true, count: 0, as_of: null, result_state: 'unavailable', incomplete_reason: 'scope_too_broad', scan_gib: round2(outcome.gib) },
    };
  }
  if (outcome.status === 'failed') {
    return {
      scope,
      offices: [],
      totals: null,
      notes: [...notes, 'The award warehouse could not be queried. This is NOT a zero; retry later.'],
      _meta: { ...baseMeta, grounded: false, degraded: true, count: 0, as_of: null, result_state: 'unavailable', incomplete_reason: outcome.reason },
    };
  }

  const rows = outcome.rows;
  const first = rows[0];

  // Names for the ranked keys and their counterparts (display only).
  const officeCodes = role === 'awarding'
    ? rows.map((r) => r.office_key)
    : rows.flatMap((r) => (r.counterparts ?? []).map((c) => c.key ?? ''));
  const officeNames = officeCodes.length ? await resolveNames('office', officeCodes, fy.window.fy_from, fy.window.fy_to, deps) : { map: new Map<string, NameRow>(), failed: false };
  const fundingAgencies = role === 'funding' && rows.length
    ? await resolveNames('funding', rows.map((r) => r.office_key), fy.window.fy_from, fy.window.fy_to, deps)
    : { map: new Map<string, NameRow>(), failed: false };
  if (officeNames.failed || fundingAgencies.failed) notes.push('Some office names or agencies could not be looked up; codes and dollars are unaffected.');

  const unnamedCodes = role === 'awarding'
    ? rows
      .map((r) => r.office_key)
      .filter((k): k is string => !!k && k !== NOT_REPORTED && !officeNames.map.get(k)?.name)
    : [];
  let directoryNames = new Map<string, DirectoryOfficeName>();
  if (directory && unnamedCodes.length) {
    try {
      const looked = await directory.lookup([...new Set(unnamedCodes.map((c) => c.toUpperCase()))]);
      directoryNames = looked.names;
      if (looked.failed) {
        notes.push('The buying-office directory could not be read. Codes without an award-record name stay unnamed.');
      }
    } catch {
      notes.push('The buying-office directory could not be read. Codes without an award-record name stay unnamed.');
    }
  }

  const totalObl = first ? num(first.total_obligated) : 0;
  const offices: BuyingOfficeRow[] = rows.map((r, i) => {
    const key = r.office_key === NOT_REPORTED ? null : r.office_key;
    const named = role === 'awarding' && key ? officeNames.map.get(key) : undefined;
    const fundingNamed = role === 'funding' && key ? fundingAgencies.map.get(key) : undefined;
    const fromDirectory = role === 'awarding' && key ? directoryNames.get(key.toUpperCase()) ?? null : null;
    const reportedName = role === 'awarding' ? (named?.name ?? fromDirectory?.name ?? null) : key;
    const nameProvenance: BuyingOfficeRow['name_provenance'] = !key
      ? 'not_reported'
      : named?.name
        ? 'award_record'
        : fromDirectory?.source === 'sam_office_name'
          ? 'directory_sam'
          : fromDirectory?.source === 'fpds_office_name'
            ? 'directory_fpds'
            : reportedName
              ? 'award_record'
              : 'code_only';
    const row: BuyingOfficeRow = {
      rank: i + 1,
      office_name: nameProvenance === 'code_only' ? null : reportedName,
      name_provenance: nameProvenance,
      office_code: role === 'awarding' ? key : null,
      office_code_type: role === 'awarding' && key ? (isDodOffice(named?.agency) ? 'dodaac' : 'agency_office_code') : null,
      agency: role === 'awarding' ? (named?.agency ?? null) : (fundingNamed?.agency ?? null),
      sub_agency: role === 'awarding' ? (named?.sub_agency ?? null) : null,
      // 'conflicting' = the code's rows name different agencies with no clear majority: agency unknown.
      ...(role === 'awarding' && named?.identity_basis ? { agency_identity: { basis: named.identity_basis, share: named.agency_share ?? null } } : {}),
      award_count: num(r.award_count),
      transaction_count: num(r.transaction_count),
      obligated: round2(num(r.obligated)),
      share_pct: totalObl ? round2((num(r.obligated) / totalObl) * 100) : 0,
      top_naics: (r.top_naics ?? []).map((n) => ({ code: n.code, obligated: round2(num(n.obligated)) })),
      example_awards: (r.example_awards ?? []).map((a) => ({ award_id: a.award_id, piid: piidFromAwardId(a.award_id), obligated: round2(num(a.obligated)), url: awardUrl(a.award_id) })),
      top_places: (r.top_places ?? []).map((p) => ({ city: p.city, state: p.state, obligated: round2(num(p.obligated)) })),
    };
    if (role === 'awarding') {
      row.top_funding_offices = (r.counterparts ?? []).map((c) => ({ name: c.key, obligated: round2(num(c.obligated)) }));
    } else {
      row.top_awarding_offices = (r.counterparts ?? []).map((c) => {
        const n = c.key ? officeNames.map.get(c.key) : undefined;
        return { code: c.key, name: n?.name ?? null, agency: n?.agency ?? null, obligated: round2(num(c.obligated)) };
      });
    }
    return row;
  });

  const namedFromDirectory = offices.filter((o) => o.name_provenance === 'directory_sam' || o.name_provenance === 'directory_fpds').length;
  if (namedFromDirectory > 0) {
    notes.push(`${namedFromDirectory} office name(s) came from the buying-office directory (SAM current name, otherwise the FPDS historical name). No contact was added.`);
  }

  const result: BuyingOfficesResult = {
    scope,
    offices,
    totals: first
      ? {
          obligated: round2(totalObl),
          award_count: num(first.total_awards),
          office_count: num(first.total_offices),
          offices_returned: offices.length,
          returned_share_pct: totalObl ? round2((rows.reduce((s, o) => s + num(o.obligated), 0) / totalObl) * 100) : 0,
        }
      : null,
    notes,
    _meta: {
      ...baseMeta,
      grounded: offices.length > 0,
      degraded: false,
      count: offices.length,
      as_of: first ? bqDateString(first.as_of) : null,
      // Evidence: a Defense office (or a Defense awarding office) in the rows this tool returned.
      defense_lag: (() => {
        const dod = offices.find((o) => isDodAgency(o.agency) || isDodAgency(o.sub_agency)
          || (o.top_awarding_offices ?? []).some((t) => isDodAgency(t.agency)));
        return warehouseDefenseLag({
          fyFrom: fy.window.fy_from, fyTo: fy.window.fy_to, dateFrom: fy.window.date_from, dateTo: fy.window.date_to,
          asOf: first ? bqDateString(first.as_of) : null, now,
          defenseEvidence: dod ? `Defense office in results: ${dod.office_name || dod.agency || 'unnamed'}` : null,
        });
      })(),
    },
  };
  // The TOTALS cover every office in scope, the rows only the returned page. With no Defense office on a PARTIAL page,
  // Defense dollars may still be in the totals, so the lag cannot be ruled out: drop defense_lag (=> applies
  // 'unknown', hedged) instead of a null that reads as "checked, no Defense" (Codex on #2648). Reading the agencies of
  // the whole scope would add a full awarding_agency column scan to a query near its byte ceiling.
  // A window that ends before the delay rules it out from the dates alone, partial page or not (#3081).
  const windowReachesLag = windowReachesDefenseLag({ fyFrom: fy.window.fy_from, fyTo: fy.window.fy_to, dateFrom: fy.window.date_from, dateTo: fy.window.date_to, now });
  if (result._meta.defense_lag === null && windowReachesLag && first && offices.length < num(first.total_offices)) {
    delete (result._meta as Record<string, unknown>).defense_lag;
  }
  if (cities.length) {
    const seen = new Map((first?.scope_cities ?? []).map((c) => [c.city, c]));
    result.cities_matched = cities
      .filter((c) => seen.has(c))
      .map((c) => ({ city: c, obligated: round2(num(seen.get(c)!.obligated)), award_count: num(seen.get(c)!.award_count) }));
    // Report only the cities the caller NAMED; metro-expansion towns with no awards are expected.
    result.cities_without_rows = requestedCities.filter((c) => !seen.has(c));
    if (result.cities_without_rows.length && offices.length) {
      notes.push(`Checked, no awards in scope performed in: ${result.cities_without_rows.join(', ')} (the city must match the place-of-performance city spelling).`);
    }
  }
  return result;
}
