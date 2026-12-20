/**
 * Congressional district contracting profile: what federal CONTRACT money flows into one
 * district, year by year, who buys it, who wins it, in which industries, and how much of it goes
 * to small, 8(a), minority-owned and Black American-owned firms, with the data's own coverage
 * reported beside every number. Generic for any district; not tied to any one study.
 *
 * Reads the clustered rollups `district_annual` and `district_top` (tasks/district-profile/03),
 * never `awards` at request time. Until those tables are built the profile is `unavailable`
 * with the reason, never a set of zeros.
 *
 * Two sides are kept apart and never added together:
 *   place_of_performance  where the work is done
 *   recipient_location    where the contractor is registered
 * One basis per request: `current` (today's boundaries for every year, the default) or `original`
 * (the district reported at award).
 */

import { bqJobOptions, bqQuery, bqTableRows, BQ_TABLES } from '@/lib/bigquery/client';
import type { CongressionalDistrict, DistrictBasis } from '@/lib/usaspending/congressional-district';
import {
  DISTRICT_ANNUAL_TABLE, DISTRICT_TOP_TABLE, FLAG_MEASURES, NOT_LOADED, NOT_REPORTED, TOP_PER_YEAR,
  type FlagMeasure, type TopDimension,
} from './rollup-sql';

export type ProfileSide = 'pop' | 'recipient';

export interface AnnualRow {
  side: ProfileSide;
  district: string;
  fiscal_year: number;
  obligations: number;
  txn_count: number;
  award_count: number;
  built_at?: string | null;
  [measure: `${string}_obl`]: number;
}

export interface TopRow {
  side: ProfileSide;
  dim: TopDimension;
  key: string;
  label: string | null;
  obligations: number;
  award_count_sum: number;
  years_in_top: number;
}

export interface ShareMeasure {
  /** Obligations where the fact is TRUE. */
  obligations: number;
  /** Obligations where the fact is known (TRUE or FALSE). */
  known_obligations: number;
  /** obligations ÷ known_obligations, or null when nothing is known. */
  share_of_known: number | null;
  /** known_obligations ÷ the district's total, or null when the total is not positive. */
  coverage: number | null;
}

export interface RankedItem {
  key: string;
  label: string | null;
  obligations: number;
  share_of_district: number | null;
  /** Sum of each year's distinct award count: an award active in two years counts twice. */
  award_count_sum: number;
}

export interface SideProfile {
  side: ProfileSide;
  meaning: string;
  total_obligations: number;
  annual: Array<{ fiscal_year: number; obligations: number; award_count: number; txn_count: number }>;
  participation: Record<FlagMeasure, ShareMeasure & { annual: Array<{ fiscal_year: number } & ShareMeasure> }>;
  top_agencies: RankedItem[];
  top_sub_agencies: RankedItem[];
  top_recipients: RankedItem[];
  top_naics: RankedItem[];
  set_asides: RankedItem[];
  rank_in_state: { rank: number; of: number } | null;
  coverage: Array<{
    fiscal_year: number;
    state_total: number;
    assigned_to_a_district: number;
    district_not_reported: number;
    not_yet_loaded: number;
    /** assigned ÷ state total: how much of the state's money this basis can place in a district. */
    assigned_share: number | null;
  }>;
}

export interface DistrictProfile {
  status: 'grounded' | 'unavailable';
  reason?: string;
  district: { state: string; district: string; label: string; at_large: boolean };
  basis: DistrictBasis;
  basis_meaning: string;
  fiscal_years: { from: number; to: number };
  place_of_performance?: SideProfile;
  recipient_location?: SideProfile;
  data_quality: string[];
  sources: Array<{ name: string; detail: string }>;
  built_at: string | null;
}

export const SIDE_MEANING: Record<ProfileSide, string> = {
  pop: 'Place of performance: where the contracted work is done.',
  recipient: "Recipient location: the contractor's registered address.",
};

export const BASIS_MEANING: Record<DistrictBasis, string> = {
  current: "Today's congressional district boundaries applied to every year (USAspending's current-district mapping).",
  original: 'The district reported when each transaction was recorded; boundaries change between Congresses.',
};

