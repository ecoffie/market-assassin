/**
 * Follow-on matching with ANY winner (T4 finding, 2026-12-06).
 *
 * `find-followon.ts` anchors on the incumbent's UEI, so it can only ever report a keep. Scored against 109
 * hand-labelled contracts (scripts/incumbent-eval/labels.json) it:
 *   - could not see any of the 37 losses (by design), and called 18 of them "kept", because any later award to the
 *     same company in the same NAICS counts, from any office, and it takes the NEWEST one (a Job Corps operator that
 *     lost Penobscot "kept" it because it won another center in 2026);
 *   - missed 15 of 72 keeps that went to a parent company, affiliate or JV member, or changed NAICS;
 *   - named the wrong award on 34 of the keeps it did match.
 *
 * This module finds the award that continued THE SAME WORK, whoever won it:
 *   1. candidates = new awards from the parent's own buying sub-agency, in its NAICS or its PSC, starting from 9 months
 *      before the parent's end to 18 months after (plus the incumbent family's own awards in that window).
 *      A successor may start before the predecessor's CURRENT end only for a multi-year parent, because a bridge extension
 *      moves that end after the successor is awarded (measured on the hand labels; `successor-screen.ts`). Any other award
 *      that starts more than 30 days before the end overlaps the parent and is not a candidate;
 *   2. each candidate is scored on how much of the parent's DISTINCTIVE description it repeats, with words weighted by
 *      rarity in the candidate pool (every Job Corps award says "JOB CORPS CENTER"; only one says "PENOBSCOT"), plus
 *      place-of-performance state, same office and start-date closeness;
 *   3. the best candidate must clear a similarity floor, or the answer is UNKNOWN (never "lost", never "not recompeted").
 *      Two things stand in for the floor: a hand-off (the incumbent's own UEI or parent UEI starts the same PSC or NAICS
 *      work within 90 days either side of the predecessor's end, in the same state and sub-agency, not a bridge: renamed or boilerplate
 *      descriptions share nothing, the timing and vendor do) and, in the other direction, a short award in another
 *      state never counts as the follow-on;
 *   4. kept vs lost is decided on corporate family: same UEI, same parent UEI, or a winner name that shares a
 *      distinctive word with the incumbent's (JV / affiliate naming), else lost.
 *
 * Three screens added after the 2026-12-08 holdout (issue #3171) keep the name rule from linking the wrong award:
 *   - no place-of-performance state: a name-family link needs the country or mission in both descriptions to match
 *     (`place-terms.ts`), and a candidate naming a different one is not a candidate;
 *   - size: an award obligating under MIN_YEARLY_SHARE of the parent's yearly value is not a follow-on candidate;
 *   - same-month round: when the best candidate is one of several similar awards starting the same month from the same
 *     buyer, the incumbent family holding another of them counts as keeping the work.
 *
 * Two more screens (re-link dry run, 2026-12-14, #3153; `successor-screen.ts`): an award that starts more than 30 days before the
 * parent's recorded end is an overlapping award, not its successor, unless the parent is a multi-year contract and the lead is
 * within the bridge allowance measured on the labels; and an award that shares neither the parent's PSC nor its NAICS subsector
 * is a different line of work.
 *
 * Pure: no IO. The USAspending calls live in `find-followon-any.ts`.
 */
import { placeEvidence, placeTerms } from './place-terms';
import { sameWorkCode, startScreened, successorStart, START_TOLERANCE_DAYS } from './successor-screen';

export interface FollowOnParentRecord {
  piid: string;
  incumbent_name: string | null;
  incumbent_uei: string | null;
  incumbent_parent_uei?: string | null;
  naics_code: string | null;
  psc_code: string | null;
  awarding_sub_agency: string | null;
  awarding_office: string | null;
  description: string | null;
  place_of_performance_state: string | null;
  period_of_performance_current_end: string | null;
  /**
   * For the size check: any of the three missing means that check does not run (unknown is never zero). The start screen
   * (`successor-screen.ts`) also reads it and fails CLOSED the other way: with this missing, a candidate that starts more
   * than 30 days before the parent's end cannot be told from an overlapping order and is screened out.
   */
  period_of_performance_start?: string | null;
  total_obligation?: number | null;
  potential_total_value?: number | null;
}

