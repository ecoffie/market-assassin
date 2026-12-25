/**
 * MCP tool: search_past_contracts — awarded federal PRIME contracts by LOCATION
 * (place of performance / recipient HQ / both) + NAICS / PSC / agency / recipient
 * / value / date. The "what contracts were awarded in <state>" lookup.
 *
 * Wraps src/lib/usaspending/awards-search.ts (USASpending spending_by_award,
 * live, authoritative). Distinct from search_idv_contracts (vehicles + task
 * orders) and get_contractor_award_history (a single named firm). credits: 5
 * (live USASpending search). `_meta` always ships; `_ai_hint` OFF by default.
 */
import { searchAwardsByLocation, normalizePiidPrefix, type AwardRow, type StateScope } from '@/lib/usaspending/awards-search';
import { expandUsaSpendingNaics, unrecognizedCatalogNaics } from '@/lib/usaspending/naics-filter';
import { assessPublicationLag, fetchUsaSpendingLastUpdated } from '@/lib/usaspending/freshness';
import { isoDay } from '@/lib/usaspending/freshness';
import { usaSpendingAwardingAgencyFilter } from '@/lib/usaspending/awarding-agency-filter';
import { officeRemainder, looksLikeOffice, resolveAwardingOffices } from '@/lib/usaspending/office-resolve';
import type { IgnoredArg } from '@/lib/mcp/result-contract';
import { normalizeStateCode, US_STATE_NAMES } from '@/lib/utils/us-states';
import { districtMatchFor, parseCongressionalDistrict, type CongressionalDistrict, type DistrictBasis } from '@/lib/usaspending/congressional-district';
import {
  ANNOUNCED_SOURCE_TAG,
  componentPatternsForAgency,
  defaultDodAwardsSource,
  searchAnnouncedAwards,
  type AnnouncedAward,
  type DodAwardsSource,
} from '@/lib/dod-contracts/lookup';
import { mcpFlags } from '@/lib/mcp/flags';

import { getAwardDetail } from './award-detail';

export interface PastContractsToolInput {
  state?: string;
  /** 'pop' (place of performance, default) | 'recipient' (HQ) | 'both' (union). */
  state_scope?: StateScope;
  /**
   * Congressional district, e.g. "MS-02", "MS02", "TX-33", "AK-AL"; or "02" together with `state`.
   * Matched on the same side as state_scope (place of performance by default). Sets the state.
   */
  congressional_district?: string;
  /** 'current' = today's district lines (default); 'original' = the district reported at the time of the award. */
  district_basis?: DistrictBasis;
  naics?: string;
  psc?: string;
  agency?: string;
  recipient?: string;
  min_value?: number;
  date_from?: string;
  date_to?: string;
  include_idv?: boolean;
  limit?: number;
  /** Free-text keyword / phrase (USASpending keyword search over description, award id, recipient). */
  keyword?: string;
  /** Contract-number prefix, e.g. an office DoDAAC like "W912EQ" or "N00189". */
  piid_prefix?: string;
  /**
   * Also report status (active / expired), days to end and a likely-successor check for the top
   * matches (up to STATUS_CHECK_MAX), in the same call. "Is X still active / who replaced it" in
   * one step instead of a second get_award_detail call per award.
   */
  include_status?: boolean;
}

