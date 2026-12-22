/**
 * MCP tool: get_expiring_contracts — federal contracts expiring soon (recompete
 * targets). "Who's about to lose their contract, so I can pursue the recompete."
 *
 * Wraps src/lib/recompete/query.ts (Supabase `recompete_opportunities`,
 * USASpending-derived, commodity, metered). credits: 5. `_meta` always ships;
 * `_ai_hint` OFF by default.
 */
import { queryExpiringContracts, type ExpiringContract, type PoolRow } from '@/lib/recompete/query';
import { CURRENT_END_LABEL, CURRENT_END_NOTE, OPTIONS_RUN_TO_RULE } from '@/lib/recompete/current-end-label';
import { ceilingWithAwardRecord } from '@/lib/recompete/contract-value';
import { recompeteTiming, FOLLOW_ON_TIMING_RULE, type RecompeteTiming } from '@/lib/recompete/recompete-timing';
import { outcomesFor, FOLLOW_ON_OUTCOME_RULE, type FollowOnOutcome } from '@/lib/recompete/follow-on-outcome';
import { getReadClient } from '@/lib/supabase/server-clients';
import {
  resolveVehicleOrderingEnds,
  rollupOrdersByVehicle,
  type VehicleLookup,
  type VehicleRollup,
} from '@/lib/recompete/vehicle-rollup';
import { mcpFlags } from '@/lib/mcp/flags';
import { normalizeStateCode } from '@/lib/utils/us-states';
import type { IgnoredArg } from '@/lib/mcp/result-contract';
import {
  setAsideLabelFromRecord,
  applyParentVehicleFallback,
  competitionFactsFor,
  competitionCounts,
  orderCompetedFirst,
  usaspendingCompetitionLookup,
  type CompetitionFacts,
  type CompetitionLookup,
} from '@/lib/opportunities/competition-facts';

/**
 * At most this many rows get a competition lookup per call (USASpending award record, cached 7 days). The rest read
 * `competition: null` + `_meta.competition.not_checked` — not looked up, never "unknown" or zero.
 */
export const COMPETITION_LOOKUP_CAP = 50;

/**
 * Default page size when the caller names no limit (Ask Mindy Backend Spec, Nov 21 2026: "default to a
 * summary plus the top 25 rows; page the rest"). Measured 2026-11-21 with production-shaped rows: the old
 * 50-row default returned 74–107K characters of text and limit=200 returned 292–355K (about 1,470 per row),
 * before the hosted transport repeats the result as structuredContent. An explicit limit (max 200) is
 * still honoured: Ask Mindy chat fetches the whole matched set on purpose and renders its own pages.
 */
export const EXPIRING_DEFAULT_PAGE_SIZE = 25;

/** An order under a vehicle, listed at top level so an in-window order is never only nested. */
/**
 * How the CURRENT award was competed, from that award's own USASpending record (competition-facts.ts).
 * `recompete_opportunities.competition_type` / `number_of_offers` are never written by the live sync (0% filled,
 * Agent 4 / Eric 2026-11-27: 15 of 15 VA HVAC rows empty), so these come from the award record instead.
 */
export type WithCompetition = {
  competition?: CompetitionFacts | null;
  /** checked = looked up (see competition.class); not_checked = past the lookup cap or budget — never "not reported". */
  competition_status?: 'checked' | 'not_checked';
  /** Which record filled set_aside_type / number_of_offers / competition_type when the stored row had none. */
  competition_fields_source?: 'usaspending_award' | 'usaspending_parent_idv' | null;
  /** Where set_aside_type came from. usaspending_parent_idv = the parent VEHICLE's set-aside (the order's record had none). */
  set_aside_type_source?: 'stored' | 'usaspending_award' | 'usaspending_parent_idv' | null;
  /** Where number_of_offers came from. usaspending_parent_idv = offers on the parent VEHICLE, not on this order. */
  number_of_offers_source?: 'stored' | 'usaspending_award' | 'usaspending_parent_idv' | null;
  /**
   * Potential end if every option is exercised, from the award's own record. period_of_performance_current_end is the
   * CURRENT period (base + exercised options): a base period ending soon with options to a later year is not the
   * contract's end. null = not checked or not reported.
   */
  period_of_performance_potential_end?: string | null;
  /** Current period end as the award record reports it today (the stored current end can lag the record). */
  period_of_performance_current_end_record?: string | null;
  /** usaspending_award = place city/state filled from the award's own record because the stored row had none. */
  place_of_performance_source?: 'stored' | 'usaspending_award' | null;
  /**
   * When the follow-on is likely to start, from period_of_performance_current_end and today (recompete-timing.ts,
   * T6 benchmark on 82 hand-confirmed recompetes). A window beyond 90 days, never a solicitation date. null = no end date.
   */
  follow_on_timing?: RecompeteTiming | null;
  /**
   * Kept / lost to a named winner / unknown, from a VERIFIED follow-on link only (follow-on-outcome.ts, #3153 guard).
   * unknown = not established, never "not recompeted".
   */
  follow_on_outcome?: FollowOnOutcome;
};

export { setAsideLabelFromRecord } from '@/lib/opportunities/competition-facts';

/**
 * Fill the stored row's empty competition columns from the award record that was looked up (unknown stays null).
 * The stored set_aside_type / number_of_offers / competition_type are never overwritten when they hold a value.
 */
export function fillCompetitionColumns<T extends ExpiringContract & WithCompetition>(row: T): T {
  const c = row.competition;
  if (!c || c.source === 'none') return { ...row, competition_fields_source: null };
  const out = { ...row } as T;
  let filled = false;
  if (out.set_aside_type != null) out.set_aside_type_source = 'stored';
  else if (c.set_aside_reported) { out.set_aside_type = setAsideLabelFromRecord(c.set_aside_reported); out.set_aside_type_source = c.set_aside_source ?? c.source; filled = true; }
  else out.set_aside_type_source = null;
  if (out.number_of_offers != null) out.number_of_offers_source = 'stored';
  else if (c.offers_received != null) { out.number_of_offers = c.offers_received; out.number_of_offers_source = c.offers_source ?? c.source; filled = true; }
  else out.number_of_offers_source = null;
  if (out.competition_type == null && c.extent_competed) { out.competition_type = c.extent_competed; filled = true; }
  out.competition_fields_source = filled ? c.source : null;
  return fillAwardRecordFields(out);
}

/**
 * Place of performance and period ends from the award's OWN record (never a parent vehicle's). A stored value is kept;
 * an empty one is filled and labelled. Unreported stays null.
 */