export const SOURCES: DistrictProfile['sources'] = [
  {
    name: 'USAspending bulk Contracts_PrimeTransactions (FPDS contract actions)',
    detail: 'Obligations, agency, recipient, NAICS and set-aside per transaction; congressional districts (current and original) for place of performance and recipient; contracting officer business-size determination; 8(a), minority-owned, Black American-owned, woman-owned, SDVOSB and HUBZone flags as reported on the action.',
  },
  {
    name: 'Mindy warehouse (BigQuery usaspending.awards + award_district_facts)',
    detail: 'Weekly-ingested transactions with FPDS corrections re-pulled for the trailing window, rolled up into district_annual and district_top.',
  },
];

export const DATA_QUALITY_NOTES: readonly string[] = [
  'Contracts only: grants, loans and other assistance are not included.',
  'Obligations are net of deobligations, so a year can be lower than the work done, and a top item can shrink.',
  'Ownership flags (8(a), minority-owned, Black American-owned, woman-owned, SDVOSB, HUBZone) are the contractor representations recorded on each action; small business is the contracting officer\'s size determination. A share is of the money where the fact is known; coverage says how much that was.',
  'Place of performance and recipient location are separate views of the same money. Never add them.',
  `Top lists sum each year's top ${TOP_PER_YEAR} per dimension; an item outside a year's top ${TOP_PER_YEAR} is not counted for that year.`,
  'Recipients are rolled up to the parent company when the parent is reported.',
];

const r2 = (n: number) => Math.round(n * 100) / 100;
const ratio = (a: number, b: number): number | null => (b > 0 ? Math.round((a / b) * 10000) / 10000 : null);
const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number((v as { value?: unknown })?.value ?? v);
  return Number.isFinite(n) ? n : 0;
};

function shareOf(rows: AnnualRow[], key: FlagMeasure, total: number): ShareMeasure {
  const obligations = r2(rows.reduce((s, r) => s + num(r[`${key}_obl`]), 0));
  const known = r2(rows.reduce((s, r) => s + num(r[`${key}_known_obl`]), 0));
  return { obligations, known_obligations: known, share_of_known: ratio(obligations, known), coverage: ratio(known, total) };
}

function ranked(rows: TopRow[], dim: TopDimension, total: number, topN: number): RankedItem[] {
  return rows
    .filter((r) => r.dim === dim)
    .sort((a, b) => num(b.obligations) - num(a.obligations) || a.key.localeCompare(b.key))
    .slice(0, topN)
    .map((r) => ({
      key: r.key,
      label: r.label,
      obligations: r2(num(r.obligations)),
      share_of_district: ratio(num(r.obligations), total),
      award_count_sum: num(r.award_count_sum),
    }));
}

/** Pure: compose one side from the state's annual rows and the district's top rows. */
export function composeSide(input: {
  side: ProfileSide;
  district: string;
  fromFy: number;
  toFy: number;
  stateAnnual: AnnualRow[];
  top: TopRow[];
  topN: number;
}): SideProfile {
  const { side, district, fromFy, toFy, topN } = input;
  const state = input.stateAnnual.filter((r) => r.side === side && r.fiscal_year >= fromFy && r.fiscal_year <= toFy);
  const mine = state.filter((r) => r.district === district);
  const years = Array.from({ length: toFy - fromFy + 1 }, (_, i) => fromFy + i);
  const total = r2(mine.reduce((s, r) => s + num(r.obligations), 0));

  const annual = years.map((fy) => {
    const r = mine.find((x) => x.fiscal_year === fy);
    return { fiscal_year: fy, obligations: r2(num(r?.obligations)), award_count: num(r?.award_count), txn_count: num(r?.txn_count) };
  });

  const participation = Object.fromEntries(FLAG_MEASURES.map((m) => {
    const window = shareOf(mine, m.key, total);
    const perYear = years.map((fy) => {
      const rows = mine.filter((x) => x.fiscal_year === fy);
      return { fiscal_year: fy, ...shareOf(rows, m.key, rows.reduce((s, r) => s + num(r.obligations), 0)) };
    });
    return [m.key, { ...window, annual: perYear }];
  })) as SideProfile['participation'];

  const totals = new Map<string, number>();
  for (const r of state) {
    if (r.district === NOT_LOADED || r.district === NOT_REPORTED) continue;
    totals.set(r.district, (totals.get(r.district) ?? 0) + num(r.obligations));
  }
  const order = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const at = order.findIndex(([d]) => d === district);

  const coverage = years.map((fy) => {
    const rows = state.filter((r) => r.fiscal_year === fy);
    const sum = (pred: (d: string) => boolean) => r2(rows.filter((r) => pred(r.district)).reduce((s, r) => s + num(r.obligations), 0));
    const stateTotal = sum(() => true);
    const assigned = sum((d) => d !== NOT_LOADED && d !== NOT_REPORTED);
    return {
      fiscal_year: fy,
      state_total: stateTotal,
      assigned_to_a_district: assigned,
      district_not_reported: sum((d) => d === NOT_REPORTED),
      not_yet_loaded: sum((d) => d === NOT_LOADED),
      assigned_share: ratio(assigned, stateTotal),
    };
  });

  const top = input.top.filter((r) => r.side === side);
  return {
    side,
    meaning: SIDE_MEANING[side],
    total_obligations: total,
    annual,
    participation,
    top_agencies: ranked(top, 'agency', total, topN),
    top_sub_agencies: ranked(top, 'sub_agency', total, topN),
    top_recipients: ranked(top, 'recipient', total, topN),
    top_naics: ranked(top, 'naics', total, topN),
    set_asides: ranked(top, 'set_aside', total, topN),
    rank_in_state: at >= 0 ? { rank: at + 1, of: order.length } : null,
    coverage,
  };
}