export interface FollowOnCandidate {
  piid: string;
  recipient_name: string | null;
  recipient_uei: string | null;
  recipient_parent_uei?: string | null;
  start: string | null;
  end: string | null;
  amount: number | null;
  description: string | null;
  awarding_office: string | null;
  awarding_sub_agency?: string | null;
  place_state: string | null;
  naics_code: string | null;
  psc_code: string | null;
  source_url?: string | null;
}

export type FollowOnOutcome = 'kept' | 'lost' | 'unknown';

export interface FollowOnMatch {
  outcome: FollowOnOutcome;
  award: FollowOnCandidate | null;
  similarity: number | null; // share of the parent's distinctive description weight the award repeats (0..1)
  family: 'same_uei' | 'same_parent_uei' | 'name' | null;
  reasons: string[];
  runner_up: { piid: string; score: number } | null;
}

/** Words that say nothing about WHICH work this is. */
const GENERIC = new Set(
  ('THE OF AND FOR TO AT IN ON A AN BY WITH WITHOUT FROM AS OR IS ARE BE THIS THAT ITS ALL ANY ' +
    'SERVICE SERVICES SUPPORT CONTRACT CONTRACTS AWARD NEW BASE YEAR YEARS OPTION OPTIONS PERIOD PERFORMANCE ' +
    'PROVIDE PROVIDES PROVIDING REQUIREMENT REQUIREMENTS IGF OT CT CL FIRM FIXED PRICE FFP TASK ORDER DELIVERY ' +
    'IDIQ BPA CALL PURCHASE ACQUISITION PROCUREMENT GOVERNMENT FEDERAL AGENCY DEPARTMENT OFFICE PROGRAM PROJECT ' +
    'EFFORT VARIOUS GENERAL OTHER RELATED INCLUDING INCLUDE NON PERSONAL WITHIN CONTRACTOR UNITED STATE STATES ' +
    'NATIONAL SYSTEM SYSTEMS CENTER INSTITUTE MANAGEMENT TECHNICAL OPERATION MAINTENANCE').split(' '),
);

export function descriptionTokens(s: string | null | undefined): string[] {
  const clean = (s ?? '')
    .toUpperCase()
    .replace(/IGF::[A-Z]+::IGF/g, ' ')
    .replace(/[^A-Z0-9 ]+/g, ' ');
  const out = new Set<string>();
  for (const raw of clean.split(/\s+/)) {
    const w = raw.length > 4 && raw.endsWith('S') && !raw.endsWith('SS') ? raw.slice(0, -1) : raw; // OPERATIONS = OPERATION
    if (w.length > 1 && !GENERIC.has(w) && !/^\d+$/.test(w)) out.add(w);
  }
  return [...out];
}

const LEGAL = new Set('LLC INC INCORPORATED CORP CORPORATION CO COMPANY LTD LIMITED LP LLP PLLC PC THE OF AND JV JOINT VENTURE GROUP SERVICES SOLUTIONS FEDERAL GOVERNMENT TECHNOLOGIES TECHNOLOGY INTERNATIONAL GLOBAL MANAGEMENT ASSOCIATES SYSTEMS'.split(' '));
const nameTokens = (s: string | null) =>
  new Set((s ?? '').toUpperCase().replace(/\./g, '').replace(/&/g, ' ').replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !LEGAL.has(w)));

/** The winner is in the incumbent's corporate family. Name evidence = a shared distinctive word (JV/affiliate naming). */
export function familyMatch(p: FollowOnParentRecord, c: FollowOnCandidate, sharesSiteName = false): FollowOnMatch['family'] {
  const u = (x: string | null | undefined) => (x ?? '').trim().toUpperCase();
  if (u(p.incumbent_uei) && u(p.incumbent_uei) === u(c.recipient_uei)) return 'same_uei';
  const pp = u(p.incumbent_parent_uei), cp = u(c.recipient_parent_uei);
  if (pp && (pp === cp || pp === u(c.recipient_uei))) return 'same_parent_uei';
  if (cp && cp === u(p.incumbent_uei)) return 'same_parent_uei';
  const a = nameTokens(p.incumbent_name), b = nameTokens(c.recipient_name);
  for (const w of a) {
    if (!b.has(w)) continue;
    // A shared company word (G4S) is also true of the same company's other countries. With no state to compare, the
    // country or mission in the descriptions has to agree too. Where they name none, a word only the parent and this
    // award use (THE HAGUE) is the site.
    if (!norm(p.place_of_performance_state)) {
      const place = placeEvidence(p.description, c.description);
      if (place !== 'match' && !(place === 'unknown' && sharesSiteName)) return null;
    }
    return 'name';
  }
  return null;
}

