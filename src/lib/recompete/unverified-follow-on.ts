/**
 * The ONE guard for stored follow-on links on `recompete_opportunities` (#3153).
 *
 * A "stored follow-on link" is a row that carries `predecessor_piid` (and `followon_captured_at`): the
 * USASpending finder decided that row was the successor of an expiring predecessor. Measured 2026-12-07
 * (AG-2 ground truth on #3147, #3148): ~84% of the 1,650 stored links are wrong. They pair overlapping awards
 * or IDV task orders, not replacements (447 of 466 sampled follow-ons start before the predecessor's end).
 * The two cohorts are `data_source = 'usaspending_followon'` (the original capture) and `'usaspending-sync'`
 * (the general sync, which re-claims the row but leaves the link in place).
 *
 * Until a link is verified, a customer surface must not present it as a follow-on, a winner or an incumbent
 * change. This guard does not delete or rewrite stored data (read-time only). The predecessor's own record
 * (end date, value, incumbent) is untouched: the guard only strips the link fields off the row a customer sees,
 * and keeps the captured-follow-on pin from being force-merged onto the map.
 *
 * Unknown is never zero: a withheld link is silence, never "no follow-on". Do not read its absence as a claim.
 *
 * Also here: the `naics_code` repair-on-read for the literal "[object Object]" those rows carry (#3154).
 */

/** The two cohorts whose stored links are unverified. A source is verified only by being added to
 *  VERIFIED_FOLLOW_ON_SOURCES after a ground-truth check, never by omission from this list. */
export const UNVERIFIED_FOLLOW_ON_SOURCES = ['usaspending_followon', 'usaspending-sync', 'usaspending_followon_v2'] as const;

/** No stored follow-on link has passed verification. Code default, not a flag. */
export const VERIFIED_FOLLOW_ON_SOURCES: readonly string[] = [];

/** The data_source of rows the LEGACY follow-on finder captured (the ~84%-wrong cohort): a row that exists only as a link target. */
export const CAPTURED_FOLLOW_ON_SOURCE = 'usaspending_followon';

/**
 * The data_source the fixed any-winner finder (find-followon-any.ts, #3164 / #3216) stamps on its links, so they can be
 * measured and, after Eric's approval (step 3), verified apart from the legacy cohort. Unverified until then.
 */
export const CAPTURED_FOLLOW_ON_SOURCE_V2 = 'usaspending_followon_v2';

/** Every source whose rows exist only as captured follow-on link targets. */
export const CAPTURED_FOLLOW_ON_SOURCES: readonly string[] = [CAPTURED_FOLLOW_ON_SOURCE, CAPTURED_FOLLOW_ON_SOURCE_V2];
const isCapturedSource = (v: unknown): boolean => typeof v === 'string' && CAPTURED_FOLLOW_ON_SOURCES.includes(v);

/** Columns that carry a stored link. Removed from any customer-facing row. */
export const FOLLOW_ON_LINK_FIELDS = ['predecessor_piid', 'followon_captured_at'] as const;

type Loose = Record<string, unknown>;

const blank = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/** True when the row carries a stored follow-on link (or is a captured follow-on row, which implies one). */
export function hasStoredFollowOnLink(row: object | null | undefined): boolean {
  if (!row) return false;
  const r = row as Loose;
  return !blank(r.predecessor_piid) || !blank(r.followon_captured_at) || isCapturedSource(r.data_source);
}

/** True when a stored link exists and its source has not been verified. A missing link is not "unverified". */
export function isUnverifiedFollowOnLink(row: object | null | undefined): boolean {
  if (!hasStoredFollowOnLink(row)) return false;
  const source = (row as Loose).data_source;
  return !(typeof source === 'string' && VERIFIED_FOLLOW_ON_SOURCES.includes(source));
}

/**
 * Captured follow-on rows allowed to be force-pinned on the recompete map. They used to be merged in even when
 * the page cap would have dropped them (Eric 2026-07-28), which presented the stored link as the freshest
 * intelligence. Rows read by the map's follow-on fetch are captured-follow-on rows by construction, so they
 * qualify only if that source has been verified. None has, so the result is empty.
 */
export function verifiedFollowOnPins<T extends object>(rows: readonly T[]): T[] {
  // Per row: a row without its source column came from the map's follow-on fetch, which reads the legacy source.
  return rows.filter((row) => {
    const src = (row as Loose).data_source;
    return VERIFIED_FOLLOW_ON_SOURCES.includes(typeof src === 'string' && src ? src : CAPTURED_FOLLOW_ON_SOURCE);
  });
}

/** The follow-on finder once stored String(object) as the NAICS: the literal "[object Object]" (#3154). */
export function isCorruptNaics(v: unknown): boolean {
  return typeof v === 'string' && /^\s*\[object\b/i.test(v);
}

/** The NAICS as a customer may see it: unchanged, except corrupt text is unknown (null), never shown. */
export function cleanNaicsCode<T>(v: T): T | null {
  return isCorruptNaics(v) ? null : v;
}

/**
 * The row a customer may see: link fields removed, the captured-follow-on provenance label withheld, and a
 * corrupt NAICS read as unknown. A row with no stored link and a sound NAICS is returned as the same object.
 * Never mutates its input.
 */
export function withholdUnverifiedFollowOn<T extends object>(row: T): T {
  const r = row as Loose;
  const naicsBad = isCorruptNaics(r.naics_code);
  const linked = FOLLOW_ON_LINK_FIELDS.some((f) => !blank(r[f])) || isCapturedSource(r.data_source);
  if (!naicsBad && !linked) return row;
  const out: Loose = { ...r };
  if (linked) {
    for (const f of FOLLOW_ON_LINK_FIELDS) delete out[f];
    if (isCapturedSource(out.data_source)) out.data_source = null;
  }
  if (naicsBad) out.naics_code = null;
  return out as T;
}