/** Coverage problems worth saying out loud, computed from the composed sides. */
export function coverageWarnings(sides: SideProfile[], input: { stateTxns: ReadonlySet<string> }): string[] {
  const out: string[] = [];
  for (const s of sides) {
    const name = s.side === 'pop' ? 'place of performance' : 'recipient location';
    const notLoaded = s.coverage.filter((c) => c.not_yet_loaded > 0 && c.state_total > 0 && c.not_yet_loaded / c.state_total >= 0.01);
    if (notLoaded.length) {
      out.push(`${name}: district facts are not loaded yet for part of the state in FY${notLoaded.map((c) => c.fiscal_year).join(', FY')}; those dollars are not in any district.`);
    }
    const low = s.coverage.filter((c) => c.assigned_share !== null && c.assigned_share < 0.95);
    if (low.length) {
      out.push(`${name}: under 95% of the state's money could be placed in a district in FY${low.map((c) => `${c.fiscal_year} (${Math.round((c.assigned_share ?? 0) * 100)}%)`).join(', FY')}.`);
    }
    // A year is "not loaded" only when the state has no transactions at all; net $0 after
    // deobligations is a real (if rare) value, not a gap.
    const stateEmpty = s.coverage.filter((c) => !input.stateTxns.has(`${s.side}:${c.fiscal_year}`));
    if (stateEmpty.length) {
      out.push(`${name}: the warehouse has no contract actions for the whole state in FY${stateEmpty.map((c) => c.fiscal_year).join(', FY')}; treat those years as not loaded, not as zero.`);
    }
    const empty = s.annual.filter((a) => a.txn_count === 0 && !stateEmpty.some((c) => c.fiscal_year === a.fiscal_year));
    if (empty.length) out.push(`${name}: no contract actions recorded for this district in FY${empty.map((a) => a.fiscal_year).join(', FY')}.`);
  }
  return out;
}

/** `side:fiscal_year` keys where the state has at least one transaction in the rollup. */
export function stateTxnYears(rows: AnnualRow[]): Set<string> {
  return new Set(rows.filter((r) => num(r.txn_count) > 0).map((r) => `${r.side}:${num(r.fiscal_year)}`));
}

export interface ProfileRequest {
  district: CongressionalDistrict;
  basis?: DistrictBasis;
  fromFy?: number;
  toFy?: number;
  topN?: number;
}

export const DEFAULT_FROM_FY = 2021;
export const DEFAULT_TO_FY = 2025;
export const MIN_FY = 2015;

/** Clamp and order the requested years; null when the range is unusable. */
export function resolveYears(fromFy: number | undefined, toFy: number | undefined, latestCompleteFy: number): { from: number; to: number } | null {
  const from = Math.trunc(fromFy ?? DEFAULT_FROM_FY);
  const to = Math.trunc(toFy ?? Math.min(DEFAULT_TO_FY, latestCompleteFy));
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to || from < MIN_FY || to > latestCompleteFy + 1) return null;
  if (to - from > 10) return null;
  return { from, to };
}

