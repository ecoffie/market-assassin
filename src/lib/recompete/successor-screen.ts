/**
 * Two screens a follow-on candidate has to pass before it can be named the successor of a parent contract. ONE definition,
 * used by the finder (`followon-match.ts`, so every follow-on lookup gets it) and by the stored-link checks
 * (`stored-followon-checks.ts`, so a monitor and the re-link report judge a link by the finder's own rule).
 *
 * 1. START. A successor does not begin well before the work it replaces ends. Measured 2026-12-14 on the re-link dry run (#3153):
 *    266 of the 495 links the finder proposed started more than 30 days before the parent's recorded end, and nearly all of them
 *    were another order of the same buyer overlapping a one-year order, not its replacement. The exception is real: on the 109
 *    hand labels, 27 true follow-ons start more than 30 days before the parent's CURRENT end, because a bridge extension moved
 *    that end after the successor was awarded. Every one of the 27 had a parent with a period of performance of at least
 *    1,034 days (about 2.8 years) and started within the last 18.4% of it (at most 319 days before the end). So an early start
 *    is allowed only for a multi-year parent (BRIDGE_MIN_PARENT_DAYS) and only up to BRIDGE_MAX_LEAD_SHARE of its period.
 *    Unknown is never pass: with the parent's start missing, an early start cannot be told from an overlap, so it is screened.
 *
 * 2. WORK CODE. A successor does the same kind of work: the same PSC, or the same NAICS subsector (first three digits). The
 *    recorded codes can differ for real follow-ons (a NAICS reclassification), so either match is enough; 107 of the 109
 *    labelled follow-ons match on one of them. A candidate that matches on neither is a different line of work
 *    (a trailer rental under a medical-services contract, a propeller assembly under an engine-overhaul contract). With no
 *    comparable code on either side there is nothing to screen on.
 */

export const START_TOLERANCE_DAYS = 30;
/** The shortest parent period of performance for which an early-starting successor (a bridge extension) is credible. */
export const BRIDGE_MIN_PARENT_DAYS = 1000;
/** The most a successor may lead the parent's recorded end by, as a share of the parent's period of performance. */
export const BRIDGE_MAX_LEAD_SHARE = 0.2;

const DAY_MS = 86_400_000;

/** Days since the epoch for the calendar date in the first 10 characters; NaN for a missing, malformed or impossible date (2024-02-30). */
export function calendarDay(v: string | null | undefined): number {
  if (!v || !/^\d{4}-\d{2}-\d{2}/.test(v)) return NaN;
  const date = v.slice(0, 10);
  const t = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === date ? t / DAY_MS : NaN;
}
const dayOf = calendarDay;

export type StartVerdict =
  /** Starts no earlier than START_TOLERANCE_DAYS before the parent's end. */
  | 'ok'
  /** Starts earlier, but the parent is a multi-year contract and the lead is within the bridge allowance. */
  | 'bridge'
  /** Starts earlier than a successor of this parent can: an overlapping award. */
  | 'early'
  /** Starts earlier, and the parent's start is unknown, so a bridge cannot be told from an overlap. */
  | 'unknown_parent_start'
  /** A date needed to compare is missing or malformed. */
  | 'unknown';

export interface StartFacts {
  parentStart: string | null | undefined;
  parentEnd: string | null | undefined;
  candidateStart: string | null | undefined;
}

export function successorStart(f: StartFacts): { verdict: StartVerdict; leadDays: number | null } {
  const end = dayOf(f.parentEnd), start = dayOf(f.candidateStart);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return { verdict: 'unknown', leadDays: null };
  const lead = Math.round(end - start);
  if (lead <= START_TOLERANCE_DAYS) return { verdict: 'ok', leadDays: lead };
  const pStart = dayOf(f.parentStart);
  if (!Number.isFinite(pStart) || end <= pStart) return { verdict: 'unknown_parent_start', leadDays: lead };
  const period = end - pStart;
  return { verdict: period >= BRIDGE_MIN_PARENT_DAYS && lead <= BRIDGE_MAX_LEAD_SHARE * period ? 'bridge' : 'early', leadDays: lead };
}

/** True when the candidate may not be treated as a successor on its start date alone. */
export const startScreened = (v: StartVerdict) => v === 'early' || v === 'unknown_parent_start';

export interface WorkCodes { naics_code?: string | null; psc_code?: string | null }

const digits = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');
const psc = (v: string | null | undefined) => (v ?? '').trim().toUpperCase();

/** 'yes' when the PSC or the NAICS subsector agrees; 'no' when codes can be compared and none agree; 'unknown' otherwise. */
export function sameWorkCode(a: WorkCodes, b: WorkCodes): 'yes' | 'no' | 'unknown' {
  const n1 = digits(a.naics_code), n2 = digits(b.naics_code);
  const p1 = psc(a.psc_code), p2 = psc(b.psc_code);
  const naicsComparable = n1.length >= 3 && n2.length >= 3;
  const pscComparable = !!p1 && !!p2;
  if (!naicsComparable && !pscComparable) return 'unknown';
  if (naicsComparable && n1.slice(0, 3) === n2.slice(0, 3)) return 'yes';
  if (pscComparable && p1 === p2) return 'yes';
  return 'no';
}
