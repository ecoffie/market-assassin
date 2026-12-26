/**
 * Past-contract (AWARD) search by LOCATION — the "what federal contracts were
 * awarded in <state>" lookup that Mindy was missing (it indexed awards by
 * agency/NAICS/company but not geography). Backed by USASpending
 * spending_by_award (the authoritative prime-award corpus; free upstream).
 *
 * Location is matched on PLACE OF PERFORMANCE by default (where the work is
 * done — the usual meaning of "contracts in Florida"), or RECIPIENT location
 * (the awardee's HQ state), or BOTH (union). USASpending ANDs its filters and
 * forbids mixing contract + IDV award-type groups in one request, so "both"
 * scopes — and IDV inclusion — are run as separate parallel requests and merged
 * + deduped here (same pattern as the SAM.gov parallel-NAICS rule).
 *
 * Place-of-performance state is an FPDS-required field, so it is well populated
 * on awards (unlike SAM opportunity notices, where pop_state is ~36% filled).
 */

import { awardRowStatus } from '@/lib/usaspending/award-status';
import { AWARD_SEARCH_NESTED_FIELDS, awardNaics, awardPopCity, awardPopDistrict, awardPopState, awardPsc, awardRecipientDistrict, awardRecipientState } from '@/lib/usaspending/award-search-fields';
import { districtFilterKey, type DistrictBasis } from '@/lib/usaspending/congressional-district';
import { isoDay } from '@/lib/usaspending/freshness';
import { CONTRACT_CODES, IDV_CODES } from '@/lib/usaspending/award-type-codes';
import { usaSpendingAwardingAgencyFilter } from '@/lib/usaspending/awarding-agency-filter';
import { expandUsaSpendingNaics, unrecognizedCatalogNaics } from '@/lib/usaspending/naics-filter';

const API_URL = 'https://api.usaspending.gov/api/v2/search/spending_by_award/';
const COUNT_URL = 'https://api.usaspending.gov/api/v2/search/spending_by_award_count/';

// CONTRACT_CODES / IDV_CODES: shared canonical groups (cannot mix in one call).

export type StateScope = 'pop' | 'recipient' | 'both';

export interface AwardsByLocationOptions {
  state?: string;                 // 2-letter code (normalized upstream)
  stateScope?: StateScope;        // default 'pop'
  /**
   * Two-digit congressional district inside `state` ("02", "00" at-large), parsed upstream by
   * parseCongressionalDistrict. Applied to the same scope as the state (pop / recipient / both).
   * Ignored without a state (USASpending rejects a district without one).
   */
  district?: string;
  /** 'current' (today's lines, default) or 'original' (the district reported at the time). */
  districtBasis?: DistrictBasis;
  naics?: string;                 // 6-digit exact or 2-5 digit prefix
  psc?: string;
  agency?: string;                // awarding agency name (military departments map to sub-tier)
  recipient?: string;             // recipient name keyword
  /**
   * Free-text keyword (USASpending `filters.keywords`, matched as one phrase against award
   * description, award id and recipient). When `piidPrefix` is also given the server query is the
   * prefix and this keyword is matched client-side against description + recipient (USASpending
   * ORs multiple keywords, so both cannot be sent together without losing the AND).
   */
  keyword?: string;
  /**
   * Contract-number (PIID) prefix, e.g. "W912EQ" (an office DoDAAC). Sent to USASpending as a
   * keyword (which matches award ids by prefix) and then enforced client-side: only rows whose
   * Award ID starts with the prefix are kept.
   */
  piidPrefix?: string;
  minValue?: number;
  dateFrom?: string;              // action-date lower bound (YYYY-MM-DD)
  dateTo?: string;
  includeIdv?: boolean;           // also return IDV vehicles (default false)
  limit?: number;                 // merged results returned (default 25, max 100)
}

