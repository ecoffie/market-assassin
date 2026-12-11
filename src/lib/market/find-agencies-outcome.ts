/**
 * Is an empty find-agencies result a CONFIRMED empty market, or an upstream outage?
 *
 * find-agencies stops paging on a USAspending failure and still answers
 * `success: true, agencies: []`. Target-market-research used to turn that into
 * "No matching agencies found for this NAICS", which the Market Research panel
 * treats as a settled zero, so an outage showed "Agencies to review: 0".
 * find-agencies now reports `upstream_failed`; this decides what TMR answers.
 */
export interface FindAgenciesEmptinessInput {
  success: boolean;
  agencies?: unknown[];
  upstream_failed?: boolean;
}

// Worded so it cannot read as an empty market (no "no matching agencies").
export const UNCONFIRMED_EMPTY_MESSAGE =
  "USAspending didn't answer every request for this market, so Mindy couldn't finish the agency breakdown. Try again in a moment.";

/**
 * True only when find-agencies succeeded, returned an empty agencies array, AND
 * explicitly reported that every USAspending request answered (`upstream_failed === false`).
 * A missing flag or missing/non-array `agencies` is not confirmation.
 */
export function isConfirmedEmpty(findData: FindAgenciesEmptinessInput): boolean {
  const empty = Array.isArray(findData.agencies) && findData.agencies.length === 0;
  return findData.success === true && empty && findData.upstream_failed === false;
}

/**
 * True when a raw USAspending spending_by_category row is usable: a plain object
 * with a non-empty string buyer name and a finite numeric amount.
 */
export function isUsableCategoryRow(row: unknown): row is { name: string; amount: number } {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  const rec = row as { name?: unknown; amount?: unknown };
  return typeof rec.name === 'string'
    && rec.name.trim().length > 0
    && typeof rec.amount === 'number'
    && Number.isFinite(rec.amount);
}

/**
 * True when a raw USAspending spending_by_award row can be safely parsed and used
 * by find-agencies (plain object, non-empty string Award ID, usable agency label,
 * and parseable Award Amount when present). Any unusable row must mark the sample
 * as `upstream_failed` rather than being silently dropped toward confirmed empty.
 */
export function isUsableAwardRow(row: unknown): row is Record<string, unknown> {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  const rec = row as Record<string, unknown>;
  const awardId = rec['Award ID'];
  if (typeof awardId !== 'string' || awardId.trim().length === 0) return false;

  const agencyFields = [rec['Awarding Agency'], rec['Awarding Sub Agency'], rec['Awarding Office']];
  let hasAgencyName = false;
  for (const field of agencyFields) {
    if (field === null || field === undefined) continue;
    if (typeof field !== 'string') return false;
    if (field.trim().length > 0) hasAgencyName = true;
  }
  if (!hasAgencyName) return false;

  const rawAmount = rec['Award Amount'];
  if (rawAmount !== null && rawAmount !== undefined) {
    if (typeof rawAmount === 'number') {
      if (!Number.isFinite(rawAmount)) return false;
    } else if (typeof rawAmount === 'string') {
      const cleaned = rawAmount.replace(/[$,\s]/g, '');
      if (cleaned.length === 0 || !Number.isFinite(Number(cleaned))) return false;
    } else {
      return false;
    }
  }
  return true;
}

/**
 * The authoritative sub-agency roster (spending_by_category) TMR anchors rows to.
 * 'not_fetched' = no usable category scope, so it is not part of the evidence.
 */
export type RosterOutcome = 'not_fetched' | 'failed' | { count: number };

export interface EmptyMarketEvidence {
  /** find-agencies WITH the set-aside restriction. */
  primary: FindAgenciesEmptinessInput;
  /** find-agencies WITHOUT it (the whole market). */
  unrestricted: FindAgenciesEmptinessInput;
  roster: RosterOutcome;
  /** The department-level aggregate (awarding_agency); spend there = not empty. */
  department: RosterOutcome;
}

/**
 * A market is confirmed EMPTY only when every source agrees and answered: the
 * set-aside sample, the unrestricted sample and (when fetched) the sub-agency
 * roster and the department aggregate.
 * An empty set-aside sample alone is NOT an empty market — a keyword search can
 * have no set-aside awards while the unrestricted search finds buyers.
 */
export function isMarketConfirmedEmpty(e: EmptyMarketEvidence): boolean {
  const answeredEmpty = (o: RosterOutcome) => o === 'not_fetched' || (typeof o === 'object' && o.count === 0);
  return isConfirmedEmpty(e.primary) && isConfirmedEmpty(e.unrestricted)
    && answeredEmpty(e.roster) && answeredEmpty(e.department);
}

/**
 * Count raw spending_by_category rows that are NOT provably $0 usable rows.
 *
 * Confirmed-empty must inspect raw category results rather than display-filtered
 * rows (which drop unnamed rows and non-positive amounts):
 *  - unusable / unparsed rows (non-objects, missing/blank/non-string name, or
 *    missing/non-numeric/non-finite amount) are unknown, NEVER $0;
 *  - negative net obligations (deobligations) represent contract activity;
 *  - positive spend represents market activity.
 *
 * Only usable rows that explicitly report finite `amount === 0` do not count as
 * evidence of market activity.
 */
export function countCategoryActivityRows(
  rows: ReadonlyArray<{ name?: unknown; amount?: unknown } | null | undefined>,
): number {
  let count = 0;
  for (const r of rows) {
    if (!isUsableCategoryRow(r) || r.amount !== 0) {
      count += 1;
    }
  }
  return count;
}

/** What TMR answers when it produced no agency rows. */
export function emptyMarketResponse(e: EmptyMarketEvidence) {
  if (isMarketConfirmedEmpty(e)) {
    return {
      success: false as const,
      error: 'No matching agencies found for this NAICS.',
      empty_confirmed: true,
      agencies: [] as never[],
      total_count: 0,
    };
  }
  return {
    success: false as const,
    error: 'upstream_error',
    message: UNCONFIRMED_EMPTY_MESSAGE,
    empty_confirmed: false,
    agencies: [] as never[],
    total_count: null,
  };
}