export function fillAwardRecordFields<T extends ExpiringContract & WithCompetition>(row: T): T {
  const r = row.competition?.award_record;
  const out = { ...row } as T;
  out.period_of_performance_potential_end = r?.period_potential_end ?? null;
  out.period_of_performance_current_end_record = r?.period_current_end ?? null;
  const hadPlace = !!(out.place_of_performance_city || out.place_of_performance_state);
  let filledPlace = false;
  if (!out.place_of_performance_city && r?.place_of_performance_city) { out.place_of_performance_city = r.place_of_performance_city; filledPlace = true; }
  if (!out.place_of_performance_state && r?.place_of_performance_state) { out.place_of_performance_state = r.place_of_performance_state; filledPlace = true; }
  out.place_of_performance_source = filledPlace ? 'usaspending_award' : hadPlace ? 'stored' : null;
  // The stored row's ceiling is often the obligation copied over (contract-value.ts) and then reads as unknown. The award
  // record read for this row reports the real ceiling (base + all options): use it, labelled, never the obligation.
  const ceiling = ceilingWithAwardRecord(
    { ceiling: out.potential_total_value ?? null, basis: out.ceiling_basis ?? 'not_established' },
    r?.ceiling_base_and_all_options,
  );
  if (ceiling.basis === 'award_record') {
    out.potential_total_value = ceiling.ceiling;
    out.ceiling_basis = ceiling.basis;
  }
  return out;
}

/**
 * Pure. The order in which rows receive the capped competition lookup (COMPETITION_LOOKUP_CAP; budget unchanged).
 * Before: the first N by end date, so a national search's later-ending small set-aside awards — the ones a
 * least-competition answer ranks — were "not checked" (36C24823P1069, 36C25024P1895). Now (Agent 4, 2026-11-28):
 *   1. the row matches the query's set-aside group: its stored set-aside is one of eligible_set_asides when given,
 *      otherwise any small-business set-aside (not full and open, not unknown);
 *   2. stored offers (search depth, 2026-11-29): 1-2 offers recorded first, then not recorded, then 3+ recorded. A null
 *      (not reported) is never read as low competition;
 *   3. larger total_obligation (else potential_total_value);
 *   4. sooner end date;  5. contract_id (stable tie-break).
 * The same order ranks the WHOLE filtered set on stored signals when competition is on (queryExpiringContracts
 * competitionPool), so the top rows can come from anywhere in the market, not the first page by end date.
 * Every row is still returned in its original order; rows past the cap stay not_checked.
 */
export function orderLookupCandidates(
  rows: Array<Pick<ExpiringContract, 'contract_id' | 'set_aside_type' | 'period_of_performance_current_end'> & { total_obligation?: number | null; potential_total_value?: number | null; number_of_offers?: number | string | null; competition_type?: string | null }>,
  eligible?: string[] | null,
  /**
   * The question's competition intent (2026-11-29): 'offers' ("one or two offers") puts recorded low offers ahead of
   * the set-aside group; 'not_competed' ("sole source") puts a recorded not-competed award first.
   */
  intent?: CompetitionIntentKey | null,
): string[] {
  const elig = new Set((eligible || []).map((e) => e.trim().toUpperCase()).filter(Boolean));
  const fullOpen = (sa: string) => /full\s*(&|and)\s*open|no set.?aside|unrestricted/i.test(sa);
  const inGroup = (sa: string | null | undefined) => {
    const v = (sa || '').trim();
    if (!v) return false;
    return elig.size ? elig.has(v.toUpperCase()) : !fullOpen(v);
  };
  const value = (r: (typeof rows)[number]) => Number(r.total_obligation ?? r.potential_total_value ?? 0) || 0;
  const offersRank = (r: (typeof rows)[number]) => {
    if (r.number_of_offers == null || r.number_of_offers === '') return 1;
    const n = Number(r.number_of_offers);
    return !Number.isFinite(n) || n < 1 ? 1 : n <= 2 ? 0 : 2;
  };
  const notCompeted = (r: (typeof rows)[number]) => (NOT_COMPETED_RE.test(String(r.competition_type ?? '')) ? 0 : 1);
  const seen = new Set<string>();
  const uniq = rows.filter((r) => r.contract_id && !seen.has(r.contract_id) && (seen.add(r.contract_id), true));
  return uniq
    .map((r) => ({ r, g: inGroup(r.set_aside_type) ? 0 : 1, o: offersRank(r), n: notCompeted(r), v: value(r) }))
    .map((x) => ({ ...x, i: intent === 'offers' ? x.o : intent === 'not_competed' ? x.n : 0 }))
    .sort((a, b) => a.i - b.i || a.g - b.g || a.o - b.o || b.v - a.v
      || String(a.r.period_of_performance_current_end ?? '9999').localeCompare(String(b.r.period_of_performance_current_end ?? '9999'))
      || String(a.r.contract_id).localeCompare(String(b.r.contract_id)))
    .map((x) => x.r.contract_id);
}

/** FPDS spellings of the Indian-owned programs (see setAsideAllowed). */
const INDIAN_PROGRAM_RE = /\bINDIAN\b|\bISBEE\b|\bIEE\b/i;

/**
 * Pure. Is a set-aside read from the award record one the caller named in eligible_set_asides? Same exact-code rule as
 * the stored-value filter (queryExpiringContracts), plus two spellings of one program: "8(a) Sole Source" is the 8(a)
 * program and "Full & Open (no set-aside)" is "Full & Open". Empty / unknown is never ineligible.
 *
 * Indian-owned programs: FPDS spells them "INDIAN SMALL BUSINESS ECONOMIC ENTERPRISE (ISBEE)", "INDIAN ECONOMIC
 * ENTERPRISE (IEE)" and "BUY INDIAN SET ASIDE"; the documented bidder code for them is "Indian-SB" (vault
 * certifications, MCP eligible_set_asides). Without this mapping an Indian-owned bidder lost every such award. A caller
 * that does not name Indian-SB still loses them.
 */
export function setAsideAllowed(setAside: string | null | undefined, eligible: string[] | null | undefined): boolean {
  const v = (setAside || '').trim();
  const elig = new Set((eligible || []).map((e) => e.trim().toUpperCase()).filter(Boolean));
  if (!v || !elig.size) return true;
  const u = v.toUpperCase();
  if (elig.has(u)) return true;
  if (INDIAN_PROGRAM_RE.test(v) && elig.has('INDIAN-SB')) return true;
  if (/^8\s*\(A\)\s*SOLE SOURCE$/.test(u) && elig.has('8(A)')) return true;
  if (/FULL\s*(&|AND)\s*OPEN|UNRESTRICTED|NO SET.?ASIDE/.test(u) && [...elig].some((e) => /FULL\s*(&|AND)\s*OPEN|UNRESTRICTED/.test(e))) return true;
  return false;
}

/** Which competition intent leads the ranking. */
export type CompetitionIntentKey = 'offers' | 'not_competed';
const NOT_COMPETED_RE = /\bnot competed\b|not available for competition|^8\(a\) sole source$/i;

/**
 * Intent filters (Agent 4, 2026-11-29): "one or two offers" → max_offers; "sole source / no competition" →
 * competition='not_competed'. Both given = either matches. A row matches only on a KNOWN fact (recorded or looked up):
 * offers not reported and rows not checked are left out and counted, never read as low competition.
 */