/** A successor starting this close to the recorded end, from the same vendor, is a hand-off. */
export const HANDOFF_WINDOW_DAYS = 90;
const DAY_MS = 86_400_000;

function awardDay(value: string | null): number {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
    ? timestamp / DAY_MS
    : NaN;
}

const monthsBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / (30.44 * 86400e3);

export const MATCH_FLOOR = 0.34;
/** With a name only the parent and the candidate share, a lower overlap is enough. */
export const UNIQUE_FLOOR = 0.08;
/** Same state and same office, and clearly ahead of the next candidate: a moderate overlap is enough. */
export const LOCAL_FLOOR = 0.2;
export const LOCAL_MARGIN = 0.15;

const norm = (v: string | null | undefined) => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase();

/**
 * The incumbent's own company (same UEI or parent UEI) starting work under the predecessor's PSC or NAICS, in the same
 * state and the same buying sub-agency, within HANDOFF_WINDOW_DAYS either side of the predecessor's recorded end. It
 * fails closed: a missing or different state or sub-agency, a missing or malformed date on either side, a
 * bridge-length award, or a name-only family never qualify. Another company's award always needs description
 * evidence: a replacement vendor has no timing signature of its own.
 */
function isHandoff(p: FollowOnParentRecord, c: FollowOnCandidate, short: boolean): boolean {
  if (short) return false;
  if (!norm(p.place_of_performance_state) || norm(p.place_of_performance_state) !== norm(c.place_state)) return false;
  if (!norm(p.awarding_sub_agency) || norm(p.awarding_sub_agency) !== norm(c.awarding_sub_agency)) return false;
  if (!Number.isFinite(awardDay(c.end))) return false;
  const family = familyMatch(p, c);
  if (family !== 'same_uei' && family !== 'same_parent_uei') return false;
  const sameWorkCode = sameCode(p.psc_code, c.psc_code) || sameCode(p.naics_code, c.naics_code);
  return sameWorkCode && Math.abs(awardDay(c.start) - awardDay(p.period_of_performance_current_end)) <= HANDOFF_WINDOW_DAYS;
}

/**
 * A follow-on has to be worth at least this share of ONE YEAR of the parent's value. On the 2026-12-08 holdout, the 39
 * scorable parents whose labelled follow-on has a known amount put it at 0.74 to 10.2 times the parent's yearly value
 * (median 3.8), while the award #3164 picked wrongly for W911QY18C0209 is 0.08. 0.10 sits under every labelled
 * follow-on by a factor of seven: it removes only awards too small to carry the work (a $0.4M order against a
 * $4.9M-a-year contract) and leaves room for a real follow-on that is only partly obligated so far.
 */
export const MIN_YEARLY_SHARE = 0.10;
const DAYS_PER_YEAR = 365.25;

/**
 * The parent's value per year: obligated dollars (else the ceiling) over its period of performance, with periods under a
 * year counted as a year so a short contract does not inflate the bar. Null when any input is missing.
 */
export function parentYearlyValue(p: FollowOnParentRecord): number | null {
  // The columns are numeric; PostgREST may hand a large numeric back as a string.
  const money = (v: unknown) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN);
  const total = [money(p.total_obligation), money(p.potential_total_value)].find((v) => Number.isFinite(v) && v > 0);
  const start = awardDay(p.period_of_performance_start ?? null);
  const end = awardDay(p.period_of_performance_current_end);
  if (!total || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return total / Math.max(1, (end - start) / DAYS_PER_YEAR);
}

const sameCode = (a: string | null, b: string | null) => !!norm(a) && norm(a) === norm(b);
const startMonth = (c: FollowOnCandidate) => (c.start && Number.isFinite(awardDay(c.start)) ? c.start.slice(0, 7) : null);