export interface AwardRow {
  awardId: string;
  recipientName: string;
  recipientUei: string;
  awardAmount: number;
  description: string;
  startDate: string;
  endDate: string;
  agency: string;
  subAgency: string;
  awardingOffice: string;
  /** Source NAICS only — never stamped from the query filter. Empty when USASpending returns null. */
  naicsCode: string;
  naicsDescription: string;
  /** Source PSC only — never stamped from the query filter. */
  pscCode: string;
  pscDescription: string;
  /** Recipient HQ state. Empty when source null — do NOT treat popState as a substitute. */
  recipientState: string;
  /** Place of performance state (not recipient HQ). */
  popState: string;
  /** current / ended / not_started / unknown, from this award's own start/end (a holder is current only if current). */
  award_status?: 'current' | 'ended' | 'not_started' | 'unknown';
  /** Place of performance city (not recipient HQ). Empty when USASpending reports none. */
  popCity: string;
  /**
   * Place-of-performance district AS REPORTED ON THE AWARD (the lines in force at the time), two digits.
   * Present only when reported. Under a district_current search this can differ from the district searched
   * (redistricting): read `districtMatch` for the district the award was selected by.
   */
  popCongressionalDistrictOriginal?: string;
  /** Recipient-address district as reported on the award (original lines). Present only when reported. */
  recipientCongressionalDistrictOriginal?: string;
  /** Set by search_past_contracts when a congressional_district filter selected this row. */
  districtMatch?: DistrictMatch;
  awardType: string;
  generatedId: string;
  usaSpendingUrl: string;
  /** Exact filter the caller sent; not source evidence that the award carries this NAICS. */
  queriedNaics?: string;
  queriedPsc?: string;
}

/**
 * How a row relates to the congressional_district filter that selected it. `filter` is the district the
 * search matched on (on `basis` lines); `reported` is the district reported on the award at the time, on the
 * matched side. They differ when the award's location was redistricted (basis 'current').
 */
export interface DistrictMatch {
  /** The district searched, e.g. "NC-06". */
  filter: string;
  basis: DistrictBasis;
  /** Side the district was matched on. With 'both' the matching side is not known per row. */
  side: StateScope;
  /** Two-digit district reported on the award for that side (original lines); null when not reported or side is 'both'. */
  reported: string | null;
  /** true: reported differs from filter (redistricted). false: same. null: not reported, or side 'both'. */
  differs: boolean | null;
}

export interface AwardsByLocationResult {
  awards: AwardRow[];
  count: number;
  /**
   * Matching-award count from spending_by_award_count with the same filters, or null when that
   * count was not returned. Never a page length. spending_by_award has no total.
   */
  totalEstimate: number | null;
  /** True only when totalEstimate came from spending_by_award_count. */
  totalIsCount: boolean;
  requestsFired: number;
  degraded: boolean;
  /** How keyword / piid_prefix were applied (server-side vs client-side), for _meta.applied_filters. */
  textFilters?: {
    keyword?: { value: string; applied: 'server_keyword' | 'client_side_description_recipient' };
    piid_prefix?: { value: string; applied: 'server_keyword_plus_client_prefix_check' };
    /** Rows scanned server-side before client-side filtering (both-filter mode only). */
    scanned_rows?: number;
    /** True when the server-side scan stopped at the page cap with more rows remaining. */
    scan_truncated?: boolean;
  };
  /** Present when `opts.naics` was provided: which codes ran vs which could not be resolved. */
  naicsFilter?: {
    requested: string;
    applied: string[];
    unresolved: string[];
    expandedFrom?: Array<{ requested: string; expandedTo: string[] }>;
    /** True when every supplied NAICS token was unusable so USASpending was NOT queried. */
    notQueried?: boolean;
    /** Present when USASpending returned 0 awards and applied code(s) are not in the NAICS catalog. */
    unrecognizedCatalog?: string[];
  };
}

/** Pages scanned per request when a client-side keyword filter runs over a PIID-prefix query. */
export const PREFIX_SCAN_MAX_PAGES = 15;
const PREFIX_SCAN_PAGE_SIZE = 100;
const PREFIX_SCAN_BATCH = 5;

