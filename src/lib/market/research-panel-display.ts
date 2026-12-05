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

export type AgencyFetchStatus = 'idle' | 'loading' | 'ok' | 'error' | 'skipped';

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
  /** The existing fallback chain (rolled-up chart buyers || report buyers). */
  fallbackCount: number;
}

/** '…' while the authoritative rows are genuinely still coming, '—' when they never will. */
export function agenciesToReviewDisplay(input: AgenciesToReviewInput): string {
  const { status, sportKeywordActive, tmrRowCount, fallbackCount } = input;
  if (status === 'loading') return '…';
  if (sportKeywordActive && tmrRowCount === 0) {
    // Not started yet: the table mounts and fetches on the next tick.
    if (status === 'idle') return '…';
    // Failed, or could not run at all: unknown.
    if (status === 'error' || status === 'skipped') return '—';
  }
  return fallbackCount.toLocaleString();
}

export function fpdsEmptyCardMessage(failed: boolean | undefined): string {
  return failed
    ? "Couldn't load this list from USAspending (the request failed). Try Refresh."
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