export function intentMatch(
  c: { number_of_offers?: number | string | null; competition?: { class?: string | null; offers_received?: number | null } | null; competition_type?: string | null },
  f: { max_offers?: number; competition?: 'not_competed' },
): 'match' | 'no_match' | 'unknown' {
  const offersRaw = c.number_of_offers ?? c.competition?.offers_received ?? null;
  const offers = offersRaw == null || offersRaw === '' ? null : Number(offersRaw);
  const cls = c.competition?.class ?? (NOT_COMPETED_RE.test(String(c.competition_type ?? '')) ? 'not_competed' : null);
  const results: Array<'match' | 'no_match' | 'unknown'> = [];
  if (f.max_offers) results.push(offers == null || !Number.isFinite(offers) || offers < 1 ? 'unknown' : offers <= f.max_offers ? 'match' : 'no_match');
  if (f.competition === 'not_competed') results.push(!cls || cls === 'unknown' ? 'unknown' : cls === 'not_competed' ? 'match' : 'no_match');
  if (results.includes('match')) return 'match';
  return results.includes('unknown') ? 'unknown' : 'no_match';
}

export type ExpiringOrderInWindow = ExpiringContract & WithCompetition & {
  parent_vehicle_piid: string | null;
  vehicle_ordering_end_date: string | null;
  vehicle_ordering_period_status: VehicleRollup['ordering_period_status'];
};

function argTokens(raw: unknown, splitter: RegExp): string[] {
  const arr = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
  return arr
    .flatMap((v) => String(v ?? '').split(splitter))
    .map((t) => t.trim())
    .filter(Boolean);
}

/** NAICS from a string, comma/space list, or array. 2-6 digits each; anything else is reported, never guessed. */
export function resolveNaicsArg(raw: unknown): { codes: string[]; invalid: string[] } {
  const codes: string[] = [];
  const invalid: string[] = [];
  for (const t of argTokens(raw, /[,;\s]+/)) {
    if (/^\d{2,6}$/.test(t)) { if (!codes.includes(t)) codes.push(t); } else invalid.push(t);
  }
  return { codes, invalid };
}

/**
 * States from a code, a full name, a list ("TN, MS or AR", ["Tennessee","MS"]). Splits only on
 * , ; / & and the words " or " / " and " between spaces, so the Oregon code "OR" survives.
 */
export function resolveStateArg(raw: unknown): { codes: string[]; invalid: string[] } {
  const codes: string[] = [];
  const invalid: string[] = [];
  for (const t of argTokens(raw, /\s*[,;\/&]\s*|\s+(?:or|and)\s+/i)) {
    const code = normalizeStateCode(t);
    if (code) { if (!codes.includes(code)) codes.push(code); } else invalid.push(t);
  }
  return { codes, invalid };
}

export interface ExpiringContractsToolInput {
  /** One code, a comma/space list, or an array; ≤5 digits = prefix, 6 = exact. */
  naics?: string | string[];
  /** Multiple NAICS as ONE market (OR across codes) — a saved search's full code set. */
  naicsCodes?: string[];
  agency?: string;
  /** 2-letter code or full name; several as a list or array (OR'd). */
  state?: string | string[];
  months_window?: number;
  /**
   * Skip contracts ending sooner than this many months. The default window
   * sorts soonest-first, so the first page is the decided end (lead time
   * rounding to 0). A capture window is months_min=6, months_window=18.
   */
  months_min?: number;
  min_value?: number;
  max_value?: number;
  likelihood?: 'high' | 'medium' | 'low';
  /**
   * Set-aside codes the caller may bid ("8(a)", "SDVOSB", "WOSB", "HUBZone",
   * "SB-Total", "Full & Open"). Narrows to those PLUS contracts whose set-aside
   * is unknown — unknown is never treated as ineligible.
   */
  eligible_set_asides?: string[];
  limit?: number;
  /** 0-based index of the first matched record (paging). Use _meta.page.next_offset to continue. */
  offset?: number;
  /** "One or two offers last time": keep contracts whose recorded or looked-up offer count is 1..max_offers. */
  max_offers?: number;
  /** "Sole source / no competition last time": keep contracts recorded or looked up as not competed. */
  competition?: 'not_competed';
}

/**
 * period_of_performance_current_end is when the current period ends, not the re-bid date (a reader took it as the
 * re-solicitation date). Every host shows it under this label with this note; there is no re-solicitation estimate.
 */
export const EXPIRING_PRESENTATION = {
  field_labels: { period_of_performance_current_end: CURRENT_END_LABEL },
  current_end_note: CURRENT_END_NOTE,
  host_rules: [
    `END DATE: show period_of_performance_current_end as "${CURRENT_END_LABEL} <date>" and add once: "${CURRENT_END_NOTE}" ${OPTIONS_RUN_TO_RULE} Never call it the re-bid, recompete or solicitation date, and never estimate one — no field here establishes it. follow_on_timing (below) is a measured window for when the follow-on starts, not a solicitation date.`,
    FOLLOW_ON_TIMING_RULE,
    FOLLOW_ON_OUTCOME_RULE,
  ],
} as const;