export interface PastContractsToolResult {
  queried: Record<string, string | number | boolean>;
  awards: AwardRow[];
  /**
   * What `awardAmount` IS. Measured 2026-07-17: an unlabelled number invites
   * "your data is wrong" — and here it invites a wrong ACCOUNTING figure.
   */
  basis: {
    award_amount: string;
    date_filter: string;
    do_not: string;
  };
  /** Present when include_status was requested: one entry per checked award (top matches). */
  status_checks?: Array<{
    award_id: string;
    status: string;
    days_until_end: number | null;
    end_date: string | null;
    successor: unknown;
    error?: string;
  }>;
  /**
   * Recent Defense awards in the requested window that match the filters, each with contractor(s), amount and date.
   * Present only when the window falls inside the Defense publication delay. Separate from `awards`: never added to
   * awards counts or totals. A multiple-award row's shared_ceiling_usd is one ceiling for all its listed contractors.
   */
  announced_awards?: AnnouncedAward[];
  _ai_hint?: { summary: string; how_to_use: string; key_caveats: string[] };
  _meta: {
    grounded: boolean;
    degraded: boolean;
    count: number;
    total: number | null;
    /** True only when total came from spending_by_award_count. Absent or false means the total was not reported. */
    total_is_count?: boolean;
    state_scope: StateScope;
    /** True when the default 'pop' scope returned 0 and we auto-retried the widest scope (FM-05). */
    auto_widened?: boolean;
    requests_fired: number;
    /** Every filter that shaped the query, with the value actually sent (and how text filters ran). */
    applied_filters?: Record<string, unknown>;
    ignored_args?: IgnoredArg[];
    /** USASpending's own last-load date (only fetched when a date window was requested). */
    as_of?: string | null;
    /** Set when the requested window falls inside the DoD publication lag. */
    lag_note?: string;
    /**
     * Announced-award check (only when lag_note is set). not_checked: a filter announcements cannot apply (NAICS, PSC,
     * an unplaced Defense office); unavailable: the lookup failed. Neither is a zero.
     */
    announced_awards?: {
      state: 'found' | 'none_found' | 'unavailable' | 'not_checked';
      count: number | null;
      reason?: string;
      source?: typeof ANNOUNCED_SOURCE_TAG;
      /** The part of the requested window that was checked: only the days inside the publication delay. */
      window?: { date_from: string; date_to: string | null };
      /** The state filter's scope as applied to announced awards (pop = work location, recipient = contractor). */
      state_scope?: StateScope;
      /** Rows dropped because the scope's location field is not stated in the announcement (unknown, not "elsewhere"). */
      location_unknown?: number;
      /** False when the post-filtered fetch hit its row cap, so more matching announced awards may exist. */
      complete?: false;
      /** Announced modifications that matched the filters but are not listed: they change an existing contract, they are not new awards. */
      modifications_excluded?: number;
    };
    incomplete_reason?: string;
    result_state?: 'partial' | 'filter_not_applied';
    validation_error?: string;
    /** Requested NAICS tokens that could not be resolved to valid USASpending codes and were not searched. */
    unresolved_naics?: string[];
    /**
     * Field honesty for USASpending gaps. naicsCode/pscCode are SOURCE only;
     * queried_* carry the filter. recipientState is HQ — popState is place of
     * performance and does not establish recipient HQ when HQ is empty.
     */
    field_status: {
      naics: 'source_or_empty';
      psc: 'source_or_empty';
      recipient_state: 'source_or_empty';
      pop_state: 'place_of_performance_not_recipient_hq';
      note: string;
    };
  };
}

const ABBREVIATIONS: Record<string, string> = {
  id: 'identification', it: 'information technology', mgmt: 'management', maint: 'maintenance',
  svc: 'services', svcs: 'services', ops: 'operations', hq: 'headquarters',
};

/**
 * Alternative phrasings of a keyword for a retry after an empty exact-phrase search: (1) without words
 * the agency filter already covers ("Navy ID card" with agency Navy -> "ID card"), (2) with common
 * abbreviations spelled out ("ID card" -> "identification card"). Never adds a new concept.
 */
