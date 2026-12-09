/**
 * Market Research "we widened your search" note.
 *
 * /api/usaspending/find-agencies starts a ZIP-only search in the ZIP's state and,
 * when it finds fewer than 20 agencies, widens it step by step (see getStatesByTier
 * in src/lib/utils/usaspending-helpers.ts). It reports how far it went as
 * `locationTier`: 1 = the state only, 2 = state + bordering states, 3 = + the
 * states bordering those, 4 = nationwide. An explicit States filter is never widened.
 *
 * Without this note a user who typed one ZIP saw agencies from across the country
 * and thought the search was broken. The note only restates the tier the server
 * reported; an unknown tier shows nothing (never assumed to be 1 or 4).
 */

export interface LocationWidening {
  location_tier: number | null;
  searched_state: string | null;
}

interface FindAgenciesLocation {
  locationTier?: unknown;
  searchedState?: unknown;
}

/** Widest tier either find-agencies pass (with / without set-aside) actually searched. */
export function pickLocationWidening(...passes: FindAgenciesLocation[]): LocationWidening {
  let tier: number | null = null;
  let state: string | null = null;
  for (const p of passes) {
    if (typeof p?.locationTier === 'number' && Number.isFinite(p.locationTier)) {
      if (tier === null || p.locationTier > tier) tier = p.locationTier;
    }
    if (!state && typeof p?.searchedState === 'string' && p.searchedState.trim()) {
      state = p.searchedState.trim();
    }
  }
  return { location_tier: tier, searched_state: state };
}

/** Plain-English note for a widened search, or null when it was not widened / unknown. */
export function locationWideningNote(w: Partial<LocationWidening> | null | undefined): string | null {
  const tier = w?.location_tier;
  const state = w?.searched_state;
  if (typeof tier !== 'number' || !state) return null;
  if (tier === 2) return `Few results in ${state}, so we widened the search to ${state} and its bordering states.`;
  if (tier === 3) return `Few results in ${state}, so we widened the search to ${state}, its bordering states, and the states next to those.`;
  if (tier === 4) return `Few results in ${state}, so we widened the search nationwide.`;
  return null;
}
