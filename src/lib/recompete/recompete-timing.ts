/**
 * When a recompete's follow-on is likely to start, from the end date on record and today's date.
 *
 * EVIDENCE (docs/benchmarks/GOVCON-BENCH-LEDGER.md, "T6 proper, all 82 (2026-12-07), from BigQuery awards"):
 * 82 hand-confirmed recompetes (FY2015+ awards, not a random sample). For each, the end date on record a set time
 * before the follow-on started was compared with when the follow-on actually started:
 *
 *   lead time   median slip   within 90 days   starts >90 days later
 *   90 days        +1 day          83%                 10%
 *   180 days      +32 days         66%                 29%
 *   365 days     +154 days         35%                 63%   (mostly extensions to contracts the incumbent kept)
 *
 * So: inside 90 days the end date on record is a good timer and is shown as the time. Further out a single date
 * claims more than the record supports, so a WINDOW is shown, with an extension note worded from the row above
 * that matches the distance. Bands are cut between the measured lead times (90 / 180 / 365): 91–270 days reads the
 * 180-day row, more than 270 days reads the 365-day row. The measured lead time is days before the follow-on
 * STARTED; days to the end date on record is the observable stand-in for it (they are equal when the date holds).
 *
 * Display logic only: it reads the end date and today, never a stored follow-on link (the follow-on finder is
 * being fixed separately), so it needs no fetch. An unknown or unparseable end date returns null, never a guess.
 * A passed end date returns band 'ended' with no window: the record says nothing about a follow-on then.
 *
 * ONE implementation, two runtimes: RECOMPETE_TIMING_PURE_JS runs in the Maps page (injected as
 * window.__recompeteTiming) and, through new Function, on the server for the MCP get_expiring_contracts tool —
 * the same pattern as src/lib/players/copy.ts. Keep it ES5 and self-contained (no outer references).
 */

export const RECOMPETE_TIMING_PURE_JS = String.raw`
  function recompeteTiming(endDate, nowMs){
    var DAY = 86400000;
    var s = String(endDate == null ? '' : endDate).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    var end = Date.parse(s + 'T00:00:00Z');
    if (!isFinite(end)) return null;
    var now = (nowMs == null) ? Date.now() : Number(nowMs);
    if (!isFinite(now)) return null;
    var today = Math.floor(now / DAY) * DAY;
    var days = Math.round((end - today) / DAY);
    var MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    function iso(ms){ return new Date(ms).toISOString().slice(0, 10); }
    function my(ms){ var d = new Date(ms); return MON[d.getUTCMonth()] + ' ' + d.getUTCFullYear(); }
    var BASIS = 'From 82 hand-confirmed recompetes (FY2015+ awards), not a random sample.';
    if (days < 0) {
      return { band: 'ended', days_to_end: days, window_start: null, window_end: null,
        short: null, likely_extended: false, note: null, basis: null };
    }
    if (days <= 90) {
      return { band: 'near', days_to_end: days, window_start: s, window_end: s,
        short: 'Around ' + my(end), likely_extended: false,
        note: 'With 90 days or less to go, the end date on record is a good timer: 83% of follow-ons we checked started within 90 days of it.',
        basis: BASIS };
    }
    var start = end - 90 * DAY;
    if (days <= 270) {
      var stop = end + 90 * DAY;
      return { band: 'window', days_to_end: days, window_start: iso(start), window_end: iso(stop),
        short: my(start) + ' \u2013 ' + my(stop), likely_extended: false,
        note: 'May be extended: about 6 months out, the end date on record often slips: 29% of follow-ons we checked started more than 90 days after it (median 32 days later), usually because the contract was extended.',
        basis: BASIS };
    }
    return { band: 'likely_extended', days_to_end: days, window_start: iso(start), window_end: null,
      short: my(start) + ' or later', likely_extended: true,
      note: 'Likely to be extended: about a year out, 63% of follow-ons we checked started more than 90 days after the end date then on record (median 154 days later), mostly extensions to contracts the incumbent kept.',
      basis: BASIS };
  }
`;