export function keywordVariants(keyword: string, agency?: string): string[] {
  const words = keyword.trim().split(/\s+/).filter(Boolean);
  const agencyWords = new Set(String(agency ?? '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && !['the', 'and', 'department', 'of'].includes(w)));
  const stripped = words.filter((w) => !agencyWords.has(w.toLowerCase().replace(/[^a-z]/g, '')));
  const base = stripped.length ? stripped : words;
  const expanded = base.map((w) => ABBREVIATIONS[w.toLowerCase()] ?? w);
  const out: string[] = [];
  for (const v of [base.join(' '), expanded.join(' ')]) {
    if (v && v.toLowerCase() !== keyword.trim().toLowerCase() && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out;
}

/** Awards checked for status/successor when include_status is set (each check is a detail fetch). */
export const STATUS_CHECK_MAX = 3;

/** Announced awards are checked for at most this many rows (the tool's limit, capped). */
export const ANNOUNCED_AWARDS_MAX = 25;

/**
 * Recent Defense awards for a window inside the publication delay, with the same filters where they can apply.
 * NAICS / PSC are not stated on announced awards: with either filter, nothing is checked (never a zero).
 * Only the part of the window from `lag_from` (the day the delay starts) is searched: earlier days are published
 * in USAspending, so an announcement there would duplicate (or contradict) a record the search already answered.
 */
export async function announcedAwardsForWindow(
  input: PastContractsToolInput & { state_code?: string; piid_prefix_normalized?: string; lag_from: string; announced_state_scope?: StateScope },
  source: DodAwardsSource | null,
): Promise<{ awards: AnnouncedAward[]; meta: NonNullable<PastContractsToolResult['_meta']['announced_awards']> }> {
  if (input.naics || input.psc) return { awards: [], meta: { state: 'not_checked', count: null, reason: 'naics_or_psc_filter' } };
  // DoD announcements state a city and state, never a congressional district: a district query cannot be applied.
  if (input.congressional_district) return { awards: [], meta: { state: 'not_checked', count: null, reason: 'district_filter' } };
  const comp = componentPatternsForAgency(input.agency);
  if (comp.kind === 'unmapped') return { awards: [], meta: { state: 'not_checked', count: null, reason: 'agency_not_mapped' } };
  const from = input.date_from && input.date_from.slice(0, 10) > input.lag_from ? input.date_from.slice(0, 10) : input.lag_from;
  const to = input.date_to ? input.date_to.slice(0, 10) : null;
  const window = { date_from: from, date_to: to };
  const scope: StateScope = input.announced_state_scope ?? 'pop';
  const scoped = input.state_code ? { state_scope: scope } : {};
  const r = await searchAnnouncedAwards(source, {
    date_from: from,
    date_to: to,
    state_scope: scope,
    component_patterns: comp.kind === 'patterns' ? comp.patterns : null,
    min_amount: typeof input.min_value === 'number' ? input.min_value : null,
    contractor: input.recipient || null,
    keyword: input.keyword || null,
    state_name: input.state_code ? US_STATE_NAMES[input.state_code] ?? null : null,
    piid_prefix: input.piid_prefix_normalized || null,
    // A modification's amount and date are the modification's, never a new award's.
    exclude_modifications: true,
    limit: Math.min(ANNOUNCED_AWARDS_MAX, Math.max(1, input.limit ?? ANNOUNCED_AWARDS_MAX)),
  });
  if (r.state === 'unavailable') return { awards: [], meta: { state: 'unavailable', count: null, reason: r.reason, window, ...scoped } };
  const unknown = r.location_unknown ? { location_unknown: r.location_unknown } : {};
  const complete = r.complete === false ? { complete: false as const } : {};
  const mods = r.modifications_excluded ? { modifications_excluded: r.modifications_excluded } : {};
  if (r.state === 'found') return { awards: r.awards, meta: { state: 'found', count: r.awards.length, source: ANNOUNCED_SOURCE_TAG, window, ...scoped, ...unknown, ...complete, ...mods } };
  return { awards: [], meta: { state: 'none_found', count: 0, source: ANNOUNCED_SOURCE_TAG, window, ...scoped, ...unknown, ...complete, ...mods } };
}

export async function searchPastContracts(
  input: PastContractsToolInput,
  opts: { announcedSource?: DodAwardsSource | null } = {},
): Promise<PastContractsToolResult> {
  const requestedScope: StateScope = input.state_scope ?? 'pop';
  // Accept "Florida" or "FL"; drop an unrecognized value rather than filter on junk.
  let state = input.state ? normalizeStateCode(input.state) ?? undefined : undefined;
  const ignored: IgnoredArg[] = [];
  if (input.state && !state) {
    ignored.push({ arg: 'state', value: String(input.state), reason: 'invalid_value', detail: 'not a recognized US state; no state filter was applied' });
  }
  // Congressional district: parsed to (state, two-digit code). The district's own state wins over a
  // conflicting `state` (the narrower filter), and the conflict is reported, never merged silently.
  const districtBasis: DistrictBasis = input.district_basis === 'original' ? 'original' : 'current';
  let district: CongressionalDistrict | undefined;
  if (input.congressional_district) {
    const parsed = parseCongressionalDistrict(input.congressional_district, state ?? null);
    if (!parsed.ok) {
      ignored.push({ arg: 'congressional_district', value: String(input.congressional_district), reason: 'invalid_value', detail: `${parsed.reason}; no district filter was applied` });
    } else {
      district = parsed.value;
      if (state && state !== district.state) {
        ignored.push({ arg: 'state', value: String(input.state), reason: 'invalid_value', detail: `conflicts with congressional_district ${district.label}; the district's state ${district.state} was used` });
      }
      state = district.state;
    }
  }
  const districtOpts = district ? { district: district.district, districtBasis } : {};
  const keyword = typeof input.keyword === 'string' && input.keyword.trim() ? input.keyword.trim() : undefined;
  const piidPrefix = input.piid_prefix ? normalizePiidPrefix(input.piid_prefix) ?? undefined : undefined;
  if (input.piid_prefix && !piidPrefix) {
    ignored.push({ arg: 'piid_prefix', value: String(input.piid_prefix), reason: 'invalid_value', detail: 'expected 2-17 letters/digits (e.g. "W912EQ"); no prefix filter was applied' });
  }

  const rawNaics = typeof input.naics === 'string' ? input.naics.trim() : '';
  const naicsExp = rawNaics ? expandUsaSpendingNaics(rawNaics) : null;
  if (naicsExp && naicsExp.codes.length === 0) {
    const unresolved = naicsExp.unresolved.length > 0 ? naicsExp.unresolved : [rawNaics];
    ignored.push({
      arg: 'naics',
      value: unresolved.join(', '),
      reason: 'invalid_value',
      detail: `unrecognized or unresolvable NAICS (${unresolved.join(', ')}); expected 2-, 4-, or 6-digit codes or a recognized 3-/5-digit prefix — search was not run`,
    });
    const queriedRefused: Record<string, string | number | boolean> = { state_scope: requestedScope, naics: rawNaics };
    if (state) queriedRefused.state = state;
    if (district) {
      queriedRefused.congressional_district = district.label;
      queriedRefused.district_basis = districtBasis;
    }
    if (input.psc) queriedRefused.psc = input.psc;
    if (input.agency) queriedRefused.agency = input.agency;
    if (input.recipient) queriedRefused.recipient = input.recipient;
    if (input.include_idv) queriedRefused.include_idv = true;
    if (keyword) queriedRefused.keyword = keyword;
    if (piidPrefix) queriedRefused.piid_prefix = piidPrefix;
    const incompleteReason = `Search was not run: NAICS ${unresolved.join(', ')} could not be resolved to valid USASpending codes — do not conclude no awards exist.`;
    const refusedResult: PastContractsToolResult = {
      queried: queriedRefused,
      awards: [],
      basis: {
        award_amount:
          "The award's LIFETIME total to date — a stock, not an annual figure. NOT scoped to date_from/date_to.",
        date_filter:
          'date_from/date_to select WHICH awards return (by transaction activity); they do NOT scope awardAmount. An award can be returned for a year it was not performing.',
        do_not:
          'Do NOT sum awardAmount to derive annual revenue or a fiscal-year share — the same lifetime total comes back in every window, so it double-counts. Use get_recipient_annual_obligations for per-year flows.',
      },
      _meta: {
        grounded: false,
        degraded: false,
        count: 0,
        total: null,
        total_is_count: false,
        state_scope: requestedScope,
        requests_fired: 0,
        applied_filters: {},
        ignored_args: ignored,
        unresolved_naics: unresolved,
        validation_error: 'invalid_naics',
        incomplete_reason: incompleteReason,
        result_state: 'filter_not_applied',
        field_status: {
          naics: 'source_or_empty',
          psc: 'source_or_empty',
          recipient_state: 'source_or_empty',
          pop_state: 'place_of_performance_not_recipient_hq',
          note:
            'naicsCode/pscCode/recipientState are USASpending source fields (empty when the API returns null). queriedNaics/queriedPsc are the filter you sent — not award evidence. popState / popCity are place of performance only; they do not establish recipient HQ. Empty popCity = not reported. popCongressionalDistrictOriginal / recipientCongressionalDistrictOriginal are the districts reported on the award at the time (original lines), not today\'s; with a district filter, districtMatch.filter is the district searched.',
        },
      },
    };
    if (mcpFlags.aiHint) {
      refusedResult._ai_hint = {
        summary: incompleteReason,
        how_to_use: 'Correct the NAICS code to a valid 2-, 4-, or 6-digit code (or recognized 3-/5-digit prefix) and re-run; do not report zero awards.',
        key_caveats: ['The search was not run because no supplied NAICS code could be resolved; empty awards here is NOT a verified zero.'],
      };
    }
    return refusedResult;
  }
  if (naicsExp && naicsExp.unresolved.length > 0) {
    ignored.push({
      arg: 'naics',
      value: naicsExp.unresolved.join(', '),
      reason: 'invalid_value',
      detail: `unrecognized NAICS (${naicsExp.unresolved.join(', ')}) was not searched; only ${naicsExp.codes.join(', ')} was applied`,
    });
  }

  const hasWindow = !!(input.date_from || input.date_to);
  // Freshness is only fetched when a date window was asked for (best-effort; null on failure).
  const asOfPromise: Promise<string | null> = hasWindow ? fetchUsaSpendingLastUpdated() : Promise.resolve(null);

  // Office part of the agency phrase ("USACE Memphis District"): resolve it to awarding-office codes
  // and filter by contract-number prefix server-side, instead of silently widening to the agency.
  let officePrefix: string | undefined;
  let officeApplied: Record<string, unknown> | null = null;
  if (!piidPrefix && input.agency) {
    const remainder = officeRemainder(input.agency);
    if (looksLikeOffice(input.agency, remainder)) {
      const subtier = usaSpendingAwardingAgencyFilter(input.agency);
      const r = await resolveAwardingOffices(input.agency, subtier.tier === 'subtier' ? subtier.name : null);
      if (r.offices.length) {
        officeApplied = { requested: r.remainder, candidates: r.offices.map((o) => `${o.code} ${o.name}`) };
      } else {
        ignored.push({
          arg: 'agency', value: String(r.remainder), reason: 'unsupported_value',
          detail: `the office "${r.remainder}" could not be resolved to an awarding office${r.error ? ` (${r.error})` : ''}; results cover the whole agency, not that office`,
        });
      }
      if (r.offices.length) {
        // Try each candidate code (most offices have one contracting code); keep the first with awards.
        for (const o of r.offices) {
          const probe = await searchAwardsByLocation({
            state, stateScope: requestedScope, ...districtOpts, naics: input.naics, psc: input.psc, agency: input.agency, recipient: input.recipient,
            minValue: input.min_value, dateFrom: input.date_from, dateTo: input.date_to, includeIdv: input.include_idv, limit: 1,
            keyword, piidPrefix: normalizePiidPrefix(o.code) ?? undefined,
          });
          if (probe.awards.length) { officePrefix = normalizePiidPrefix(o.code) ?? undefined; officeApplied = { ...(officeApplied ?? {}), code: o.code, name: o.name }; break; }
        }
        if (!officePrefix) {
          ignored.push({ arg: 'agency', value: String(r.remainder), reason: 'unsupported_value', detail: `office candidates ${r.offices.map((o) => o.code).join(', ')} had no awards in scope; results cover the whole agency` });
          officeApplied = null;
        }
      }
    }
  }
  const effectivePrefix = piidPrefix ?? officePrefix;

  const runSearch = (stateScope: StateScope) => searchAwardsByLocation({
    state, stateScope, ...districtOpts,
    naics: input.naics, psc: input.psc, agency: input.agency, recipient: input.recipient,
    minValue: input.min_value, dateFrom: input.date_from, dateTo: input.date_to,
    includeIdv: input.include_idv, limit: input.limit,
    keyword, piidPrefix: effectivePrefix,
  });

  let scope = requestedScope;
  let res = await runSearch(scope);

  // WIDEN-ON-ZERO (FM-05, Eric/QA 2026-07-28): the default 'pop' scope filters by place of performance,
  // which is SPARSE/irrelevant for a code-only query — e.g. PSC 1385 (EOD tools) returned empty under
  // 'pop' though real awards exist under recipient scope. If the DEFAULT scope came back empty and the
  // caller didn't EXPLICITLY pin a scope, auto-retry the widest scope ('both' = pop ∪ recipient) and
  // report that we widened, rather than handing back a misleading empty.
  const autoWidened =
    !input.state_scope && res.awards.length === 0 && !res.degraded && scope !== 'both';
  if (autoWidened) {
    scope = 'both';
    res = await runSearch(scope);
  }

  // KEYWORD RETRY-ON-ZERO (acc6 R5): USASpending keyword search is an exact phrase, so "Navy ID card"
  // found nothing although three Navy awards read "IDENTIFICATION CARD ...". When a keyword search is
  // empty, retry with the words already covered by the agency filter removed and common abbreviations
  // spelled out; the retry is reported in applied_filters.keyword_retry, never hidden.
  let keywordRetry: { requested: string; used: string } | null = null;
  if (keyword && res.awards.length === 0 && !res.degraded) {
    for (const variant of keywordVariants(keyword, input.agency).slice(0, 2)) {
      const retry = await searchAwardsByLocation({
        state, stateScope: scope, ...districtOpts, naics: input.naics, psc: input.psc, agency: input.agency, recipient: input.recipient,
        minValue: input.min_value, dateFrom: input.date_from, dateTo: input.date_to, includeIdv: input.include_idv, limit: input.limit,
        keyword: variant, piidPrefix: effectivePrefix,
      });
      if (retry.awards.length) { res = retry; keywordRetry = { requested: keyword, used: variant }; break; }
    }
  }

  // Each row records the district it was SELECTED by (filter, basis, side) apart from the district the award
  // REPORTS (the lines at the time of award). Under district_current they differ for redistricted locations
  // (Codex live check on #3529, FY2025 NC-06 current: 40 rows reported 06, 9 reported 08, 1 reported 12).
  let districtTally: { differs: number; same: number; unknown: number } | null = null;
  if (district) {
    const d = district;
    const awards = res.awards.map((row) => ({ ...row, districtMatch: districtMatchFor(row, d, districtBasis, scope) }));
    res = { ...res, awards };
    districtTally = { differs: 0, same: 0, unknown: 0 };
    for (const row of awards) {
      const m = row.districtMatch;
      if (m.differs === true) districtTally.differs++;
      else if (m.differs === false) districtTally.same++;
      else districtTally.unknown++;
    }
  }

  const grounded = res.awards.length > 0;
  const queried: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries({
    state,
    state_scope: scope,
    naics: input.naics,
    psc: input.psc,
    agency: input.agency,
    recipient: input.recipient,
    include_idv: input.include_idv,
  })) {
    if (v !== undefined && v !== '') queried[k] = v as string | number | boolean;
  }

  if (keyword) queried.keyword = keyword;
  if (piidPrefix) queried.piid_prefix = piidPrefix;
  if (district) {
    queried.congressional_district = district.label;
    queried.district_basis = districtBasis;
  }

  // Everything that shaped the query, as sent (P1 result contract).
  const applied: Record<string, unknown> = {};
  if (state) applied.state = { value: state, scope };
  if (district) {
    applied.congressional_district = {
      value: district.label,
      scope,
      basis: districtBasis,
      basis_meaning: districtBasis === 'current'
        ? "award locations mapped onto today's district lines"
        : 'the district reported on the award at the time',
      // Over the returned rows: how many report a different district than the one searched (redistricted),
      // the same one, or none / not knowable (side 'both'). Counts the page, not the whole market.
      ...(districtTally
        ? { returned_rows_reported_district: { differs_from_filter: districtTally.differs, same_as_filter: districtTally.same, not_reported_or_unknown: districtTally.unknown } }
        : {}),
    };
  }
  if (naicsExp) {
    applied.naics = naicsExp.unresolved.length > 0 || naicsExp.expandedFrom.length > 0
      ? naicsExp.codes.join(', ')
      : input.naics;
  }
  if (input.psc) applied.psc = String(input.psc).trim().toUpperCase();
  if (input.agency) applied.agency = usaSpendingAwardingAgencyFilter(input.agency);
  if (input.recipient) applied.recipient = input.recipient;
  if (input.min_value !== undefined) applied.min_value = input.min_value;
  if (hasWindow) {
    applied.date_from = input.date_from || '2000-01-01';
    applied.date_to = input.date_to || isoDay(new Date()); // federal business day (US Eastern), one date basis
  }
  if (input.include_idv) applied.include_idv = true;
  if (res.textFilters?.keyword) applied.keyword = res.textFilters.keyword;
  if (res.textFilters?.piid_prefix) applied.piid_prefix = res.textFilters.piid_prefix;
  if (officeApplied) applied.office = officeApplied;
  if (keywordRetry) applied.keyword_retry = keywordRetry;
  if (res.textFilters?.scanned_rows !== undefined) {
    applied.prefix_scan = { scanned_rows: res.textFilters.scanned_rows, truncated: !!res.textFilters.scan_truncated };
  }

  const asOf = await asOfPromise;
  const lag = assessPublicationLag({ dateFrom: input.date_from, dateTo: input.date_to, agency: input.agency, asOf });
  const incompleteReasons: string[] = [];
  if (naicsExp && naicsExp.unresolved.length > 0 && !res.degraded) {
    incompleteReasons.push(
      `NAICS ${naicsExp.unresolved.join(', ')} could not be resolved and was not searched; results cover ${naicsExp.codes.join(', ')} only.`,
    );
  }
  if (lag.applies && lag.note) incompleteReasons.push(lag.note);
  if (res.textFilters?.scan_truncated) {
    incompleteReasons.push(
      `The piid_prefix population was larger than the ${res.textFilters.scanned_rows} rows scanned for the keyword match (largest awards first); smaller matching awards may be missing. Narrow with a date window or drop the keyword.`,
    );
  }

  // Inside the Defense publication delay (agency absent or Defense): recent announced awards, kept apart from `awards`.
  // Only when USAspending ANSWERED with nothing: a returned award could reappear as an announcement, and during an
  // outage a published award cannot be ruled out. The state scope is the one asked for (default pop), not the
  // auto-widened one, so a place-of-performance query never returns work performed elsewhere.
  let announced: Awaited<ReturnType<typeof announcedAwardsForWindow>> | null = null;
  if (lag.applies) {
    if (res.degraded) announced = { awards: [], meta: { state: 'not_checked', count: null, reason: 'usaspending_unavailable' } };
    else if (res.awards.length) announced = { awards: [], meta: { state: 'not_checked', count: null, reason: 'usaspending_has_results' } };
    else {
      announced = await announcedAwardsForWindow(
        { ...input, congressional_district: district?.label, state_code: state, piid_prefix_normalized: effectivePrefix, lag_from: lag.dod_complete_through, announced_state_scope: requestedScope },
        opts.announcedSource !== undefined ? opts.announcedSource : defaultDodAwardsSource(),
      );
    }
  }
  if (announced?.meta.state === 'unavailable') console.error('[mcp:search_past_contracts] announced awards unavailable:', announced.meta.reason);

  // Post-query catalog check: never refuse 2/4/6-digit codes up front (the catalog may miss a real
  // retired code), but when the search succeeds with 0 awards and applied code(s) are not in the
  // NAICS catalog (e.g. "9999", "999999", "541510"), disclose that the code is unrecognized and
  // do not treat it as a settled zero or charge credits.
  const unrecognizedCatalog = !res.degraded && !grounded && !(announced?.awards.length) && naicsExp && naicsExp.codes.length > 0
    ? unrecognizedCatalogNaics(naicsExp.codes)
    : [];
  if (unrecognizedCatalog.length > 0) {
    ignored.push({
      arg: 'naics',
      value: unrecognizedCatalog.join(', '),
      reason: 'invalid_value',
      detail: `NAICS code ${unrecognizedCatalog.join(', ')} is not recognized in the NAICS catalog and returned no awards — do not conclude no awards exist`,
    });
    incompleteReasons.push(
      `NAICS code ${unrecognizedCatalog.join(', ')} is not recognized in the NAICS catalog and returned no awards — do not conclude no awards exist.`,
    );
  }
  const allUnresolvedNaics = [...new Set([
    ...(naicsExp?.unresolved ?? []),
    ...unrecognizedCatalog,
  ])];

  const result: PastContractsToolResult = {
    queried,
    awards: res.awards,
    ...(announced?.awards.length ? { announced_awards: announced.awards } : {}),
    basis: {
      award_amount:
        "The award's LIFETIME total to date — a stock, not an annual figure. NOT scoped to date_from/date_to.",
      date_filter:
        'date_from/date_to select WHICH awards return (by transaction activity); they do NOT scope awardAmount. An award can be returned for a year it was not performing.',
      do_not:
        'Do NOT sum awardAmount to derive annual revenue or a fiscal-year share — the same lifetime total comes back in every window, so it double-counts. Use get_recipient_annual_obligations for per-year flows.',
    },
    _meta: {
      grounded,
      degraded: res.degraded,
      count: res.count,
      // Only a spending_by_award_count result. A page length is not a total, so it is null, never 0.
      total: res.totalIsCount && typeof res.totalEstimate === 'number' ? res.totalEstimate : null,
      total_is_count: res.totalIsCount === true,
      state_scope: scope,
      ...(autoWidened ? { auto_widened: true } : {}),
      requests_fired: res.requestsFired,
      applied_filters: applied,
      ...(ignored.length ? { ignored_args: ignored } : {}),
      ...(allUnresolvedNaics.length > 0 ? { unresolved_naics: allUnresolvedNaics } : {}),
      ...(unrecognizedCatalog.length > 0 ? { validation_error: 'unrecognized_naics' } : {}),
      ...(hasWindow ? { as_of: asOf } : {}),
      ...(lag.applies && lag.note ? { lag_note: lag.note } : {}),
      ...(announced ? { announced_awards: announced.meta } : {}),
      ...(incompleteReasons.length ? { incomplete_reason: incompleteReasons.join(' ') } : {}),
      // Degraded always stays unavailable (never masked as filter_not_applied/partial).
      // Otherwise an unapplied or unrecognized NAICS code with 0 rows is never a verified zero
      // ('filter_not_applied'), and rows with dropped codes or a lagged window are 'partial'.
      ...(!res.degraded && (unrecognizedCatalog.length > 0 || (naicsExp && naicsExp.unresolved.length > 0 && !grounded))
        ? { result_state: 'filter_not_applied' as const }
        : !res.degraded && incompleteReasons.length
          ? { result_state: 'partial' as const }
          : {}),
      field_status: {
        naics: 'source_or_empty',
        psc: 'source_or_empty',
        recipient_state: 'source_or_empty',
        pop_state: 'place_of_performance_not_recipient_hq',
        note:
          'naicsCode/pscCode/recipientState are USASpending source fields (empty when the API returns null). queriedNaics/queriedPsc are the filter you sent — not award evidence. popState / popCity are place of performance only; they do not establish recipient HQ. Empty popCity = not reported. popCongressionalDistrictOriginal / recipientCongressionalDistrictOriginal are the districts reported on the award at the time (original lines), not today\'s; with a district filter, districtMatch.filter is the district searched.',
      },
    },
  };

  if (mcpFlags.aiHint) {
    const top = res.awards[0];
    const where =
      scope === 'both' ? 'performed in OR awarded to a firm in' : scope === 'recipient' ? 'awarded to a firm HQ’d in' : 'performed in';
    const hasPartialAnnounced = !!announced?.awards.some((a) => a.parse_status === 'partial');
    const modsLeftOut = announced?.meta.modifications_excluded ?? 0;
    const modsNote = modsLeftOut
      ? ` ${modsLeftOut} announced modification${modsLeftOut === 1 ? '' : 's'} to existing contracts ${modsLeftOut === 1 ? 'is' : 'are'} not listed (not new awards).`
      : '';
    const unresolvedNaicsNote = naicsExp && naicsExp.unresolved.length > 0
      ? ` Unresolved NAICS (${naicsExp.unresolved.join(', ')}) was not searched; results cover ${naicsExp.codes.join(', ')} only.`
      : '';
    result._ai_hint = {
      summary: res.degraded
        ? 'USASpending award search errored — retry; do not state there are no awards.'
        : grounded
        ? `${districtTally?.differs ? `(${districtTally.differs} of ${res.awards.length} rows report a different district than ${district?.label} — redistricted; matched on today's lines) ` : ''}${autoWidened ? '(auto-widened to state_scope:"both" — the default place-of-performance scope returned 0) ' : ''}${res.totalIsCount && res.totalEstimate != null ? `${res.count} returned, of ${res.totalEstimate} matching` : `${res.count} awards returned; the matching total was not reported`} ${where} ${district ? `congressional district ${district.label}` : state ?? 'the filtered scope'}. Top: ${top.recipientName} — $${Math.round(top.awardAmount).toLocaleString()} (${top.agency}).${unresolvedNaicsNote}`
        : announced?.awards.length
        ? `${announced.awards.length} recent award${announced.awards.length === 1 ? '' : 's'} in announced_awards (announced by DoD; not yet in the federal award record); present them as awards, with each amount as the announced value (often a ceiling), not money obligated.${hasPartialAnnounced ? ' Partial rows have unstated fields.' : ''}${modsNote}`
        : unrecognizedCatalog.length > 0
        ? `NAICS code ${unrecognizedCatalog.join(', ')} is not recognized in the NAICS catalog and returned no awards — verify the NAICS code before concluding no awards exist.${unresolvedNaicsNote}`
        : lag.applies
        ? `No published awards matched yet. ${lag.note}${modsNote}${unresolvedNaicsNote}`
        : naicsExp && naicsExp.unresolved.length > 0
        ? `No awards matched for the applied NAICS (${naicsExp.codes.join(', ')}).${unresolvedNaicsNote}`
        : `No awards matched${autoWidened ? ' even after auto-widening to state_scope:"both"' : ''}. Broaden the NAICS/PSC or widen the date range.`,
      how_to_use: grounded
        ? 'Historical prime awards (already awarded, not open bids). recipientName = who won; popState / popCity = where the work is done; use get_award_detail on generatedId for the full record, or get_contractor_award_history on a recipient to size them up.'
        : announced?.awards.length
        ? 'Present announced_awards as awards (announced by DoD; not yet in the federal award record), separately from awards and never in its totals. State any unstated fields on parse_status: "partial" rows.'
        : 'No grounded results; say none matched rather than inventing an award.',
      key_caveats: [
        'Place-of-performance state is well-populated on awards, but a firm can perform in a state it is not HQ’d in — state_scope controls which side you match.',
        'These are AWARDED contracts (past), not open solicitations. For open opportunities use search_sam_opportunities.',
        'awardAmount is the award’s LIFETIME total — NOT annual, and NOT scoped by date_from/date_to. The identical amount comes back in every window (measured), so summing these for a yearly figure double-counts. For per-fiscal-year flows use get_recipient_annual_obligations.',
        'date_from/date_to select which awards return, by transaction activity — an award whose period of performance already ENDED can still appear in a later window.',
        ...(district
          ? [
              `District filter ${district.label} (${districtBasis === 'current' ? "today's lines" : 'lines at the time of award'}). An award with no district reported is not in these results; that is unknown, not zero. Do not total awardAmount into a district's yearly spend.`,
              `Each row's districtMatch.filter is the district it was selected by; popCongressionalDistrictOriginal / recipientCongressionalDistrictOriginal are the districts REPORTED on the award at the time.${
                districtBasis === 'current'
                  ? ` Under today's lines they can differ after redistricting (districtMatch.differs = true${districtTally?.differs ? `; ${districtTally.differs} of ${res.awards.length} returned rows here` : ''}): the award counts toward ${district.label} as drawn now, even though it reported another district then. Say which basis a district figure uses, and never present a reported district as the district searched.`
                  : ''
              }`,
            ]
          : []),
      ],
    };
  }
  if (input.include_status && result.awards.length) {
    result.status_checks = await Promise.all(
      result.awards.slice(0, STATUS_CHECK_MAX).map(async (row) => {
        try {
          // #3465: pass the row's own generated id. A task-order PIID can name many awards, and the PIID alone now
          // (correctly) returns no single award, so status would read 'unknown' for exactly these rows.
          const d = await getAwardDetail(row.generatedId ? { id: row.generatedId, piid: row.awardId } : { piid: row.awardId });
          return {
            award_id: row.awardId,
            status: d.status,
            days_until_end: d.days_until_end,
            end_date: d.status_basis?.end_date_used ?? null,
            successor: d.successor,
          };
        } catch (err) {
          return { award_id: row.awardId, status: 'unknown', days_until_end: null, end_date: null, successor: null, error: String((err as Error)?.message || err).slice(0, 120) };
        }
      }),
    );
    if (result._meta.applied_filters) (result._meta.applied_filters as Record<string, unknown>).include_status = true;
    else result._meta.applied_filters = { include_status: true };
  }
  return result;
}
