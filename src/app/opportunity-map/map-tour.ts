/**
 * The live tour on the public Opportunity Map (2026-11-30).
 *
 * The visitor arrives from /live-demo with `?tour=1` plus the Map's EXISTING deep-link params
 * (`q`, `state`, `horizon`). The route injects the shared tour runtime only for that flag, never
 * for `?embed=`. The runtime (src/lib/public-site/live-tour/runtime.ts) is PRESENTATION ONLY on the
 * Map, the same rule as market-feedback.ts: no fetch, no timer, no scroll, no horizon toggle, no
 * map movement. The Map's own deep-link restorer owns the data; the tour only rings #hznBtn and
 * #saveSearchBtn and draws the checklist sidebar. Its Find chapter's Save step points at the real
 * Save search button, whose existing sign-up gate is the account capture.
 */
import { LIVE_TOUR_CLIENT, LIVE_TOUR_JS } from '@/lib/public-site/live-tour/runtime';

export const MAP_TOUR_CLIENT = LIVE_TOUR_CLIENT;
/** Injected before </body> by the Map route when `?tour=1` (never on `?embed=`). */
export const MAP_TOUR_JS = LIVE_TOUR_JS;

/** The route's gate, kept here so the test can hold it to the contract. */
export function mapTourRequested(params: URLSearchParams): boolean {
  return params.get('tour') === '1' && !params.get('embed');
}
