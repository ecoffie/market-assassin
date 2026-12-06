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
 * True only when find-agencies succeeded, returned no agencies, AND explicitly
 * reported that every USAspending request answered (`upstream_failed === false`).
 * A missing flag is not confirmation.
 */
export function isConfirmedEmpty(findData: FindAgenciesEmptinessInput): boolean {
  const empty = !findData.agencies || findData.agencies.length === 0;
  return findData.success === true && empty && findData.upstream_failed === false;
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
 * Count raw spending_by_category rows that are NOT provably $0.
 *
 * Confirmed-empty must inspect raw category results rather than display-filtered
 * rows (which drop unnamed rows and non-positive amounts):
 *  - unnamed rows with non-zero spend still represent market activity;
 *  - negative net obligations (deobligations) represent contract activity;
 *  - missing / non-numeric / non-finite amounts are unknown, never $0.
 *
 * Only rows that explicitly report finite `amount === 0` do not count as evidence
 * of market activity.
 */
export function countCategoryActivityRows(
  rows: ReadonlyArray<{ amount?: unknown } | null | undefined>,
): number {
  let count = 0;
  for (const r of rows) {
    const amount = r && typeof r === 'object' ? r.amount : undefined;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount !== 0) {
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
