/**
 * The Watchlist badge label. Unknown is never zero, and never an undercount presented as a total.
 *
 * - every search known       → the count ("7", "99+"), nothing when 0
 * - some searches unknown    → "N+" when N new matches are known (a floor, labelled as one), nothing when 0
 * - the call failed          → nothing
 */
export interface BadgeResponse {
  success?: boolean;
  /** Total new matches; null when any search's count is unknown. */
  count?: number | null;
  /** New matches across the searches whose count IS known (a floor when partial). */
  knownCount?: number;
  /** Searches whose count could not be established. */
  unknownSearches?: number;
}

export function watchBadgeLabel(d: BadgeResponse | null | undefined): string | null {
  if (!d || !d.success) return null;
  const cap = (n: number) => (n > 99 ? '99' : String(n));
  if (typeof d.count === 'number') return d.count > 0 ? (d.count > 99 ? '99+' : String(d.count)) : null;
  const known = typeof d.knownCount === 'number' ? d.knownCount : 0;
  return known > 0 ? `${cap(known)}+` : null;
}

/**
 * The SAME rule as plain JS source, for the Map pages' inline scripts (interpolated as `(${WATCH_BADGE_LABEL_JS})(d)`).
 * badge-label.unit.test.ts evaluates this string against watchBadgeLabel so the two can never drift.
 */
export const WATCH_BADGE_LABEL_JS =
  "function(d){if(!d||!d.success)return null;if(typeof d.count==='number')return d.count>0?(d.count>99?'99+':String(d.count)):null;" +
  "var k=typeof d.knownCount==='number'?d.knownCount:0;return k>0?(k>99?'99':String(k))+'+':null;}";