export function matchFollowOn(p: FollowOnParentRecord, pool: FollowOnCandidate[]): FollowOnMatch {
  const end = p.period_of_performance_current_end;
  const yearly = parentYearlyValue(p);
  const tooSmall = (c: FollowOnCandidate) => yearly !== null && typeof c.amount === 'number' && c.amount > 0 && c.amount < MIN_YEARLY_SHARE * yearly;
  // Dedupe by PIID (the family and NAICS/PSC queries overlap).
  const byPiid = new Map<string, FollowOnCandidate>();
  for (const c of pool) if (c.piid && c.piid !== p.piid && (!end || !c.end || c.end > end) && !byPiid.has(c.piid)) byPiid.set(c.piid, c);
  const list = [...byPiid.values()];
  if (!list.length) return { outcome: 'unknown', award: null, similarity: null, family: null, reasons: ['no candidate award in the window'], runner_up: null };

  // With no state on the parent, the country or mission its description names is the place. An embassy contract does
  // not move to another country: an award naming a different one is another post's contract, not a candidate.
  const noState = !norm(p.place_of_performance_state);
  // When the parent names a post (a country or a mission city), an award is only a candidate if its own text puts it at the
  // same place. An award naming another place is another post's contract; one naming no place the list can read (a
  // typo, an unlisted post, plain "LOCAL GUARD SERVICES") is unconfirmed, so it never becomes a kept or a lost: the answer
  // is unknown. This holds for the incumbent's own UEI too: G4S's Rabat guard contract is not the successor to its Bangkok
  // one (SAQMMA16C0217). A parent that names no place is not screened here.
  const parentNamesPlace = noState && placeTerms(p.description).size > 0;
  const elsewhere = (c: FollowOnCandidate) => parentNamesPlace && placeEvidence(p.description, c.description) !== 'match';
  // Screened awards still count in the word statistics below: dropping them would shrink the pool and turn a common word
  // (LOCAL GUARD) into a rare one that looks like a site name.
  const tooEarly = (c: FollowOnCandidate) => startScreened(successorStart({ parentStart: p.period_of_performance_start, parentEnd: end, candidateStart: c.start }).verdict);
  const otherWork = (c: FollowOnCandidate) => sameWorkCode(p, c) === 'no';
  const screened = (c: FollowOnCandidate) => tooSmall(c) || elsewhere(c) || tooEarly(c) || otherWork(c);
  const count = (test: (c: FollowOnCandidate) => boolean) => list.filter(test).length;
  const notes = [
    ...(count(tooSmall) ? [`${count(tooSmall)} award(s) under ${MIN_YEARLY_SHARE * 100}% of the parent's yearly value ignored`] : []),
    ...(count((c) => !tooSmall(c) && elsewhere(c)) ? [`${count((c) => !tooSmall(c) && elsewhere(c))} award(s) not at the parent's place (another country or mission, or none named) ignored`] : []),
    ...(count((c) => !tooSmall(c) && !elsewhere(c) && tooEarly(c)) ? [`${count((c) => !tooSmall(c) && !elsewhere(c) && tooEarly(c))} award(s) starting more than ${START_TOLERANCE_DAYS} days before the parent's end ignored (an overlapping award is not its successor)`] : []),
    ...(count((c) => !tooSmall(c) && !elsewhere(c) && !tooEarly(c) && otherWork(c)) ? [`${count((c) => !tooSmall(c) && !elsewhere(c) && !tooEarly(c) && otherWork(c))} award(s) sharing neither the parent's PSC nor its NAICS subsector ignored`] : []),
  ];

  // Word weights: inverse document frequency over the parent + candidate pool.
  const docs = [descriptionTokens(p.description), ...list.map((c) => descriptionTokens(c.description))];
  const df = new Map<string, number>();
  for (const d of docs) for (const w of d) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = (w: string) => Math.log((docs.length + 1) / ((df.get(w) ?? 0) + 0.5));
  const pTok = docs[0];
  const pMass = pTok.reduce((s, w) => s + idf(w), 0);

  const scored = list.map((c, i) => {
    const cTok = new Set(docs[i + 1]);
    const shared = pTok.filter((w) => cTok.has(w));
    const sim = pMass > 0 ? shared.reduce((s, w) => s + idf(w), 0) / pMass : 0;
    // A word only the parent and this one candidate use (a site or program name: PENOBSCOT, BIOWATCH) is the strongest
    // single sign that it is the same work.
    const unique = list.length >= 3 ? shared.filter((w) => df.get(w) === 2) : [];
    let score = sim + (unique.length ? 0.25 : 0);
    const reasons = [`description ${Math.round(sim * 100)}%${shared.length ? ' (' + shared.slice(0, 5).join(' ') + ')' : ''}`];
    if (unique.length) reasons.push(`only shared name: ${unique.slice(0, 3).join(' ')}`);
    if (p.place_of_performance_state && c.place_state) {
      if (p.place_of_performance_state === c.place_state) { score += 0.15; reasons.push('same state'); }
      else { score -= 0.2; reasons.push(`different state (${c.place_state})`); }
    }
    const office = p.awarding_office?.trim().toUpperCase();
    const sameOffice = !!office && office === c.awarding_office?.trim().toUpperCase();
    if (sameOffice) { score += 0.1; reasons.push('same office'); }
    if (p.psc_code && c.psc_code && p.psc_code === c.psc_code) { score += 0.05; reasons.push('same PSC'); }
    if (end && c.start) {
      const gap = Math.abs(monthsBetween(end, c.start));
      score += Math.max(0, 0.1 - 0.01 * gap); // closest to the parent's end wins ties
    }
    const short = !!(c.start && c.end && monthsBetween(c.start, c.end) < 7);
    if (short) { score -= 0.2; reasons.push('short (bridge?)'); }
    const local = sameOffice && reasons.includes('same state');
    const otherState = !!(p.place_of_performance_state && c.place_state && p.place_of_performance_state !== c.place_state);
    const handoff = isHandoff(p, c, short);
    if (handoff) reasons.push(`same vendor family starts within ${HANDOFF_WINDOW_DAYS} days of the predecessor end`);
    return { c, sim, score, reasons, unique: unique.length > 0, local, otherState, short, handoff };
  }).sort((a, b) => b.score - a.score).filter((o) => !screened(o.c));

  if (!scored.length) return { outcome: 'unknown', award: null, similarity: null, family: null, reasons: ['no candidate left after screening', ...notes], runner_up: null };
  const best = scored[0];
  const runner_up = scored[1] ? { piid: scored[1].c.piid, score: Math.round(scored[1].score * 1000) / 1000 } : null;
  const margin = scored[1] ? best.score - scored[1].score : Infinity;
  // Work done in another state is the same work only if a name ties it to the parent (the same program, renamed site
  // lists): shared generic words (JOB CORPS CENTER, CUSTODIAL) are not enough.
  const sameWork = best.otherState
    ? best.unique && best.sim >= MATCH_FLOOR
    : best.sim >= MATCH_FLOOR || (best.unique && best.sim >= UNIQUE_FLOOR);
  // Same-office evidence lowers the description threshold only when the state also matches
  // and the candidate leads by a clear margin. An office can buy unrelated work.
  const corroborated = sameWork || (best.local && best.sim >= LOCAL_FLOOR && margin >= LOCAL_MARGIN) || best.handoff;
  // A short award in another state is a bridge or a different site; a distinctive word it happens to share is not
  // enough (an incumbent's $1.6K five-month award in New Mexico was taken for its El Paso, TX janitorial follow-on).
  const confident = corroborated && !(best.short && best.otherState);
  if (!confident) {
    return { outcome: 'unknown', award: null, similarity: Math.round(best.sim * 1000) / 1000, family: null, reasons: [`best candidate ${best.c.piid} repeats too little of the description`, ...best.reasons, ...notes], runner_up };
  }
  const family = familyMatch(p, best.c, best.unique);
  if (!family) {
    // The buyer split the work among several awards the same month and the best-scoring one went elsewhere: the
    // incumbent holding another award of the round kept the work (PBGC investment managers, eight awards in 2024-01).
    const month = startMonth(best.c);
    const cohort = month ? scored.filter((o) => o === best || isRoundCohort(p, best.c, o.c, o.short, month)) : [];
    const mates = roundMates(cohort, best, df, pTok);
    const kept = mates.find((o) => familyMatch(p, o.c, o.unique));
    if (kept && mates.length >= ROUND_MIN_OTHERS) {
      return {
        outcome: 'kept',
        award: kept.c,
        similarity: Math.round(kept.sim * 1000) / 1000,
        family: familyMatch(p, kept.c, kept.unique),
        reasons: [`multi-award round: ${mates.length + 1} similar awards from ${best.c.awarding_sub_agency ?? 'the same buyer'} start in ${month}, the incumbent family holds ${kept.c.piid}`, ...kept.reasons, ...notes],
        runner_up: { piid: best.c.piid, score: Math.round(best.score * 1000) / 1000 },
      };
    }
  }
  return {
    outcome: family ? 'kept' : 'lost',
    award: best.c,
    similarity: Math.round(best.sim * 1000) / 1000,
    family,
    reasons: [...best.reasons, ...notes],
    runner_up,
  };
}

