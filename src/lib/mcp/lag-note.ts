/**
 * Structured lag notes (Agent 4 queue, 2026-11-28): every time-series award tool result carries `_meta.lag` with the
 * SOURCE of the delay and the RULE, in words with no data date, so an answer can say "recent awards may not appear
 * yet" instead of "no awards" and never writes "as of <date>" (Eric, 2026-11-27: no data-freshness dates).
 *
 * Added centrally in runMcpTool, so chat (standard and research) and hosted MCP see the same field. Additive: the
 * existing `_meta.lag_note` strings (which carry machine dates for the model's reasoning) are unchanged.
 *
 * `applies`:
 *   true      the tool's own result shows the window reaches the delay with Defense in scope
 *             (search_past_contracts set lag_note; buying offices / vehicle mix set defense_lag)
 *   false     the tool's own result shows the delay does not apply: a window older than the delay, or positive civilian
 *             evidence (a resolved non-DoD toptier code, or agency fields naming only non-Defense agencies)
 *   'unknown' the tool does not check; the rule still holds whenever the latest months look thin
 */

import { isDodAgency } from '@/lib/usaspending/freshness';

export type LagRule = 'dod_90_day';

export interface LagNote {
  rule: LagRule;
  /** Human-readable source of the rule, and its official page (quoted in answers that state the delay). */
  source: string;
  source_url: string;
  applies: boolean | 'unknown';
  /** What an answer may say, in plain words. Never a date. */
  text: string;
}

export const DOD_LAG_SOURCE = 'USAspending: About the Data';
export const DOD_LAG_SOURCE_URL = 'https://www.usaspending.gov/data/about-the-data-download.pdf';
export const DOD_LAG_TEXT =
  'Defense contract data (DoD and the Army Corps of Engineers) is published on a 90-day delay, so the most recent'
  + ' months may be incomplete. If recent months look thin, say the recent awards may not be published yet, never that'
  + ' no award was made.';

/**
 * Tools whose results are award data over time (USAspending / FPDS contract actions, directly or via the BigQuery
 * warehouse). Not here on purpose: get_sba_goaling_share (the SBA scorecard is a published annual report, not
 * transaction data) and get_agency_budget_trends (enacted budgets, not awards).
 */
export const TIME_SERIES_LAG_TOOLS: ReadonlySet<string> = new Set([
  'search_past_contracts',
  'get_recipient_annual_obligations',
  'get_contractor_award_history',
  'get_agency_spending_detail',
  'get_buying_offices',
  'get_vehicle_spend_mix',
]);

function appliesFor(name: string, meta: Record<string, unknown>, args: Record<string, unknown>, result: unknown): LagNote['applies'] {
  if (name === 'search_past_contracts') {
    if (typeof meta.lag_note === 'string' && meta.lag_note) return true;
    // assessPublicationLag only runs on a date window; without one the tool did not check.
    return args.date_from || args.date_to ? false : 'unknown';
  }
  if (name === 'get_buying_offices' || name === 'get_vehicle_spend_mix') {
    // warehouseDefenseLag returns a note only with Defense evidence in the tool's own rows and a recent window.
    if (meta.defense_lag && typeof meta.defense_lag === 'object') return true;
    return 'defense_lag' in meta ? false : 'unknown';
  }
  // get_recipient_annual_obligations' WAREHOUSE path runs the Defense-evidence check itself (warehouseDefenseLag on
  // the family's own DoD obligations): a lag_note means the delay applies; none means it was ruled out (no Defense
  // dollars, or an older window). Never 'unknown' after that check (Codex on #2648: a VA-only series).
  if (name === 'get_recipient_annual_obligations' && meta.source === 'warehouse') {
    return typeof meta.lag_note === 'string' && meta.lag_note ? true : false;
  }
  // The LIVE path runs assessPublicationLag itself (#3081): a lag_note means the delay applies. With none, either the
  // window ends before the delay (no agency, or a Defense agency) or a civilian agency filter was applied. A civilian
  // filter is proof only when it returned rows: USAspending matched that toptier name, so the series is that agency's
  // alone. A civilian-looking name that returned nothing may simply be unrecognised, so it stays unknown.
  if (name === 'get_recipient_annual_obligations' && meta.source === 'usaspending_live') {
    if (typeof meta.lag_note === 'string' && meta.lag_note) return true;
    if (meta.degraded === true) return 'unknown';
    const named = typeof args.agency === 'string' ? args.agency.trim() : '';
    if (!named || isDodAgency(named)) return false;
    return meta.grounded === true ? false : 'unknown';
  }
  if (DEFENSE_SCOPE_TOOLS.has(name)) return defenseScope(args, result);
  return 'unknown';
}

