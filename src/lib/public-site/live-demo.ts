/**
 * /live-demo → the public Opportunity Map with a guided tour (2026-11-30).
 *
 * The link uses ONLY the Map's existing deep-link vocabulary (see query-in-url.unit.test.ts and the
 * scope-link restorer in opportunity-map/route.ts): `q`, `state`, and `horizon` with all three
 * horizons on, plus `tour=1`, which the Map route reads to add the presentation-only tour.
 */
import { normalizeStateCode } from '@/lib/utils/us-states';

export const LIVE_DEMO_EXAMPLES = [
  { label: 'Janitorial in Florida', q: 'janitorial', state: 'FL' },
  { label: 'IT services in Virginia', q: 'IT services', state: 'VA' },
  { label: 'Construction in Texas', q: 'construction', state: 'TX' },
  { label: 'Security guards in California', q: 'security guard', state: 'CA' },
] as const;

export const ALL_HORIZONS = 'open,recompete,forecast';

/** The Map link for a search, or null when there is nothing to search for. */
export function liveDemoMapUrl(q: string, state?: string | null): string | null {
  const query = (q || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!query) return null;
  const st = state ? normalizeStateCode(state) : null;
  const p = new URLSearchParams();
  p.set('q', query);
  if (st) p.set('state', st);
  p.set('horizon', ALL_HORIZONS);
  p.set('tour', '1');
  // URLSearchParams writes spaces as '+' and commas as %2C; the Map reads both, but keep the
  // horizon list literal so the link matches what the Map itself writes.
  return `/opportunity-map?${p.toString().replace(/%2C/g, ',')}`;
}