/** A round is the best award plus at least this many others. Two awards are a split, not a round. */
export const ROUND_MIN_OTHERS = 2;

/**
 * Awards that could be one round with `best`: same buyer (sub-agency, and office when both name one), the same PSC or
 * NAICS, started in the same calendar month, not a bridge, and in the parent's state when the parent has one. Each
 * award's own state is not compared with the others': a round of investment managers is performed from each manager's
 * office (DC, WA, MA, NY, WI for PBGC's 2024-01 round).
 */
function isRoundCohort(p: FollowOnParentRecord, best: FollowOnCandidate, other: FollowOnCandidate, short: boolean, month: string): boolean {
  if (short || startMonth(other) !== month) return false;
  if (!norm(best.awarding_sub_agency) || norm(best.awarding_sub_agency) !== norm(other.awarding_sub_agency)) return false;
  if (norm(best.awarding_office) && norm(other.awarding_office) && norm(best.awarding_office) !== norm(other.awarding_office)) return false;
  if (!sameCode(best.psc_code, other.psc_code) && !sameCode(best.naics_code, other.naics_code)) return false;
  return !(norm(p.place_of_performance_state) && norm(other.place_state) && norm(p.place_of_performance_state) !== norm(other.place_state));
}

/**
 * The cohort members that are part of the round with `best`. A member's description has to repeat a word another member
 * says (a round's awards are worded alike, though not identically: "PORTFOLIO MANAGEMENT SERVICES", "INVESTMENT
 * MANAGEMENT"), and carry no word of its own that nothing else in the pool says: a site name (one Job Corps center among
 * several awarded the same month) means different work, not a share of it. The member must also share a word
 * that at least two core awards (`best` and the awards that repeat MATCH_FLOOR of the parent's description) use: one hop,
 * no chain, and no word a single core award carries on its own, so a round the parent's work is not part of cannot turn a confident loss into a keep. Measured against the
 * cohort rather than against `best` alone, so the answer does not depend on which tied award ranks first.
 */