/** Normalize a PIID prefix; returns null when it is not a plausible prefix (2-17 alphanumerics). */
export function normalizePiidPrefix(raw: string | undefined | null): string | null {
  const v = String(raw ?? '').replace(/[\s-]/g, '').toUpperCase();
  return /^[A-Z0-9]{2,17}$/.test(v) ? v : null;
}

/**
 * Client-side keyword match used only in prefix+keyword mode: the whole phrase appears, or every
 * significant word (3+ chars) appears as a word prefix, in the description or recipient name.
 */
export function rowMatchesKeyword(row: Pick<AwardRow, 'description' | 'recipientName'>, keyword: string): boolean {
  const hay = `${row.description} ${row.recipientName}`.toLowerCase();
  const phrase = keyword.trim().toLowerCase();
  if (!phrase) return true;
  if (hay.includes(phrase)) return true;
  const words = phrase.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  if (!words.length) return false;
  // words contain only [a-z0-9] (split above), so no regex escaping is needed.
  return words.every((w) => new RegExp(`\\b${w}`).test(hay));
}

const FIELDS = [
  'Award ID',
  'Recipient Name',
  'Recipient UEI',
  'Award Amount',
  'Description',
  'Start Date',
  'End Date',
  'Awarding Agency',
  'Awarding Sub Agency',
  'Awarding Office',
  'NAICS Code',
  'NAICS Description',
  'Product or Service Code',
  'Product or Service Code Description',
  'Contract Award Type',
  'Recipient State Code',
  'Place of Performance State Code',
  // Current object-shaped names: the flat NAICS/PSC/recipient-state columns above return null (2026-11-28).
  ...AWARD_SEARCH_NESTED_FIELDS,
  // generated_internal_id is the id the award-detail API + /award/ deep link need
  // (generated_unique_award_id is null for contracts/IDVs). Request both.
  'generated_internal_id',
  'generated_unique_award_id',
];

interface FireResult {
  rows: AwardRow[];
  /** spending_by_award_count for these filters, or null when the count endpoint did not return one. */
  total: number | null;
  countIsExact: boolean;
  ok: boolean;
  scanned?: number;
  truncated?: boolean;
}

/**
 * spending_by_award's page has no total. The count endpoint uses the same filters and returns
 * bucket counts. A missing or failed count is null — never the page length.
 */
async function countMatchingAwards(filters: Record<string, unknown>, awardTypeCodes: string[]): Promise<number | null> {
  try {
    const resp = await fetch(COUNT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filters }),
    });
    if (!resp.ok) return null;
    const data = await resp.json() as { results?: Record<string, unknown> };
    const bucket = data.results;
    if (!bucket) return null;
    const idv = awardTypeCodes.some((c) => (IDV_CODES as readonly string[]).includes(c));
    const n = idv ? bucket.idvs : bucket.contracts;
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

/** USASpending spending_by_award often returns NAICS/PSC/office/state as null
 *  even when those columns were requested and the FILTER matched. Measured
 *  2026-09-20: naics=336612 returned awards with `NAICS Code: null` on every
 *  sampled row. Keep source fields empty when null — never stamp the filter into
 *  naicsCode/pscCode (that made query criteria look like award evidence). Carry
 *  the filter separately as queriedNaics/queriedPsc. popState is place of
 *  performance and must not be read as recipient HQ. */