export interface ExpiringContractsToolResult {
  queried: Record<string, string | number>;
  /** Standalone contracts (and rows whose kind is unknown) — the recompete candidates. */
  contracts: Array<ExpiringContract & WithCompetition>;
  /**
   * Task/delivery orders rolled up to their parent vehicle. An order is not re-competed on its
   * own; the vehicle's ordering end is the recompete signal (UNKNOWN when not established).
   */
  vehicles: VehicleRollup[];
  /**
   * Orders proven to sit under a vehicle whose parent is not recorded. Each is listed on its own
   * with parent_vehicle = 'UNKNOWN' — never a standalone recompete, never grouped into a vehicle.
   */
  unresolved_orders: Array<ExpiringContract & { parent_vehicle: 'UNKNOWN' }>;
  /**
   * Every task/delivery order ending in the window, at top level with its parent vehicle. The
   * same orders also appear inside vehicles[] (unchanged). Added because a reader that looked
   * only at contracts[] saw zero while in-window orders sat nested.
   */
  expiring_orders_in_window: ExpiringOrderInWindow[];
  /** How to label period_of_performance_current_end for a reader (always present on a grounded or empty run). */
  presentation?: typeof EXPIRING_PRESENTATION;
  _ai_hint?: { summary: string; how_to_use: string; key_caveats: string[] };
  _meta: {
    grounded: boolean;
    degraded: boolean;
    /** contracts.length — standalone recompete candidates returned. */
    count: number;
    /**
     * DB rows matching the filters (standalone + orders), before rollup. Not a recompete count. null when the list
     * came back empty and Supabase returned no count: unknown, never a fabricated 0 (#3045 item 1).
     */
    total: number | null;
    vehicle_count: number;
    orders_rolled_up: number;
    /** Vehicles whose ordering end could not be established (see each vehicle's reason). */
    vehicles_ordering_end_unknown: number;
    /** Orders whose parent vehicle could not be established (listed in unresolved_orders). */
    orders_parent_unknown: number;
    /** expiring_orders_in_window.length. */
    expiring_orders_in_window: number;
    /** Every record ending in the window that this response lists: standalone + orders + unresolved orders. */
    records_in_window: number;
    /** The filters that actually shaped the query (normalized). */
    applied_filters: Record<string, unknown>;
    /** Arguments that did not shape the query, with the reason. */
    ignored_args: IgnoredArg[];
    window?: { after: string; through: string; as_of: string; months: number };
    /** Set when more rows matched than were returned. */
    incomplete_reason?: string;
    /**
     * Paging over the matched DB records (before rollup). `next_offset` is null on the last page.
     * `total` is the matched count (an upper bound by at most a few collapsed duplicates).
     */
    page?: { offset: number; limit: number; returned: number; total: number | null; has_more: boolean; next_offset: number | null };
    /**
     * Present when contracts ending within `months` were left out by default (no months_min given).
     * excluded_count counts matching RECORDS ending within `months` under the same filters (raw rows: duplicate rows
     * of one award are not collapsed, see excluded_count_basis). null = unknown: the count failed or was not returned,
     * or a competition intent (max_offers / competition) applies, which the count cannot apply. Never a guessed 0.
     */
    near_term?: { months: number; excluded_count: number | null; excluded_count_basis: 'records'; include_with: 'months_min=0'; reason: string };
    /**
     * Set by the tool when the derived state would mislead: 'filter_not_applied' (an unusable filter); 'partial' when
     * nothing is listed but near-term matches exist (left out by default); 'not_reported' when nothing is listed and
     * the near-term count is unknown. An empty list is 'none_found' (a verified zero) only when that count is 0.
     */
    result_state?: 'filter_not_applied' | 'partial' | 'not_reported';
    /**
     * Competition lookup coverage (only when the caller asked for it). checked = rows looked up; not_checked = rows
     * past COMPETITION_LOOKUP_CAP (competition: null). unknown = looked up but not established. Offers received is
     * reported only where the award record carries it: null means NOT REPORTED, never one bidder and never zero.
     */
    competition?: {
      source: 'usaspending_award'; checked: number; not_checked: number; competed: number; not_competed: number; unknown: number;
      offers_reported: number; set_aside_reported: number; from_parent_vehicle: number;
      /** Rows whose offer count is the parent VEHICLE's (the order's own record had none). */
      offers_from_parent_vehicle: number;
      /** all_matching = every row matching the filters was ranked on stored signals; returned_rows = only the rows listed. */
      ranked_from: 'all_matching' | 'returned_rows';
      /** How many contracts were ranked, and how many of the top were looked up. */
      ranked: number;
      looked_up: number;
      /** The ranking stopped at its row bound; more contracts matched than were ranked. */
      ranking_truncated?: true;
      /** The question's intent filter (max_offers / competition) and what it kept and left out. */
      intent?: { max_offers?: number; competition?: 'not_competed'; matched: number; no_match: number; not_reported: number; not_checked: number; line: string };
      /**
       * eligible_set_asides keeps rows whose stored set-aside is unknown. When the award-record lookup then shows a
       * set-aside the caller did not name (for example Buy Indian / ISBEE), the row is left out here and counted.
       */
      eligibility?: { removed_after_lookup: number; by_set_aside: Record<string, number>; line: string };
      /** Cite this line: "Competition checked on X of Y …; offers reported on N …". */
      coverage_line: string;
    };
  };
}

/**
 * Minimum lead time for a pursuable recompete, in months. The same rule the Coming back alerts use
 * (comingBackWindow in src/lib/alerts/coming-back-to-market.ts: lead < 3 months → excluded as too late).
 */
export const NEAR_TERM_DEFAULT_MONTHS = 3;