export type RecompeteTimingBand = 'ended' | 'near' | 'window' | 'likely_extended';

export type RecompeteTiming = {
  band: RecompeteTimingBand;
  /** Whole UTC days from today to the end date on record (negative once it has passed). */
  days_to_end: number;
  /** ISO date; null when ended. Near: the end date itself. */
  window_start: string | null;
  /** ISO date; null when ended or open-ended (likely_extended). */
  window_end: string | null;
  /** A short value for a fact row (fits the drawer's two-column grid at phone width); null when ended. */
  short: string | null;
  likely_extended: boolean;
  /** The measured reason for the window, worded from the evidence; null when ended. */
  note: string | null;
  /** The sample, stated once wherever the note is shown; null when ended. */
  basis: string | null;
};

export const recompeteTiming = new Function(`${RECOMPETE_TIMING_PURE_JS}; return recompeteTiming;`)() as
  (endDate: string | null | undefined, nowMs?: number) => RecompeteTiming | null;

export const RECOMPETE_TIMING_JS = '<script>(function(){' + RECOMPETE_TIMING_PURE_JS
  + 'window.__recompeteTiming=recompeteTiming;})();</script>';

/** Host rule for any MCP tool that returns follow_on_timing next to a recompete's end date. */
export const FOLLOW_ON_TIMING_RULE =
  'FOLLOW-ON TIMING: when a row has follow_on_timing, show its "short" line next to the end date and, once per answer, its note and basis. '
  + 'band "near" (90 days or less) times on the end date; "window" and "likely_extended" are a window, never a single date. '
  + 'Never present it as the solicitation or re-bid date, never state a narrower window or a higher percentage than the note, and say nothing about follow-on timing when follow_on_timing is null or its short is null (band "ended": the end date has passed, and the record shows no follow-on yet).';

/** The per-row shape for list surfaces (find_opportunities Coming back): the band and window, no repeated copy. */
export type CompactRecompeteTiming = Pick<RecompeteTiming, 'band' | 'window_start' | 'window_end' | 'short' | 'likely_extended'>;

export function compactRecompeteTiming(t: RecompeteTiming | null): CompactRecompeteTiming | null {
  if (!t) return null;
  return { band: t.band, window_start: t.window_start, window_end: t.window_end, short: t.short, likely_extended: t.likely_extended };
}

// The band notes, read from the one implementation at fixed sample distances (10 / 180 / 400 days), so a list
// surface can state them once instead of on every row.
const SAMPLE_NOW = Date.parse('2000-01-01T00:00:00Z');
const sampleAt = (days: number) => recompeteTiming(new Date(SAMPLE_NOW + days * 86400000).toISOString().slice(0, 10), SAMPLE_NOW)!;

export const FOLLOW_ON_TIMING_NOTES = {
  near: sampleAt(10).note as string,
  window: sampleAt(180).note as string,
  likely_extended: sampleAt(400).note as string,
  basis: sampleAt(10).basis as string,
} as const;

/** Host rule for find_opportunities: rows carry the compact shape; the notes are stated here once. */
export const FOLLOW_ON_TIMING_FIND_RULE =
  'FOLLOW-ON TIMING: a Coming back item may carry follow_on_timing {band, window_start, window_end, short, likely_extended}, from its end date and today. '
  + 'Show "Follow-on likely: <short>" next to the end date. band "near" (90 days or less) times on the end date; "window" and "likely_extended" are a window, never a single date. '
  + `Once per answer, give the note for the band(s) shown. near: "${FOLLOW_ON_TIMING_NOTES.near}" window: "${FOLLOW_ON_TIMING_NOTES.window}" likely_extended: "${FOLLOW_ON_TIMING_NOTES.likely_extended}" Then: "${FOLLOW_ON_TIMING_NOTES.basis}" `
  + 'Never present it as the solicitation or re-bid date, never state a narrower window or a higher percentage than the note, and say nothing about follow-on timing when follow_on_timing is null or its short is null (band "ended": the end date has passed, and the record shows no follow-on yet).';