export function mapAwardRow(
  c: Record<string, unknown>,
  filter: { naics?: string; psc?: string } = {},
): AwardRow {
  const gid = (c['generated_internal_id'] || c['generated_unique_award_id'] || '') as string;
  const awardId = (c['Award ID'] as string) || '';
  const naics = awardNaics(c);
  const psc = awardPsc(c);
  const sourceNaics = naics.code;
  const sourcePsc = psc.code;
  const qNaics = String(filter.naics || '').trim();
  const qPsc = String(filter.psc || '').trim().toUpperCase();
  return {
    awardId,
    recipientName: (c['Recipient Name'] as string) || '',
    recipientUei: (c['Recipient UEI'] as string) || '',
    awardAmount: parseFloat(c['Award Amount'] as string) || 0,
    description: (c['Description'] as string) || '',
    startDate: (c['Start Date'] as string) || '',
    endDate: (c['End Date'] as string) || '',
    agency: (c['Awarding Agency'] as string) || '',
    subAgency: (c['Awarding Sub Agency'] as string) || '',
    awardingOffice: (c['Awarding Office'] as string) || '',
    naicsCode: sourceNaics,
    naicsDescription: naics.description,
    pscCode: sourcePsc,
    pscDescription: psc.description,
    recipientState: awardRecipientState(c),
    popState: awardPopState(c),
    award_status: awardRowStatus((c['Start Date'] as string) || null, (c['End Date'] as string) || null),
    popCity: awardPopCity(c),
    ...(awardPopDistrict(c) ? { popCongressionalDistrictOriginal: awardPopDistrict(c) } : {}),
    ...(awardRecipientDistrict(c) ? { recipientCongressionalDistrictOriginal: awardRecipientDistrict(c) } : {}),
    awardType: (c['Contract Award Type'] as string) || '',
    generatedId: gid,
    usaSpendingUrl: gid
      ? `https://www.usaspending.gov/award/${gid}`
      : `https://www.usaspending.gov/keyword_search/${encodeURIComponent(awardId)}`,
    ...(qNaics ? { queriedNaics: qNaics } : {}),
    ...(qPsc ? { queriedPsc: qPsc } : {}),
  };
}

/** One spending_by_award POST for a single (award-type group, state filter). */
async function fireOne(
  awardTypeCodes: string[],
  locationFilter: Record<string, unknown> | null,
  opts: AwardsByLocationOptions,
  perRequestLimit: number,
): Promise<FireResult> {
  const filters: Record<string, unknown> = {
    award_type_codes: awardTypeCodes,
    award_amounts: [{ lower_bound: opts.minValue ?? 0 }],
  };

  if (opts.dateFrom || opts.dateTo) {
    filters.time_period = [{
      start_date: opts.dateFrom || '2000-01-01',
      end_date: opts.dateTo || isoDay(new Date()), // federal business day (US Eastern)
    }];
  }

  if (opts.naics) {
    // USASpending rejects 3- and 5-digit NAICS with HTTP 400; expand to official 4-/6-digit children.
    const expanded = expandUsaSpendingNaics(opts.naics);
    if (expanded.codes.length) filters.naics_codes = { require: expanded.codes };
  }
  // PSC on spending_by_award is a FLAT array of codes — NOT the { require: [...] } tiered form that
  // naics_codes takes. Passing { require: ['1385'] } 422s: "'1385' is not a valid type (array)"
  // (the tiered form wants an array-of-arrays hierarchy path). That 422 made the tool report
  // degraded=true and return empty for a valid PSC (FM-05, Eric/QA 2026-07-28 — psc 1385 EOD tools:
  // the flat form returns Parsons $106M / KBR $84M). Flat array is correct here.
  if (opts.psc) filters.psc_codes = [opts.psc.trim().toUpperCase()];
  if (opts.agency) filters.agencies = [usaSpendingAwardingAgencyFilter(opts.agency)];
  if (opts.recipient) filters.recipient_search_text = [opts.recipient.trim()];
  const prefix = normalizePiidPrefix(opts.piidPrefix);
  const keyword = opts.keyword?.trim() || '';
  // USASpending ORs entries in `keywords`, so prefix + keyword cannot both go server-side.
  // Prefix is the narrower, office-anchored key: send it, then match the keyword client-side.
  if (prefix) filters.keywords = [prefix];
  else if (keyword) filters.keywords = [keyword];
  if (locationFilter) Object.assign(filters, locationFilter);

  const scanMode = !!(prefix && keyword);
  const pageSize = scanMode ? PREFIX_SCAN_PAGE_SIZE : perRequestLimit;

  const fetchPage = async (page: number): Promise<{ rows: AwardRow[]; total: number | null; hasNext: boolean; ok: boolean }> => {
    const body = {
      filters,
      fields: FIELDS,
      page,
      limit: pageSize,
      sort: 'Award Amount',
      order: 'desc',
      subawards: false,
    };
    try {
      const resp = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!resp.ok) {
        console.error(`[usaspending:awards-search] ${resp.status} for ${JSON.stringify(awardTypeCodes)}`);
        return { rows: [], total: null, hasNext: false, ok: false };
      }
      const data = await resp.json();
      const mapFilter = opts.naics
        ? { ...opts, naics: expandUsaSpendingNaics(opts.naics).codes.join(', ') || opts.naics }
        : opts;
      const rows: AwardRow[] = (data.results || []).map((c: Record<string, unknown>) => mapAwardRow(c, mapFilter));
      return { rows, total: data.page_metadata?.total ?? null, hasNext: !!data.page_metadata?.hasNext, ok: true };
    } catch (err) {
      console.error('[usaspending:awards-search] fetch failed:', err);
      return { rows: [], total: null, hasNext: false, ok: false };
    }
  };

  const keepPrefix = (rows: AwardRow[]) => (prefix ? rows.filter((r) => r.awardId.toUpperCase().startsWith(prefix)) : rows);

  if (!scanMode) {
    const p = await fetchPage(1);
    if (!p.ok) return { rows: [], total: null, countIsExact: false, ok: false };
    const rows = keepPrefix(p.rows);
    // spending_by_award has no total. The count endpoint uses these same filters. A page length is not a count.
    const counted = await countMatchingAwards(filters, awardTypeCodes);
    const total = counted !== null && counted >= rows.length ? counted : null;
    return { rows, total, countIsExact: total !== null, ok: true };
  }

  // Scan mode: page the prefix population (batches of parallel pages), keep keyword matches.
  const kept: AwardRow[] = [];
  let scanned = 0;
  let anyOk = false;
  let more = true;
  let page = 1;
  while (more && page <= PREFIX_SCAN_MAX_PAGES) {
    const batch: number[] = [];
    for (let i = 0; i < PREFIX_SCAN_BATCH && page <= PREFIX_SCAN_MAX_PAGES; i++) batch.push(page++);
    const pages = await Promise.all(batch.map(fetchPage));
    more = false;
    for (const p of pages) {
      if (!p.ok) continue;
      anyOk = true;
      scanned += p.rows.length;
      kept.push(...keepPrefix(p.rows).filter((r) => rowMatchesKeyword(r, keyword)));
    }
    const last = pages[pages.length - 1];
    more = !!(last?.ok && last.hasNext);
  }
  if (!anyOk) return { rows: [], total: null, countIsExact: false, ok: false, scanned: 0, truncated: false };
  // A client-side keyword scan's kept length is not the matching total.
  return { rows: kept, total: null, countIsExact: false, ok: true, scanned, truncated: more };
}