/** The current federal fiscal year minus one (FY starts Oct 1). */
export function latestCompleteFiscalYear(now: Date): number {
  const fy = now.getUTCMonth() >= 9 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  return fy - 1;
}

function header(req: ProfileRequest, basis: DistrictBasis, years: { from: number; to: number }) {
  return {
    district: { state: req.district.state, district: req.district.district, label: req.district.label, at_large: req.district.atLarge },
    basis,
    basis_meaning: BASIS_MEANING[basis],
    fiscal_years: years,
  };
}

/** Fetch + compose. Any table missing → unavailable with the reason; never zeros. */
export async function getDistrictContractingProfile(req: ProfileRequest, now: Date = new Date()): Promise<DistrictProfile> {
  const basis: DistrictBasis = req.basis ?? 'current';
  const topN = Math.min(Math.max(Math.trunc(req.topN ?? 10), 1), 25);
  const years = resolveYears(req.fromFy, req.toFy, latestCompleteFiscalYear(now))
    ?? { from: DEFAULT_FROM_FY, to: DEFAULT_TO_FY };
  const base = header(req, basis, years);

  const [annualRows, topRows] = await Promise.all([bqTableRows(DISTRICT_ANNUAL_TABLE), bqTableRows(DISTRICT_TOP_TABLE)]);
  if (annualRows === null || topRows === null || annualRows === 0) {
    return {
      status: 'unavailable',
      reason: 'The district rollups have not been built in the Mindy warehouse yet (tasks/district-profile). No numbers are shown rather than zeros.',
      ...base,
      data_quality: [...DATA_QUALITY_NOTES],
      sources: SOURCES,
      built_at: null,
    };
  }

  const params = { state: req.district.state, district: req.district.district, basis, from_fy: years.from, to_fy: years.to };
  const labels = (family: string) => bqJobOptions({ feature: 'district-profile', tool: 'get_district_contracting_profile', queryFamily: family, maximumBytesBilled: 1024 ** 3 });
  const measureCols = FLAG_MEASURES.flatMap((m) => [`SUM(${m.key}_obl) AS ${m.key}_obl`, `SUM(${m.key}_known_obl) AS ${m.key}_known_obl`]).join(', ');
  const [stateAnnual, top] = await Promise.all([
    bqQuery<AnnualRow>({
      query: `SELECT side, district, fiscal_year, SUM(obligations) AS obligations, SUM(txn_count) AS txn_count,
          SUM(award_count) AS award_count, ${measureCols}, CAST(MAX(built_at) AS STRING) AS built_at
        FROM ${BQ_TABLES.districtAnnual}
        WHERE state = @state AND basis = @basis AND fiscal_year BETWEEN @from_fy AND @to_fy
        GROUP BY side, district, fiscal_year`,
      params,
      ...labels('district-annual'),
    }),
    bqQuery<TopRow>({
      query: `SELECT side, dim, key,
          ARRAY_AGG(label IGNORE NULLS ORDER BY obligations DESC LIMIT 1)[SAFE_OFFSET(0)] AS label, SUM(obligations) AS obligations,
          SUM(award_count) AS award_count_sum, COUNT(*) AS years_in_top
        FROM ${BQ_TABLES.districtTop}
        WHERE state = @state AND district = @district AND basis = @basis AND fiscal_year BETWEEN @from_fy AND @to_fy
        GROUP BY side, dim, key
        QUALIFY ROW_NUMBER() OVER (PARTITION BY side, dim ORDER BY SUM(obligations) DESC, key) <= 25`,
      params,
      ...labels('district-top'),
    }),
  ]);

  const rows = stateAnnual.map((r) => ({ ...r, fiscal_year: num(r.fiscal_year) }));
  const sides = (['pop', 'recipient'] as const).map((side) => composeSide({
    side, district: req.district.district, fromFy: years.from, toFy: years.to, stateAnnual: rows, top, topN,
  }));
  const builtAt = rows.map((r) => r.built_at ?? '').sort().pop() || null;
  return {
    status: 'grounded',
    ...base,
    place_of_performance: sides[0],
    recipient_location: sides[1],
    data_quality: [...coverageWarnings(sides, { stateTxns: stateTxnYears(rows) }), ...DATA_QUALITY_NOTES],
    sources: SOURCES,
    built_at: builtAt,
  };
}