function roundMates<T extends { c: FollowOnCandidate; sim: number }>(cohort: T[], best: T, df: Map<string, number>, parentTokens: string[]): T[] {
  const tokens = new Map(cohort.map((o) => [o, new Set(descriptionTokens(o.c.description))]));
  const parentSet = new Set(parentTokens);
  // The core of the round: `best`, and the awards that repeat enough of the parent's own description to be follow-on
  // candidates themselves.
  const core = cohort.filter((o) => o === best || o.sim >= MATCH_FLOOR);
  return cohort.filter((o) => {
    if (o === best) return false;
    const own = tokens.get(o)!;
    const sharedWithRound = [...own].some((w) => cohort.some((x) => x !== o && tokens.get(x)!.has(w)));
    if (!sharedWithRound || [...own].some((w) => df.get(w) === 1 && !parentSet.has(w))) return false;
    // One hop, not a chain: awards that only repeat each other (JANITORIAL CLEANING under a cybersecurity parent), or reach
    // `best` through intermediaries that are not themselves the parent's work, are not the parent's round.
    // A word a core award carries alone (an extra JANITORIAL on a cybersecurity award) is not a tie: at least two core
    // awards have to use it.
    return o.sim >= MATCH_FLOOR || [...own].some((w) => core.filter((x) => x !== o && tokens.get(x)!.has(w)).length >= 2);
  });
}