export function locationFiltersFor(
  state: string | undefined,
  scope: StateScope,
  district?: string,
  basis: DistrictBasis = 'current',
): (Record<string, unknown> | null)[] {
  if (!state) return [null];
  // One district key per location object: USASpending rejects district_current + district_original together.
  const loc: Record<string, string> = { country: 'USA', state };
  if (district) loc[districtFilterKey(basis)] = district;
  const pop = { place_of_performance_locations: [{ ...loc }] };
  const rec = { recipient_locations: [{ ...loc }] };
  if (scope === 'recipient') return [rec];
  if (scope === 'both') return [pop, rec];
  return [pop];
}

/**
 * Search awarded prime contracts (and optionally IDV vehicles) filtered by
 * location + NAICS/PSC/agency/recipient/value/date. Fires one request per
 * (award-type group × state filter) and merges/dedupes by award id.
 */
export async function searchAwardsByLocation(opts: AwardsByLocationOptions = {}): Promise<AwardsByLocationResult> {
  const scope: StateScope = opts.stateScope ?? 'pop';
  const state = opts.state?.trim().toUpperCase() || undefined;
  const limit = Math.min(Math.max(opts.limit ?? 25, 1), 100);

  // If the caller supplied a NAICS filter that resolves to zero USASpending-valid codes (e.g. an
  // unknown 3-/5-digit prefix like "999"), never silently drop the filter into an unfiltered search
  // and never send a 400-ing 3-/5-digit code. Mark `naicsFilter.notQueried` so callers never report
  // this empty result as a settled zero.
  const rawNaics = opts.naics?.trim() || '';
  const naicsExp = rawNaics ? expandUsaSpendingNaics(rawNaics) : null;
  if (naicsExp && naicsExp.codes.length === 0) {
    const unresolved = naicsExp.unresolved.length > 0 ? naicsExp.unresolved : [rawNaics];
    return {
      awards: [],
      count: 0,
      totalEstimate: null,
      totalIsCount: false,
      requestsFired: 0,
      degraded: false,
      naicsFilter: {
        requested: rawNaics,
        applied: [],
        unresolved,
        notQueried: true,
      },
    };
  }

  const groups: string[][] = opts.includeIdv
    ? [[...CONTRACT_CODES], [...IDV_CODES]]
    : [[...CONTRACT_CODES]];
  const district = state ? opts.district?.trim() || undefined : undefined;
  const locFilters = locationFiltersFor(state, scope, district, opts.districtBasis ?? 'current');

  // Cartesian product of (award-type group × location filter). Fetch `limit`
  // from each so the merged top-N is complete after sorting.
  const jobs: Promise<FireResult>[] = [];
  for (const g of groups) {
    for (const loc of locFilters) {
      jobs.push(fireOne(g, loc, { ...opts, state }, limit));
    }
  }
  const results = await Promise.all(jobs);

  // Merge + dedupe by generatedId (fallback awardId). Keep the larger amount.
  const byId = new Map<string, AwardRow>();
  let anyOk = false;
  let scanned = 0;
  let scanTruncated = false;
  for (const r of results) {
    if (r.ok) anyOk = true;
    scanned += r.scanned ?? 0;
    if (r.truncated) scanTruncated = true;
    for (const row of r.rows) {
      const key = row.generatedId || row.awardId || `${row.recipientUei}:${row.awardAmount}`;
      const prev = byId.get(key);
      if (!prev || row.awardAmount > prev.awardAmount) byId.set(key, row);
    }
  }

  const merged = [...byId.values()].sort((a, b) => b.awardAmount - a.awardAmount).slice(0, limit);
  // One request's spending_by_award_count is the matching total. Summing several requests
  // (place-of-performance plus recipient, or contracts plus IDVs) double-counts, so that
  // total is unavailable rather than a fabricated sum of page sizes.
  const sole = results.length === 1 ? results[0] : undefined;
  const totalIsCount = !!(sole?.ok && sole.countIsExact && typeof sole.total === 'number');
  const total = totalIsCount ? sole!.total : null;

  const prefix = normalizePiidPrefix(opts.piidPrefix);
  const keyword = opts.keyword?.trim() || '';
  const textFilters: AwardsByLocationResult['textFilters'] = {};
  if (prefix) textFilters.piid_prefix = { value: prefix, applied: 'server_keyword_plus_client_prefix_check' };
  if (keyword) textFilters.keyword = { value: keyword, applied: prefix ? 'client_side_description_recipient' : 'server_keyword' };
  if (prefix && keyword) {
    textFilters.scanned_rows = scanned;
    textFilters.scan_truncated = scanTruncated;
  }

  const unrecognizedCatalog = anyOk && merged.length === 0 && naicsExp && naicsExp.codes.length > 0
    ? unrecognizedCatalogNaics(naicsExp.codes)
    : [];

  return {
    awards: merged,
    count: merged.length,
    totalEstimate: total,
    totalIsCount,
    requestsFired: jobs.length,
    degraded: !anyOk,
    ...(prefix || keyword ? { textFilters } : {}),
    ...(naicsExp
      ? {
          naicsFilter: {
            requested: rawNaics,
            applied: naicsExp.codes,
            unresolved: naicsExp.unresolved,
            ...(naicsExp.expandedFrom.length ? { expandedFrom: naicsExp.expandedFrom } : {}),
            ...(unrecognizedCatalog.length ? { unrecognizedCatalog } : {}),
          },
        }
      : {}),
  };
}