const COMPLETE_SHARE = 0.995;

/**
 * Do the rows in this result show only PART of the scope (#3081)? Then civilian rows are not proof the scope is
 * civilian: Defense dollars may sit in what was not shown. Signals: the tool marks the result partial or truncated; a
 * top-N list whose shares do not cover the whole; a per-year agency breakdown that sums to less than the year's total;
 * a recent-awards list clipped below the award count; an explicit `*_capped` flag. A share-bearing top list that covers
 * the whole (and is not flagged capped) proves its object complete, whatever else in that object was clipped.
 */
export function scopeMayBeTruncated(result: unknown): boolean {
  const meta = (result && typeof result === 'object' ? (result as { _meta?: Record<string, unknown> })._meta : undefined) ?? {};
  if (meta.partial === true || meta.truncated === true || meta.result_state === 'partial' || (typeof meta.incomplete_reason === 'string' && meta.incomplete_reason)) return true;
  const walk = (v: unknown): boolean => {
    if (Array.isArray(v)) return v.some(walk);
    if (!v || typeof v !== 'object') return false;
    const o = v as Record<string, unknown>;
    // An explicit cap flag (top_agencies_capped) means rows were left out. Shares are net obligations, so a capped list
    // can still sum to 100% while an omitted agency nets to $0: the flag wins over the shares (Codex pre-check, #3081).
    if (Object.entries(o).some(([k, x]) => /capped$/i.test(k) && x === true)) return true;
    let coveredByShares = false;
    for (const [k, x] of Object.entries(o)) {
      if (!/^top/i.test(k) || !Array.isArray(x)) continue;
      const shares = x.map((i) => (i && typeof i === 'object' ? (i as { share?: unknown }).share : undefined)).filter((n): n is number => typeof n === 'number');
      if (!shares.length) continue;
      if (shares.reduce((a, b) => a + b, 0) < COMPLETE_SHARE) return true;
      coveredByShares = true;
    }
    if (!coveredByShares) {
      const total = typeof o.totalObligations === 'number' ? o.totalObligations : null;
      if (total && total > 0 && Array.isArray(o.agencyBreakdown)) {
        const sum = o.agencyBreakdown.reduce((a: number, i) => a + (i && typeof i === 'object' && typeof (i as { amount?: unknown }).amount === 'number' ? (i as { amount: number }).amount : 0), 0);
        if (sum < total * COMPLETE_SHARE) return true;
      }
      const count = o.summary && typeof o.summary === 'object' ? (o.summary as { awardCount?: unknown }).awardCount : undefined;
      if (typeof count === 'number' && Array.isArray(o.recentAwards) && o.recentAwards.length < count) return true;
    }
    for (const [k, x] of Object.entries(o)) {
      if (ECHO_KEYS.has(k)) continue;
      if (walk(x)) return true;
    }
    return false;
  };
  return walk(result);
}

/**
 * Tools whose scope (an agency argument, or the agencies in their own rows) decides whether Defense data is in it.
 * The lag rule is Defense-specific, so a purely civilian scope is `false` (Agent 4 review, 2026-11-29): a thin civilian
 * series must never pick up the Defense line.
 */
const DEFENSE_SCOPE_TOOLS: ReadonlySet<string> = new Set(['get_recipient_annual_obligations', 'get_contractor_award_history', 'get_agency_spending_detail']);

/**
 * Keys that echo the caller's own arguments back (get_recipient_annual_obligations returns `queried.agency`). An echo
 * is the raw argument, never evidence of what the tool resolved (Reviewer A on #2727), so neither scan reads it.
 */
