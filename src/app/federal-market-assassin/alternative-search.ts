import type { AlternativeSearchOption, CoreInputs } from '@/types/federal-market-assassin';

/**
 * Apply an alternative search option's filter overrides to the user's current CoreInputs.
 *
 * Semantics of `alternative.filters`:
 * - explicit `null`  → remove/clear that filter (`''` for `naicsCode`; omitted for optional fields)
 * - `undefined`      → keep the original value from `coreInputs`
 * - string value     → replace with the alternative's value
 *
 * All other CoreInputs fields (`pscCode`, `goodsOrServices`, `excludeDOD`, etc.) are preserved.
 */
export function applyAlternativeSearchFilters(
  coreInputs: CoreInputs,
  alternative: AlternativeSearchOption,
): CoreInputs {
  const filters = alternative.filters ?? {};
  const next: CoreInputs = {
    ...coreInputs,
    naicsCode: filters.naicsCode === null
      ? ''
      : filters.naicsCode !== undefined
        ? filters.naicsCode
        : coreInputs.naicsCode,
  };

  // When an alternative explicitly clears NAICS ("Keep Business Type Only" or "Remove All Filters"),
  // also clear pscCode so a previously secondary PSC filter does not suddenly restrict the search.
  if (filters.naicsCode === null) {
    delete next.pscCode;
  }

  if (filters.zipCode === null) {
    delete next.zipCode;
  } else if (filters.zipCode !== undefined) {
    next.zipCode = filters.zipCode;
  }

  if (filters.businessType === null) {
    delete next.businessType;
  } else if (filters.businessType !== undefined) {
    next.businessType = filters.businessType as CoreInputs['businessType'];
  }

  if (filters.veteranStatus === null) {
    delete next.veteranStatus;
  } else if (filters.veteranStatus !== undefined) {
    next.veteranStatus = filters.veteranStatus as CoreInputs['veteranStatus'];
  }

  return next;
}
