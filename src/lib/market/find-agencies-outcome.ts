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

/** The failure body TMR returns for an unconfirmed empty, or null when the result is not one. */
export function unconfirmedEmptyResponse(findData: FindAgenciesEmptinessInput) {
  const empty = !findData.agencies || findData.agencies.length === 0;
  if (!findData.success || !empty || !findData.upstream_failed) return null;
  return {
    success: false as const,
    error: 'upstream_error',
    message: UNCONFIRMED_EMPTY_MESSAGE,
    agencies: [] as never[],
    total_count: null,
  };
}