export async function expiringContracts(
  input: ExpiringContractsToolInput,
  deps: {
    vehicleLookup?: VehicleLookup;
    /** Attach how each returned award was competed. Off by default (report/match callers keep their latency). */
    competition?: boolean | { lookup?: CompetitionLookup; budgetMs?: number };
    /** Test seam: the verified follow-on sources (default: the #3153 guard's list, empty today). */
    verifiedFollowOnSources?: readonly string[];
  } = {},
): Promise<ExpiringContractsToolResult> {
  // Intent filters read competition facts, so they turn the lookups on (the stdio server does not pass competition).
  const maxOffers = Number.isInteger(input.max_offers) && (input.max_offers as number) >= 1 && (input.max_offers as number) <= 10 ? input.max_offers as number : undefined;
  const intentFilter = { ...(maxOffers ? { max_offers: maxOffers } : {}), ...(input.competition === 'not_competed' ? { competition: 'not_competed' as const } : {}) };
  const hasIntent = Object.keys(intentFilter).length > 0;
  const intentKey: CompetitionIntentKey | null = intentFilter.competition && !intentFilter.max_offers ? 'not_competed' : intentFilter.max_offers ? 'offers' : null;
  if (hasIntent && !deps.competition) deps = { ...deps, competition: true };
  const naicsGiven = input.naicsCodes?.length ? input.naicsCodes : input.naics;
  const naicsArg = resolveNaicsArg(naicsGiven);
  const stateArg = resolveStateArg(input.state);
  const ignored: IgnoredArg[] = [];
  if (naicsArg.invalid.length) {
    ignored.push({ arg: 'naics', value: naicsArg.invalid.join(', '), reason: 'invalid_value', detail: 'NAICS must be 2-6 digits' });
  }
  if (stateArg.invalid.length) {
    ignored.push({ arg: 'state', value: stateArg.invalid.join(', '), reason: 'invalid_value', detail: 'not a recognized US state or code' });
  }
  const queried: Record<string, string | number> = {};
  for (const [k, v] of Object.entries({
    naics: Array.isArray(input.naics) ? input.naics.join(',') : input.naics,
    agency: input.agency,
    state: Array.isArray(input.state) ? input.state.join(',') : input.state,
    months_window: input.months_window, months_min: input.months_min, likelihood: input.likelihood,
  })) {
    if (v !== undefined && v !== '') queried[k] = v as string | number;
  }
  // A filter whose every value was unrecognizable is NOT dropped: running without it would
  // answer a broader (national / all-industry) question and present it as this one.
  const naicsUnusable = naicsArg.invalid.length > 0 && naicsArg.codes.length === 0;
  const stateUnusable = stateArg.invalid.length > 0 && stateArg.codes.length === 0;
  if (naicsUnusable || stateUnusable) {
    return {
      queried, contracts: [], vehicles: [], unresolved_orders: [], expiring_orders_in_window: [],
      presentation: EXPIRING_PRESENTATION,
      _meta: {
        grounded: false, degraded: false, count: 0, total: 0, vehicle_count: 0, orders_rolled_up: 0,
        vehicles_ordering_end_unknown: 0, orders_parent_unknown: 0, expiring_orders_in_window: 0,
        records_in_window: 0, applied_filters: {}, ignored_args: ignored, result_state: 'filter_not_applied',
      },
    };
  }
  const pageLimit = Math.min(Math.max(Math.floor(Number(input.limit) || EXPIRING_DEFAULT_PAGE_SIZE), 1), 200);
  const pageOffset = Math.max(Math.floor(Number(input.offset) || 0), 0);
  // Contracts ending inside NEAR_TERM_DEFAULT_MONTHS are too late to pursue, yet soonest-first paging put
  // them at the top (reported: a renewal list led by contracts ending tomorrow). With no months_min they are
  // left out of the list and COUNTED in _meta.near_term — never silently dropped. A caller asking only
  // about the near term (months_window <= the threshold) or passing months_min (0 includes them) is obeyed.
  // The query floors a fractional months_window (3.5 → 3), so compare the floored value: a 3.5-month window is a
  // near-term question, not a list that would start 3 months out and end at 3 (empty).
  const nearTermDefault = input.months_min === undefined
    // months_window <= 0 is unset (the query falls back to its 18-month default), never a near-term question.
    && !(typeof input.months_window === 'number' && input.months_window > 0 && Math.floor(input.months_window) <= NEAR_TERM_DEFAULT_MONTHS);
  // ONE clock for both queries: two captures on opposite sides of midnight Eastern could list AND count a record.
  const now = new Date();
  const baseFilters = {
    naicsCodes: naicsArg.codes.length ? naicsArg.codes : undefined,
    agency: input.agency,
    states: stateArg.codes.length ? stateArg.codes : undefined,
    minValue: input.min_value,
    maxValue: input.max_value,
    likelihood: input.likelihood,
    eligibleSetAsides: input.eligible_set_asides,
  };
  const [res, nearTerm] = await Promise.all([
    queryExpiringContracts({
      ...baseFilters,
      monthsWindow: input.months_window,
      minMonthsWindow: nearTermDefault ? NEAR_TERM_DEFAULT_MONTHS : input.months_min,
      limit: pageLimit,
      offset: pageOffset,
      now,
      // Search depth: with competition on, rank the WHOLE filtered set on stored signals and bring the top rows in.
      ...(deps.competition ? { competitionPool: { rank: (rows: PoolRow[]) => orderLookupCandidates(rows, input.eligible_set_asides, intentKey), top: COMPETITION_LOOKUP_CAP } } : {}),
    }),
    // The near-term count is a plain COUNT under the same filters (no competition ranking: it lists nothing).
    nearTermDefault
      // upperExclusive: the window is (today, today+3mo), so the exact-3-month day is LISTED, never counted (#3045 item 4).
      ? queryExpiringContracts({ ...baseFilters, monthsWindow: NEAR_TERM_DEFAULT_MONTHS, upperExclusive: true, limit: 1, now })
      : Promise.resolve(null),
  ]);
  // #3178: Honor `limit` across ALL record types without displacing first-page DB rows
  // (so next_offset always advances over the exact records returned, never skipping any).
  // When no intent filter is active and competitionPool appended extra rows past pageLimit,
  // keep the requested DB page slice (<= pageLimit) and run competition lookups on those rows.
  const pageSliceOnly = !hasIntent && res.contracts.length > pageLimit;
  const activeRows = pageSliceOnly
    ? res.contracts.slice(0, Math.min(res.page_returned ?? pageLimit, pageLimit))
    : res.contracts;

  // B2 — orders under a vehicle are rolled up, not listed as recompetes. The parent's ordering
  // end is looked up (shared award-detail fetch, cached); failures stay UNKNOWN.
  const parentIds = activeRows
    .filter((c) => c.award_kind === 'order_under_vehicle' && c.parent_vehicle_id)
    .map((c) => c.parent_vehicle_id as string);
  const orderingEnds = parentIds.length
    ? await resolveVehicleOrderingEnds(parentIds, { lookup: deps.vehicleLookup })
    : new Map();
  const { standalone, vehicles, unresolved } = rollupOrdersByVehicle(activeRows, orderingEnds);

  // Near-term records left out by default: the RAW count; null = unknown (count failed or not returned, or a
  // competition intent applies that the count query cannot apply). undefined = no near-term default this call.
  const nearTermExcluded: number | null | undefined = nearTerm
    ? (nearTerm.degraded || hasIntent || typeof nearTerm.count !== 'number' ? null : nearTerm.count)
    : undefined;
  const orderVehicle = new Map<string, VehicleRollup>();
  for (const v of vehicles) for (const o of v.orders) orderVehicle.set(o.contract_id, v);
  const expiringOrders: ExpiringOrderInWindow[] = activeRows
    .filter((c) => orderVehicle.has(c.contract_id))
    .map((c) => {
      const v = orderVehicle.get(c.contract_id)!;
      return {
        ...c,
        parent_vehicle_piid: v.vehicle_piid,
        vehicle_ordering_end_date: v.ordering_end_date,
        vehicle_ordering_period_status: v.ordering_period_status,
      };
    });
  // Competition: the returned standalone contracts first, then in-window orders, capped.
  let competitionMeta: ExpiringContractsToolResult['_meta']['competition'];
  let intentMeta: NonNullable<ExpiringContractsToolResult['_meta']['competition']>['intent'];
  let eligibilityMeta: NonNullable<ExpiringContractsToolResult['_meta']['competition']>['eligibility'];
  let withCompetition: Array<ExpiringContract & WithCompetition> = standalone;
  let ordersOut: ExpiringOrderInWindow[] = expiringOrders;
  let facts: Map<string, CompetitionFacts> | null = null;
  let poolOk = false;
  let toCheckLen = 0;
  if (deps.competition) {
    const opt = typeof deps.competition === 'object' ? deps.competition : {};
    const candidates = [...standalone, ...expiringOrders].map((c) => c.contract_id).filter(Boolean) as string[];
    // Which rows get the capped lookup: ordered by what the answer ranks on, not end date alone (Agent 4 D1c).
    // Search depth: the top of the full-set ranking when the pool ran and its rows fit in the page (or under an
    // intent filter); otherwise the returned page rows, ordered the same way so every page row is eligible for lookup.
    poolOk = !pageSliceOnly && !!res.pool && !res.pool.degraded && res.pool.top_ids.length > 0;
    const present = new Set(candidates);
    const toCheck = poolOk
      ? res.pool!.top_ids.filter((id) => present.has(id)).slice(0, COMPETITION_LOOKUP_CAP)
      : orderLookupCandidates([...standalone, ...expiringOrders], input.eligible_set_asides, intentKey).slice(0, COMPETITION_LOOKUP_CAP);
    toCheckLen = toCheck.length;
    const lookup = opt.lookup ?? usaspendingCompetitionLookup;
    const started = Date.now();
    const budgetMs = opt.budgetMs ?? 10_000;
    // The row's agency / incumbent confirm a raw-PIID resolution (competition-facts pickUniqueAward).
    const hints = new Map([...standalone, ...expiringOrders].map((c) => [c.contract_id, { agency: c.awarding_agency ?? null, recipient: c.incumbent_name ?? null }]));
    facts = await competitionFactsFor(toCheck, lookup, { budgetMs, hints });
    // Orders whose own record leaves competition OR the offer count unestablished read the parent vehicle's record
    // (shared helper, same budget): Map recompete card, chat and MCP use the same rule.
    const orderParent = new Map(expiringOrders.filter((o) => o.parent_vehicle_id).map((o) => [o.contract_id, o.parent_vehicle_id as string]));
    await applyParentVehicleFallback(facts, orderParent, lookup, budgetMs - (Date.now() - started));
    const attach = <T extends ExpiringContract>(c: T): T & WithCompetition => {
      const f = facts!.get(c.contract_id);
      return fillCompetitionColumns({ ...c, competition: f ?? null, competition_status: f ? 'checked' as const : 'not_checked' as const });
    };
    // Ranked rows lead (in rank order) so a reader sees the least-competition candidates first; the rest keep their order.
    const rankAt = new Map(toCheck.map((id, i) => [id, i]));
    const byRank = <T extends ExpiringContract>(list: T[]) => (poolOk
      ? [...list].sort((a, b) => (rankAt.get(a.contract_id) ?? Infinity) - (rankAt.get(b.contract_id) ?? Infinity))
      : list);
    withCompetition = byRank(standalone).map(attach);
    ordersOut = byRank(expiringOrders).map(attach);
    // A row kept as "set-aside unknown" whose looked-up record names a set-aside the caller did not name is not
    // eligible after all (AP-H1, 2026-12-21: 9 of 25 rows for a WOSB were Buy Indian / ISBEE). Stored values were
    // already filtered by the query, so only looked-up values are checked here.
    if (input.eligible_set_asides?.length) {
      const bySetAside: Record<string, number> = {};
      const eligible = <T extends ExpiringContract & WithCompetition>(c: T) => {
        if (!c.set_aside_type_source || c.set_aside_type_source === 'stored') return true;
        if (setAsideAllowed(c.set_aside_type, input.eligible_set_asides)) return true;
        const k = String(c.set_aside_type);
        bySetAside[k] = (bySetAside[k] ?? 0) + 1;
        return false;
      };
      withCompetition = withCompetition.filter(eligible);
      ordersOut = ordersOut.filter(eligible);
      const removed = Object.values(bySetAside).reduce((a, b) => a + b, 0);
      if (removed) {
        eligibilityMeta = {
          removed_after_lookup: removed,
          by_set_aside: bySetAside,
          line: `Left out ${removed} contract${removed === 1 ? '' : 's'} whose award record shows a set-aside outside ${input.eligible_set_asides.join(', ')} (${Object.entries(bySetAside).map(([k, n]) => `${k}: ${n}`).join('; ')}); their stored set-aside was blank.`,
        };
      }
    }
    // Intent filter: keep rows whose KNOWN facts match; count what was left out and why (never read as low).
    if (hasIntent) {
      const tally = { matched: 0, no_match: 0, not_reported: 0, not_checked: 0 };
      const keep = <T extends ExpiringContract & WithCompetition>(c: T) => {
        const m = intentMatch(c, intentFilter);
        if (m === 'match') { tally.matched++; return true; }
        if (m === 'no_match') tally.no_match++;
        else if (c.competition_status === 'checked') tally.not_reported++;
        else tally.not_checked++;
        return false;
      };
      withCompetition = withCompetition.filter(keep);
      ordersOut = ordersOut.filter(keep);
      const what = [intentFilter.max_offers ? `${intentFilter.max_offers === 1 ? 'one offer' : `${intentFilter.max_offers} or fewer offers`}` : '', intentFilter.competition ? 'not competed' : ''].filter(Boolean).join(' or ');
      intentMeta = {
        ...intentFilter, ...tally,
        line: `Kept only contracts recorded as ${what}: ${tally.matched} matched; ${tally.no_match} did not; ${tally.not_reported} looked up with no offer count or class reported and ${tally.not_checked} not looked up were left out (never counted as low competition).`,
      };
    }
  }
  // #3178: order pursuable (competed and unknown/not-established) rows ahead of not_competed unless the caller
  // explicitly asked for not_competed, then apply ONE shared `pageLimit` record budget across contracts[],
  // expiring_orders_in_window[], and unresolved_orders[], and rebuild vehicle aggregates from retained orders.
  if (input.competition !== 'not_competed') {
    withCompetition = orderCompetedFirst(withCompetition);
    ordersOut = orderCompetedFirst(ordersOut);
  }
  // The cursor advances past EVERY DB page row (page_consumed), so a page row that survives the intent filter is
  // never cut here: the budget trims only the pooled extras (rows that joined page 1 from the full-set ranking).
  // Page rows number <= page_returned <= pageLimit, so they always fit; extras take whatever budget is left.
  const pageRowCount = res.page_returned ?? pageLimit;
  const pageRowIds = new Set(activeRows.slice(0, pageRowCount).map((c) => c.contract_id));
  const isPageRow = (c: { contract_id: string }) => pageRowIds.has(c.contract_id);
  let extrasBudget = Math.max(0, pageLimit - withCompetition.filter(isPageRow).length - ordersOut.filter(isPageRow).length - unresolved.filter(isPageRow).length);
  const withExtrasBudget = <T extends { contract_id: string }>(list: T[]): T[] => list.filter((c) => {
    if (isPageRow(c)) return true;
    if (extrasBudget <= 0) return false;
    extrasBudget--;
    return true;
  });
  // Follow-on timing is display logic on the end date and today (no stored follow-on link, no fetch).
  const contractsPage = withExtrasBudget(withCompetition);
  // Outcome from VERIFIED follow-on links only; with none verified this is unknown for every row and runs no query.
  const outcomes = await outcomesFor(getReadClient, contractsPage, deps.verifiedFollowOnSources);
  const contractsOut = contractsPage.map((c, i) => ({
    ...c,
    follow_on_timing: recompeteTiming(c.period_of_performance_current_end ?? null, now.getTime()),
    follow_on_outcome: outcomes[i],
  }));
  const boundedOrdersOut = withExtrasBudget(ordersOut);
  const boundedUnresolved = withExtrasBudget(unresolved);
  const keptOrderIds = new Set(boundedOrdersOut.map((o) => o.contract_id));
  const boundedVehicles = vehicles
    .map((v) => {
      const kept = v.orders.filter((o) => keptOrderIds.has(o.contract_id));
      if (!kept.length) return null;
      return {
        ...v,
        orders: kept,
        orders_in_result: kept.length,
        orders_obligated_in_result: kept.reduce((n, o) => n + (Number(o.total_obligation) || 0), 0), // zero-ok: matches vehicle-rollup.ts sum of known retained order obligations
        holders_in_result: Array.from(new Set(kept.map((o) => (o.incumbent_name || '').trim()).filter(Boolean))),
      };
    })
    .filter((v): v is VehicleRollup => v !== null);
  const keptVehicleOrderIds = new Set(boundedVehicles.flatMap((v) => v.orders.map((o) => o.contract_id)));
  const finalOrdersOut = boundedOrdersOut.filter((o) => keptVehicleOrderIds.has(o.contract_id));

  // Derive grounded from the rows actually returned (after intent filtering and record budgeting).
  const grounded = contractsOut.length > 0 || boundedVehicles.length > 0 || boundedUnresolved.length > 0;
  // #3045 item 1: an EMPTY list page with no exact count from Supabase is UNKNOWN, never a verified zero.
  const listCountUnknown = !grounded && !res.degraded && res.count == null;

  if (deps.competition && facts) {
    // When an intent or eligibility filter ran, report competition coverage over the full candidate set checked
    // (matches the filters' tallies); otherwise report over the bounded returned rows so counts match what the caller received.
    const scopeIds = hasIntent || !!eligibilityMeta
      ? new Set([...standalone, ...expiringOrders].map((c) => c.contract_id).filter(Boolean) as string[])
      : new Set([...contractsOut, ...finalOrdersOut].map((c) => c.contract_id).filter(Boolean) as string[]);
    const scopedFacts = [...scopeIds].map((id) => facts!.get(id)).filter((f): f is CompetitionFacts => !!f);
    const counts = competitionCounts(scopedFacts);
    const offersReported = scopedFacts.filter((f) => f.offers_received != null).length;
    const setAsideReported = scopedFacts.filter((f) => f.set_aside_reported != null).length;
    const notChecked = scopeIds.size - scopedFacts.length;
    const offersFromParent = scopedFacts.filter((f) => f.offers_source === 'usaspending_parent_idv').length;
    competitionMeta = {
      source: 'usaspending_award',
      checked: scopedFacts.length,
      not_checked: notChecked,
      ...counts,
      offers_reported: offersReported,
      set_aside_reported: setAsideReported,
      from_parent_vehicle: scopedFacts.filter((f) => f.source === 'usaspending_parent_idv').length,
      offers_from_parent_vehicle: offersFromParent,
      ranked_from: poolOk ? 'all_matching' as const : 'returned_rows' as const,
      ranked: poolOk ? res.pool!.ranked : scopeIds.size,
      looked_up: toCheckLen,
      ...(res.pool?.truncated ? { ranking_truncated: true } : {}),
      ...(intentMeta ? { intent: intentMeta } : {}),
      ...(eligibilityMeta ? { eligibility: eligibilityMeta } : {}),
      coverage_line: `${poolOk
        ? `Ranked ${res.pool!.ranked}${res.pool!.truncated ? ' (the first, by contract id; more matched)' : ''} matching contracts on stored signals (set-aside fit, recorded offers, value, end date); looked up the top ${toCheckLen}. `
        : ''}Competition checked on ${scopedFacts.length} of ${scopeIds.size} contracts; offers reported on ${offersReported}${offersFromParent ? ` (${offersFromParent} from the parent vehicle)` : ''}, set-aside reported on ${setAsideReported}${notChecked ? `; ${notChecked} not checked (lookup cap)` : ''}.${eligibilityMeta ? ` ${eligibilityMeta.line}` : ''}${intentMeta ? ` ${intentMeta.line}` : ''}`,
    };
  }
  const applied: Record<string, unknown> = {};
  if (naicsArg.codes.length) applied.naics = naicsArg.codes;
  if (stateArg.codes.length) applied.state = stateArg.codes;
  if (input.agency) applied.agency = input.agency;
  if (res.window) applied.months_window = res.window.months;
  if (input.months_min !== undefined) applied.months_min = input.months_min;
  else if (nearTermDefault) applied.months_min = NEAR_TERM_DEFAULT_MONTHS;
  if (input.min_value !== undefined) applied.min_value = input.min_value;
  if (input.max_value !== undefined) applied.max_value = input.max_value;
  if (input.likelihood) applied.likelihood = input.likelihood;
  if (input.eligible_set_asides?.length) applied.eligible_set_asides = input.eligible_set_asides;
  if (intentFilter.max_offers) applied.max_offers = intentFilter.max_offers;
  if (intentFilter.competition) applied.competition = intentFilter.competition;
  if (input.max_offers !== undefined && !intentFilter.max_offers) ignored.push({ arg: 'max_offers', value: String(input.max_offers), reason: 'invalid_value', detail: 'a whole number from 1 to 10' });
  // Advance by the rows taken from the requested page; pooled extra rows never shift the cursor or hide page rows.
  const rowsReturned = res.page_returned !== undefined
    ? Math.min(res.page_returned, activeRows.length)
    : activeRows.length;
  // Advance by RAW rows consumed (collapsed twins count), never by rows shown: `total` and `offset`
  // index raw records, so advancing by the deduplicated count would repeat rows on the next page.
  const rawConsumed = res.page_consumed ?? rowsReturned;
  const hasMore = !res.degraded && res.total > pageOffset + rawConsumed;
  const nextOffset = hasMore ? pageOffset + rawConsumed : null;
  const incomplete = hasMore
    ? `returned records ${pageOffset + 1}-${pageOffset + rawConsumed} of ${res.total} matching; call again with offset=${nextOffset} for the next page, or narrow the filters, before saying this is the full list`
    : undefined;
  // A later LAST page that eligibility / intent pruning emptied: has_more is false, so nothing says "page on", but the
  // earlier pages held matches (total > 0). Page-scoped empty, never a verified zero for the whole query.
  const emptiedLaterPage = !grounded && !res.degraded && !incomplete && !listCountUnknown && pageOffset > 0 && res.total > 0;
  const result: ExpiringContractsToolResult = {
    queried,
    contracts: contractsOut,
    // Listed before vehicles[] (a large nested block) so a reader does not skim past in-window orders.
    expiring_orders_in_window: finalOrdersOut,
    unresolved_orders: boundedUnresolved,
    vehicles: boundedVehicles,
    presentation: EXPIRING_PRESENTATION,
    _meta: {
      grounded,
      degraded: res.degraded,
      count: contractsOut.length,
      total: listCountUnknown ? null : res.total,
      vehicle_count: boundedVehicles.length,
      orders_rolled_up: boundedVehicles.reduce((n, v) => n + v.orders_in_result, 0),
      vehicles_ordering_end_unknown: boundedVehicles.filter((v) => v.ordering_end_status === 'unknown').length,
      orders_parent_unknown: boundedUnresolved.length,
      expiring_orders_in_window: finalOrdersOut.length,
      records_in_window: contractsOut.length + finalOrdersOut.length + boundedUnresolved.length,
      applied_filters: applied,
      ignored_args: ignored,
      ...(res.window ? { window: res.window } : {}),
      ...(incomplete ? { incomplete_reason: incomplete } : {}),
      ...(nearTerm ? {
        near_term: {
          months: NEAR_TERM_DEFAULT_MONTHS,
          // The RAW count (null when Supabase returned none: never the page length), and null under a competition intent
          // the count query cannot apply (it would count awards the intent excludes).
          excluded_count: nearTermExcluded ?? null,
          excluded_count_basis: 'records' as const,
          include_with: 'months_min=0' as const,
          reason: `contracts ending within ${NEAR_TERM_DEFAULT_MONTHS} months are too late to pursue as a recompete and are not listed by default`,
        },
      } : {}),
      // An EMPTY list is a verified zero only when the near-term count is 0: matches left out by default → 'partial';
      // an unknown near-term count → 'not_reported' (never 'none_found').
      // Never overrides the paging guidance (a page of duplicates with more rows left is still "page on").
      ...(nearTerm && !grounded && !res.degraded && !incomplete && nearTermExcluded !== 0
        ? { result_state: (nearTermExcluded === null ? 'not_reported' : 'partial') as 'partial' | 'not_reported', ...(nearTermExcluded ? { incomplete_reason: `${nearTermExcluded} matching record(s) end within ${NEAR_TERM_DEFAULT_MONTHS} months and are not listed by default (months_min=0 includes them)` } : {}) }
        : {}),
      // The list's OWN count is unknown on an empty page: not_reported, never none_found (overrides the near-term state).
      ...(listCountUnknown && !incomplete ? { result_state: 'not_reported' as const } : {}),
      // An empty page with more pages to read (eligibility / intent pruning emptied it) is never a verified zero.
      ...(!grounded && !res.degraded && (incomplete || emptiedLaterPage) ? { result_state: 'partial' as const } : {}),
      ...(!res.degraded ? {
        page: { offset: pageOffset, limit: pageLimit, returned: rowsReturned, total: listCountUnknown ? null : res.total, has_more: hasMore, next_offset: nextOffset },
      } : {}),
      ...(competitionMeta ? { competition: competitionMeta } : {}),
    },
  };
  if (mcpFlags.aiHint) {
    const top = [...contractsOut]
      .filter((c) => c.period_of_performance_current_end)
      .sort((a, b) => String(a.period_of_performance_current_end).localeCompare(String(b.period_of_performance_current_end)))[0]
      ?? contractsOut[0];
    result._ai_hint = {
      summary: res.degraded
        ? 'Recompete lookup errored — retry; do not state there are no expiring contracts.'
        : grounded
        ? `${contractsOut.length} standalone contract(s) expiring in-window${top ? ` (soonest: ${top.incumbent_name ?? 'incumbent n/a'} @ ${top.awarding_agency ?? 'agency n/a'} ends ${top.period_of_performance_current_end ?? '?'})` : ''}; ${boundedVehicles.length} vehicle(s) with orders flowing under them.`
        // An empty page with more rows left: page on, never "change the window".
        : incomplete
        ? `This page listed nothing new, but more matching rows remain: ${incomplete}.`
        : emptiedLaterPage
        ? `This last page listed nothing: its rows were left out by the filters, but ${res.total} record(s) matched in total and earlier pages may have listed some (offset ${pageOffset}). This is a page-scoped empty, not a verified zero for the whole query.`
        // The list's own count is unknown on an empty page (#3045): not a verified zero.
        : listCountUnknown
        ? 'No expiring contracts were returned, but the match count could not be confirmed, so this is not a verified zero. Retry, or narrow the filters.'
        : nearTermExcluded !== undefined && nearTermExcluded !== 0
        // Everything that matched may end within the near-term window, which is left out by default: say so.
        ? `None listed: contracts ending within ${NEAR_TERM_DEFAULT_MONTHS} months are left out by default (see _meta.near_term). Pass months_min=0 to include them, or drop filters.`
        : 'No expiring contracts matched. Widen months_window or drop filters.',
      how_to_use: grounded
        ? 'contracts[] are standalone awards: incumbent_name = who to unseat; period_of_performance_current_end = the current period end (the clock); period_of_performance_potential_end = the end if every option is exercised — a base period ending soon with options running later is not the contract\'s end; total_obligation = dollars obligated to date; potential_total_value = the award ceiling ONLY when a source reported one (ceiling_basis=source_reported, or award_record = base plus all options from the award record read for that row) — null with ceiling_basis=not_established means the ceiling is unknown here, never that it equals the obligation; get_award_detail returns the award record\'s ceiling. '
          + `capture_start_date is a SUGGESTED capture start derived by rule (capture_start_basis: PoP end − 12 months) — say "${CURRENT_END_LABEL} <end>. Suggested capture start: <date>." Never call either a recompete date. ${CURRENT_END_NOTE} estimated_recompete_date is null: no source establishes when the follow-on will be solicited. `
          + 'unresolved_orders[] are task/delivery orders whose parent vehicle is not recorded (parent_vehicle = UNKNOWN) — not recompetes, and not grouped. '
          + 'vehicles[] are task/delivery orders grouped by parent vehicle — orders are NOT re-competed on their own; ordering_end_date is the vehicle\'s recompete signal, and null means unknown; ordering_period_status=closed means the vehicle already stopped taking orders (its follow-on is not established here). Present them as "work flowing under <vehicle>", a teaming/sub-under lead, never as recompetes. '
          + 'set_aside_type is the ELIGIBILITY GATE and the first thing to surface for a small business: "SB-Total"/"8(a)"/"SDVOSB"/"WOSB"/"HUBZone" mean the large primes are legally barred from bidding, while "Full & Open" means they are not. '
          + 'A small firm asking "what can I win" wants the set-aside rows, not the biggest dollar rows — a $90M Full & Open recompete held by a top-10 prime is not a target, and listing it as one reads as noise.'
        : incomplete
        ? `Page on before concluding anything: ${incomplete}. Do not change the date window to find these rows.`
        : emptiedLaterPage
        ? `This is an empty LAST page (offset ${pageOffset}), not a result for the whole query: ${res.total} record(s) matched in total and earlier pages may have listed some. Do not say none matched; refer back to the earlier pages or start again at offset=0.`
        : listCountUnknown
        ? 'Nothing came back, but the match count could not be confirmed (_meta.result_state not_reported, _meta.total null). Say the lookup could not confirm the count; do not say none matched.'
        : nearTermExcluded !== undefined && nearTermExcluded !== 0
        // Never "none matched" when matches were left out by default (or their count is unknown).
        ? (nearTermExcluded === null
          ? `Nothing is LISTED. Records ending within ${NEAR_TERM_DEFAULT_MONTHS} months are left out by default and their count is unknown (_meta.near_term), so matches may exist there. Say so, and offer months_min=0 to check; do not say none matched.`
          : `Nothing is LISTED, but ${nearTermExcluded} matching record(s) end within ${NEAR_TERM_DEFAULT_MONTHS} months and are left out by default (_meta.near_term). Say so, and offer months_min=0 to list them; do not say none matched.`)
        : 'No grounded contracts; say none matched rather than inventing one.',
      key_caveats: [
        'vehicles[] groups orders by the parent IDV recorded on each order. Holders of a multiple-award vehicle each hold their own IDV number, so sibling IDVs from one solicitation appear as separate vehicles; holders_in_result lists only holders seen in these rows.',
        'competition.order_competed_among_holders (orders): false = this order was issued under a fair-opportunity exception (competition.order_fair_opportunity names it) even when class=competed (the vehicle was competed); null = not reported.',
        'place_of_performance_state / place_of_performance_city are the place of performance as reported by USASpending (place_of_performance_source=usaspending_award when filled from the award record); null means not reported or not checked.',
        'recompete_likelihood is an inference; some contracts get extended or not recompeted. not_recurring = a one-time construction/alteration project (definitive contract, construction PSC/NAICS; see recompete_likelihood_basis): present it as a finished project, not a recompete target.',
        'competition is read from each award\'s own USASpending record (orders fall back to the parent vehicle, competition.source=usaspending_parent_idv): class competed | not_competed | unknown. set_aside_type / number_of_offers / competition_type are filled from that record when the stored row had none (competition_fields_source). number_of_offers null = NOT REPORTED on the award, never "1 bidder" or zero. competition_status=not_checked = not looked up (past the lookup cap) — say so, never "not established". Cite _meta.competition.coverage_line.',
        // set_aside_type is NULL on ~65% of rows (only PIIDs matched in the BQ awards
        // backfill carry it). NULL means UNKNOWN, never "Full & Open" — do not tell a
        // user a contract is open to them because the field is empty.
        'set_aside_type is only known for contracts matched in the awards backfill; NULL means unknown, NOT unrestricted.',
      ],
    };
  }
  return result;
}