const ECHO_KEYS: ReadonlySet<string> = new Set(['_meta', 'queried', 'query', 'applied_filters', 'ignored_args', 'input', 'args', 'arguments', 'request', 'params']);

/**
 * Every string value under a key containing "agency" (awarding_agency, agency, top_agencies[].name, …). Only keys
 * matching /agenc/ are read: an office or recipient name elsewhere is never taken as agency evidence.
 */
function agenciesIn(v: unknown, underAgencyKey = false, out: string[] = []): string[] {
  if (typeof v === 'string') { if (underAgencyKey && v.trim()) out.push(v); return out; }
  if (Array.isArray(v)) { for (const x of v) agenciesIn(x, underAgencyKey, out); return out; }
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (ECHO_KEYS.has(k)) continue;
      agenciesIn(x, underAgencyKey || /agenc/i.test(k), out);
    }
  }
  return out;
}

/** Every `toptier_code` value in the result (USAspending parent codes; '097' = DoD). */
function toptierCodesIn(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) { for (const x of v) toptierCodesIn(x, out); return out; }
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (ECHO_KEYS.has(k)) continue;
      if (k === 'toptier_code' && (typeof x === 'string' || typeof x === 'number')) out.push(String(x).padStart(3, '0'));
      else toptierCodesIn(x, out);
    }
  }
  return out;
}

/**
 * Defense scope for the three series tools. `false` only on POSITIVE civilian evidence in the tool's own result
 * (Reviewer A on #2727): a resolved non-DoD toptier code, or agency fields that name only non-Defense agencies.
 * Anything Defense (toptier '097', a Defense row, a Defense argument) or unproven (grounded=false, nothing resolved,
 * only the raw argument) stays 'unknown', so a real Defense delay is never hidden.
 */
export function defenseScope(args: Record<string, unknown>, result: unknown): LagNote['applies'] {
  const meta = (result && typeof result === 'object' ? (result as { _meta?: { grounded?: unknown } })._meta : undefined) ?? {};
  if (meta.grounded === false) return 'unknown';
  const named = typeof args.agency === 'string' ? args.agency.trim() : '';
  const codes = toptierCodesIn(result);
  const seen = agenciesIn(result);
  if (codes.includes('097') || seen.some((a) => isDodAgency(a)) || (named && isDodAgency(named))) return 'unknown';
  if (codes.length) return false; // resolved, and no code is DoD
  // Every named agency in the rows is non-Defense, but the rows must cover the whole scope (#3081).
  if (seen.length) return scopeMayBeTruncated(result) ? 'unknown' : false;
  return 'unknown'; // only the raw argument, or nothing resolved: not proof
}

/** The lag note for one tool result, or null when the tool is not a time-series award tool. */
export function lagNoteFor(name: string, result: unknown, args: Record<string, unknown> = {}): LagNote | null {
  if (!TIME_SERIES_LAG_TOOLS.has(name) || !result || typeof result !== 'object') return null;
  const meta = ((result as { _meta?: unknown })._meta && typeof (result as { _meta?: unknown })._meta === 'object'
    ? (result as { _meta: Record<string, unknown> })._meta
    : {}) as Record<string, unknown>;
  return { rule: 'dod_90_day', source: DOD_LAG_SOURCE, source_url: DOD_LAG_SOURCE_URL, applies: appliesFor(name, meta, args, result), text: DOD_LAG_TEXT };
}

/**
 * Sets `_meta.lag` on a time-series tool result (in place) when the delay applies or may apply (true / 'unknown').
 * Never when the tool's own check says it does not (applies false). Never throws; never overwrites a tool's own `lag`.
 */
export function annotateLag(name: string, result: unknown, args: Record<string, unknown> = {}): void {
  const lag = lagNoteFor(name, result, args);
  // applies:false = the tool checked and the delay does not apply (a civilian agency, an older window): no field, so
  // nothing invites a "not yet published" reason for a thin civilian result (Agent 4 review, 2026-11-29).
  if (!lag || lag.applies === false) return;
  const r = result as { _meta?: Record<string, unknown> };
  if (!r._meta || typeof r._meta !== 'object') r._meta = {};
  if (r._meta.lag === undefined) r._meta.lag = lag;
}
