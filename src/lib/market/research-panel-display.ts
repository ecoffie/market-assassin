/**
 * Display rules for Market Research panel numbers that used to turn UNKNOWN into a
 * confident value (docs/engineering/a-number-is-a-product-feature.md):
 *
 *  - A report section the server did not include (Free tier, or a request that went
 *    out without a session) rendered "Incumbent primes 0" / "Upcoming opportunities 0".
 *    Absent is not zero.
 *  - "Agencies to review" showed "…" for as long as the page stayed open whenever the
 *    agency fetch failed or came back empty in Sport keyword mode, because the
 *    loading condition was "no rows yet", which a failure never changes.
 *  - An FPDS leaderboard card whose upstream request failed said "No data for this
 *    NAICS + filter".
 */

/**
 * idle        — no fetch for this search yet (about to start if the table is mounted)
 * interrupted — the table unmounted (e.g. Map → Reports) while the fetch was in flight;
 *               it will not finish, so the result is unknown
 */
export type AgencyFetchStatus = 'idle' | 'loading' | 'ok' | 'error' | 'skipped' | 'interrupted';

/**
 * The settled outcome of one agency search, kept by the PARENT so it survives the
 * agency table unmounting on a view switch. `key` identifies the search
 * (agencySearchKey) so an outcome is never applied to a different search.
 */
export interface AgencyFetchOutcome {
  key: string;
  status: AgencyFetchStatus;
}

export function agencySearchKey(parts: ReadonlyArray<string | boolean | null | undefined>): string {
  return JSON.stringify(parts.map((p) => (p === undefined ? null : p)));
}

/** A States filter as a search-key part: trimmed, uppercased, de-duplicated, sorted. Order never matters. */
export function stateSetKey(states: ReadonlyArray<string> | null | undefined): string {
  return [...new Set((states || []).map((s) => String(s).trim().toUpperCase()).filter(Boolean))].sort().join(',');
}

/** The status that applies to the CURRENT search: an outcome for another search is 'idle'. */
export function statusForSearch(outcome: AgencyFetchOutcome | null, key: string): AgencyFetchStatus {
  return outcome && outcome.key === key ? outcome.status : 'idle';
}

/**
 * The first positive count among the sources, else 0 when at least one source
 * actually reported a number, else null (no source reported: unknown).
 * Mirrors the old `a || b || 0` precedence without inventing the trailing 0.
 */
export function knownCount(...values: Array<number | null | undefined>): number | null {
  let sawNumber = false;
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      sawNumber = true;
      if (v > 0) return v;
    }
  }
  return sawNumber ? 0 : null;
}

/** Render a knownCount result: null is shown as an em dash, never as 0. */
export function formatKnownCount(value: number | null): string {
  return value === null ? '—' : value.toLocaleString();
}

export interface AgenciesToReviewInput {
  status: AgencyFetchStatus;
  /** Sport mode with a real keyword: the generate-all buyer fallback is the wrong market. */
  sportKeywordActive: boolean;
  /** Authoritative agency rows reported by the agency table. */
  tmrRowCount: number;
  /** The search (agencySearchKey) that produced those rows, or null if unknown. */
  tmrRowsKey: string | null;
  /** The current search. Rows from any other search are not this market's count. */
  searchKey: string;
  /** Whether the agency table (the only thing that runs the fetch) is on screen. */
  tableMounted: boolean;
  /** The existing fallback chain (rolled-up chart buyers || report buyers). */
  fallbackCount: number;
}

/** '…' while the authoritative rows are genuinely still coming, '—' when they never will. */
export function agenciesToReviewDisplay(input: AgenciesToReviewInput): string {
  const { status, sportKeywordActive, tableMounted, fallbackCount } = input;
  // Rows left over from a PREVIOUS search (keyword changed, then Map → Reports before
  // the new fetch settled) must not be shown as this search's count.
  const tmrRowCount = input.tmrRowsKey === input.searchKey ? input.tmrRowCount : 0;
  if (status === 'loading') return '…';
  if (sportKeywordActive && tmrRowCount === 0) {
    // A settled, CONFIRMED-empty keyword search is a real zero (an upstream failure
    // arrives as 'error', never 'ok'). The fallback count belongs to a different
    // market (generate-all buyers / bootstrap rows) and must not stand in.
    if (status === 'ok') return '0';
    // Not started yet AND the table is mounted: it fetches on the next tick. With no
    // table on screen nothing will ever start, so waiting would be forever.
    if (status === 'idle') return tableMounted ? '…' : '—';
    // Failed, could not run, or abandoned mid-flight: unknown.
    return '—';
  }
  return fallbackCount.toLocaleString();
}

export function fpdsEmptyCardMessage(failed: boolean | undefined): string {
  return failed
    ? "Couldn't load this list from USAspending (the request failed)."
    : 'No data for this NAICS + filter.';
}

/**
 * Teaming card empty state. `sectionsIncluded` is false when the report the server
 * returned carries none of the teaming sections (primeContractor / tier2 / tribal):
 * the data was not included, so "build the report" is the wrong instruction.
 */
export function teamingEmptyMessage(sectionsIncluded: boolean): string {
  return sectionsIncluded
    ? 'No teaming data yet. Build the report to populate.'
    : 'Teaming candidates are not included in this report (Pro report section).';
}
