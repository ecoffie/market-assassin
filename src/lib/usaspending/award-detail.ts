/**
 * USASpending award-detail fetch (#50) — the shared foundation for both Sport/
 * Market Research drill-down (#51) and Proposal Assist grounding (#52). Eric: the
 * Contract Summary page is the single source of truth for a specific award — it
 * ties amounts, the parent vehicle, dates, and the recipient together.
 *
 * GET /api/v2/awards/{generated_internal_id}/ → the full Contract Summary. The
 * generated_internal_id is already in our spending_by_award results.
 */

export interface AwardDetail {
  awardId: string;                 // PIID / display id
  generatedId: string;
  description: string;
  recipientName: string;
  recipientCity: string;
  recipientState: string;
  recipientCongressionalDistrict: string;
  recipientUei: string;
  // $ trajectory — obligated (spent) → ceiling (the real prize size)
  /** null = NOT REPORTED by USASpending (total_obligation absent), never $0 (CLAUDE.md rule 5; audit 2026-11-29). */
  obligated: number | null;
  currentValue: number | null;
  ceiling: number;                 // award API `base_and_all_options` — the potential max (0 = not reported)
  /**
   * Which award-API field established `ceiling`. 'not_reported' means USASpending gave no
   * ceiling and `ceiling` is 0 — callers must render "n/a", never "$0".
   * 'obligated_fallback' is only ever used for a CONTRACT (never an IDV: an IDV obligates
   * nothing itself, so its total_obligation is 0 and is not a ceiling).
   */
  ceilingSource?: AwardCeilingSource;
  // The parent vehicle (IDV) this task/order flows under — the gate to compete
  parentIdvId: string | null;
  parentIdvPiid: string | null;
  // Period of performance — the recompete timing window
  popStart: string | null;
  popEnd: string | null;
  popPotentialEnd: string | null;
  // Codes (with readable hierarchy)
  naicsCode: string;
  naicsDescription: string;
  pscCode: string;
  pscDescription: string;
  awardingAgency: string;
  awardingSubAgency: string;
  awardingOffice: string;
  fundingAccount: string | null;
  usaSpendingUrl: string;
  /** Latest transaction's "MULTIPLE AWARD" / "SINGLE AWARD" (IDVs). Null when not reported. */
  multipleOrSingleAward?: string | null;
  /** Latest transaction's set-aside description, as reported. Null when not reported. */
  setAsideDescription?: string | null;
  /**
   * How this award was competed, classified from THIS record's latest_transaction_contract_data (competition-facts.ts):
   * extent competed, set-aside, offers received (null = not reported, never 1 or 0), other-than-full-and-open reason.
   */
  competition?: CompetitionFacts;
  /** Place of performance as reported (city, state code, country). Null when not reported. */
  popCity?: string | null;
  popState?: string | null;
  popCountry?: string | null;
  /** True when the recipient is a reporting placeholder (e.g. MISCELLANEOUS FOREIGN AWARDEES), not a company. */
  recipientMasked?: boolean;
  /**
   * Mindy's checks of this record against itself (record-checks.ts): codes vs the work described, place of
   * performance vs the site named, placeholder recipients and offer counts. Recorded values are never changed;
   * `issues` shows recorded vs likely. `passed_through` lists the fields shown exactly as reported, unverified.
   */
  recordChecks?: RecordChecks;
  /** 'mindy_warehouse' when live USAspending could not answer and this came from the weekly warehouse. Absent = live. */
  dataSource?: 'mindy_warehouse';
  /** Date the warehouse table was built (warehouse answers only). */
  dataAsOf?: string | null;
  /** Fields the warehouse does not hold: unknown here, not "none" (warehouse answers only). */
  notInWarehouse?: string[];
}

import { CONTRACT_CODES, IDV_CODES } from '@/lib/usaspending/award-type-codes';
import { TimeoutError, withHedge } from '@/lib/usaspending/with-timeout';
import { classifyCompetition, type CompetitionFacts } from '@/lib/opportunities/competition-facts';
import { checkAwardRecord, isMaskedRecipient, type RecordChecks } from '@/lib/usaspending/record-checks';

export type AwardCeilingSource =
  | 'base_and_all_options'
  | 'base_exercised_options'
  | 'obligated_fallback'
  | 'not_reported';

function positiveAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Ceiling from a USASpending `/api/v2/awards/<id>/` payload.
 *
 * The award API's keys are `base_and_all_options` / `base_exercised_options`. This function
 * previously read `base_and_all_options_value` / `base_exercised_options_val` — names that
 * exist in the bulk-download CSV, NOT in this endpoint — so it always fell through to
 * `total_obligation`. Measured 2026-09-22: every IDV reported ceiling 0 (FA850124D0005 is a
 * $95,000,000 vehicle; FA857123D0004 is $63,446,220.63), and on every contract "ceiling"
 * silently equalled obligated. The legacy names are still read second as a guard in case the
 * payload shape changes back; neither is ever invented.
 *
 * Guard: an IDV obligates nothing itself (its orders do), so for an IDV `total_obligation` is 0
 * and is never a ceiling — an IDV with no reported ceiling is 'not_reported', not "$0".
 */
export function resolveAwardCeiling(d: {
  category?: unknown;
  generated_unique_award_id?: unknown;
  base_and_all_options?: unknown;
  base_exercised_options?: unknown;
  base_and_all_options_value?: unknown;
  base_exercised_options_val?: unknown;
  total_obligation?: unknown;
}): { ceiling: number; ceilingSource: AwardCeilingSource } {
  const allOptions = positiveAmount(d.base_and_all_options) ?? positiveAmount(d.base_and_all_options_value);
  if (allOptions !== null) return { ceiling: allOptions, ceilingSource: 'base_and_all_options' };
  const exercised = positiveAmount(d.base_exercised_options) ?? positiveAmount(d.base_exercised_options_val);
  if (exercised !== null) return { ceiling: exercised, ceilingSource: 'base_exercised_options' };
  const isIdv = String(d.category ?? '').toLowerCase() === 'idv'
    || /^CONT_IDV_/i.test(String(d.generated_unique_award_id ?? ''));
  if (!isIdv) {
    const obligated = positiveAmount(d.total_obligation);
    if (obligated !== null) return { ceiling: obligated, ceilingSource: 'obligated_fallback' };
  }
  return { ceiling: 0, ceilingSource: 'not_reported' };
}

const BASE = 'https://api.usaspending.gov/api/v2/awards';
const SEARCH = 'https://api.usaspending.gov/api/v2/search/spending_by_award/';

/**
 * Resolve a raw PIID (e.g. "140F0822D0024") → the generated_internal_id the award
 * API needs. Used by surfaces that only carry the display PIID (Expiring
 * Contracts). USASpending forbids mixing contract + IDV type groups in one query,
 * so we try each group. Returns null if not found (caller degrades gracefully).
 */
/**
 * A lookup's answer: FOUND, a CONFIRMED miss (every upstream query answered and none matched), or UNAVAILABLE
 * (an upstream query errored, timed out or was refused, so a miss would be a guess). Issue #2432: the null-returning
 * readers folded an upstream failure into "no such award", and get_award_detail told a customer a real VA award
 * did not exist (found 82 s later with the same args). Unknown is never zero.
 */
export type AwardLookup<T> = { state: 'found'; value: T } | { state: 'not_found' } | { state: 'unavailable'; reason: string; timedOut?: true };

/** USASpending drops connections from cloud/serverless IPs that send no User-Agent (see fetchAwardDetail). */
function usaspendingHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'User-Agent': `Mindy-GovConGiants (${process.env.MCP_CONTACT_EMAIL || 'hello@govcongiants.com'})`,
  };
}

/** PIID → generated_internal_id, distinguishing a confirmed miss from an upstream failure. */
/** A reported dollar amount: a finite number (0 included), else null (absent / not a number). */
export function reportedAmount(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * One award a PIID matched. Task-order PIIDs are reused under different parent vehicles, so one PIID can name many
 * awards (#3465: 19 for 75N91026F00001, 28 for 75N99026F00004). Every field is as reported by spending_by_award;
 * parentPiid comes from USAspending's own key, CONT_AWD_<piid>_<agency>_<parent piid>_<parent agency>.
 */
export interface AwardCandidate {
  generatedId: string;
  piid: string;
  /** Parent vehicle PIID, null for a standalone award (`-NONE-`). */
  parentPiid: string | null;
  recipient: string | null;
  recipientUei: string | null;
  awardingAgency: string | null;
  awardingSubAgency: string | null;
  description: string | null;
  startDate: string | null;
  endDate: string | null;
  /** As reported; null when not reported (never 0 for "unknown"). */
  amount: number | null;
}

/** Optional keys that narrow a shared PIID to one award. Agency is matched against awarding agency AND sub-agency. */
export interface PiidNarrowing {
  parentPiid?: string | null;
  recipient?: string | null;
  recipientUei?: string | null;
  agency?: string | null;
}

/**
 * A PIID lookup's answer. Never a silent pick (#3465):
 *   found       exactly one award is left after narrowing, and the search was complete (or the caller named the parent)
 *   ambiguous   more than one award is left; `candidates` lists them. Nothing is chosen.
 *   not_found   every type group answered and none matched (or narrowing removed all `matched` awards)
 *   capped      more matches than the page cap and narrowing left 0 or 1: the right award may sit past the cap
 *   unavailable a type group failed, so any answer would be a guess (unknown is never zero)
 */
export type PiidResolution =
  | { state: 'found'; value: string; candidate: AwardCandidate | null; matched: number }
  | { state: 'ambiguous'; candidates: AwardCandidate[]; matched: number; capped: boolean }
  | { state: 'not_found'; matched: number }
  | { state: 'capped'; candidates: AwardCandidate[]; matched: number; reason: string }
  | { state: 'unavailable'; reason: string; timedOut?: true };

/** Results per page and pages per type group before a search counts as capped (100 × 5 = 500 awards per group). */
export const PIID_SEARCH_PAGE_SIZE = 100;
export const PIID_SEARCH_MAX_PAGES = 5;

/**
 * Time budgets for USAspending calls. USAspending is erratic from Vercel: one hung request used to spend a route's whole
 * maxDuration and the user got a platform 504 instead of the route's own "unavailable". A call that runs out of time is
 * UNAVAILABLE, never not_found (unknown is never zero) and never a narrower answer (a timed-out search group could hold
 * another match). These are the DEFAULTS, for
 * background jobs; a person waiting on one award gets the longer INTERACTIVE_ budgets (award-warehouse.ts).
 */
export const USASPENDING_HEDGE_MS = 3_000; // a second attempt starts here; the first keeps running (withHedge)
export const PIID_SEARCH_BUDGET_MS = 6_000; // both type groups, which run side by side
export const AWARD_DETAIL_TIMEOUT_MS = 5_000; // whole detail fetch, second attempt included

const CANDIDATE_FIELDS = [
  'Award ID', 'generated_internal_id', 'Recipient Name', 'Recipient UEI', 'Awarding Agency', 'Awarding Sub Agency',
  'Description', 'Start Date', 'End Date', 'Award Amount',
];

const keyOf = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Parent PIID from a generated id: CONT_AWD_<piid>_<agency>_<parent>_<parent agency>. `-NONE-` → null. */
export function parentPiidFromGeneratedId(generatedId: string, piid: string): string | null {
  const prefix = /^CONT_(AWD|IDV)_/i.exec(generatedId)?.[0];
  if (!prefix) return null;
  const rest = generatedId.slice(prefix.length);
  if (!rest.toUpperCase().startsWith(`${piid.toUpperCase()}_`)) return null;
  const parts = rest.slice(piid.length + 1).split('_');
  if (parts.length < 3) return null;
  const parent = parts.slice(1, -1).join('_');
  return !parent || parent === '-NONE-' ? null : parent;
}

/** Parent vehicle's generated id (CONT_IDV_<parent>_<parent agency>) from an order's own id; null when standalone. */
export function parentIdFromGeneratedId(generatedId: string, piid: string): string | null {
  const parent = parentPiidFromGeneratedId(generatedId, piid);
  const agency = generatedId.split('_').pop();
  return parent && agency && agency !== '-NONE-' ? `CONT_IDV_${parent}_${agency}` : null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toCandidate(r: any, piid: string): AwardCandidate {
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const generatedId = String(r.generated_internal_id || '');
  return {
    generatedId,
    piid: String(r['Award ID'] || piid),
    parentPiid: parentPiidFromGeneratedId(generatedId, piid),
    recipient: str(r['Recipient Name']),
    recipientUei: str(r['Recipient UEI']),
    awardingAgency: str(r['Awarding Agency']),
    awardingSubAgency: str(r['Awarding Sub Agency']),
    description: str(r.Description),
    startDate: str(r['Start Date']),
    endDate: str(r['End Date']),
    amount: reportedAmount(r['Award Amount']),
  };
}

const NAME_NOISE = /\b(INC|INCORPORATED|LLC|L L C|LTD|CORP|CORPORATION|CO|COMPANY|PC|P C|LP|LLP|THE)\b/g;
const normName = (v: string) => v.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(NAME_NOISE, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set(['AND', 'THE', 'FOR', 'ON', 'IN', '&']);
/**
 * The acronyms an agency name answers to (Reviewer B on #3471). OF is KEPT, so "Department of Defense" gives DOD and
 * "Department of Justice" DOJ; the leading "Department of (the)" is also dropped, so "Department of Health and Human
 * Services" gives HHS and "Department of Veterans Affairs" VA. The old OF-less form (DD, DHHS, DVA) still matches.
 */
export function agencyInitials(v: string): Set<string> {
  const words = v.toUpperCase().split(/[^A-Z]+/).filter((w) => w && !STOP.has(w));
  const ini = (ws: string[]) => ws.map((w) => w[0]).join('');
  const out = new Set<string>([ini(words), ini(words.filter((w) => w !== 'OF'))]);
  if (words[0] === 'DEPARTMENT' && words[1] === 'OF') out.add(ini(words.slice(2)));
  for (const k of [...out]) if (k.length < 2) out.delete(k);
  return out;
}

/**
 * Common acronyms the initials rule cannot produce (Reviewer A on #3471). Kept here, not read from
 * src/data/agency-aliases.json: that file repeats keys (NIH appears twice, and the second, Department of Health and
 * Human Services, wins on parse), which would widen an NIH filter to every HHS award.
 */
const AGENCY_ACRONYMS: Record<string, string[]> = {
  'DEPARTMENT OF AGRICULTURE': ['USDA'],
  'DEPARTMENT OF AIR FORCE': ['USAF', 'AF', 'DAF'],
  'DEPARTMENT OF NAVY': ['USN', 'DON', 'NAVY'],
  'DEPARTMENT OF ARMY': ['USA', 'DA', 'ARMY'],
  'DEPARTMENT OF HOMELAND SECURITY': ['DHS'],
  'DEPARTMENT OF HOUSING AND URBAN DEVELOPMENT': ['HUD'],
  'GENERAL SERVICES ADMINISTRATION': ['GSA'],
  'NATIONAL AERONAUTICS AND SPACE ADMINISTRATION': ['NASA'],
};
const agencyKeyName = (v: string) => v.toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\bTHE\b/g, ' ').replace(/\s+/g, ' ').trim();

/** Every acronym an agency or sub-agency name answers to: its initials plus the known aliases above. */
export function agencyAcronyms(name: string): Set<string> {
  const out = agencyInitials(name);
  for (const a of AGENCY_ACRONYMS[agencyKeyName(name)] ?? []) out.add(a);
  return out;
}

/**
 * Does an agency or sub-agency name satisfy the caller's agency filter? A short single-word filter (an acronym such as
 * VA, NIH, USN) matches only an acronym of the name or one of its WHOLE words, never a substring: "VA" must not match
 * "NAVAL" (Reviewer A on #3471). A longer filter matches as a normalized substring of the name.
 */
export function agencyMatches(name: string, want: string): boolean {
  const w = normName(want);
  if (!w) return false;
  if (agencyAcronyms(name).has(keyOf(want))) return true;
  if (!w.includes(' ') && w.length <= 5) return normName(name).split(' ').includes(w);
  return normName(name).includes(w);
}

/**
 * A narrowing key that normalizes to nothing ("---", "The", "Inc") is not a filter (Reviewer B on #3471): it must
 * neither match every candidate nor remove them all. Such keys are dropped before matching.
 */
export function usableNarrowing(n: PiidNarrowing): PiidNarrowing {
  return {
    parentPiid: n.parentPiid?.trim() && keyOf(n.parentPiid) ? n.parentPiid : null,
    recipientUei: n.recipientUei?.trim() && keyOf(n.recipientUei) ? n.recipientUei : null,
    recipient: n.recipient?.trim() && normName(n.recipient) ? n.recipient : null,
    agency: n.agency?.trim() && normName(n.agency) ? n.agency : null,
  };
}

/** Does a candidate satisfy every narrowing key the caller gave? Exact keys (parent, UEI) compare exactly. */
export function matchesNarrowing(c: AwardCandidate, given: PiidNarrowing): boolean {
  const n = usableNarrowing(given);
  if (n.parentPiid?.trim()) {
    const want = keyOf(n.parentPiid);
    if (keyOf(c.parentPiid ?? '-NONE-') !== want && !(want === 'NONE' && c.parentPiid === null)) return false;
  }
  if (n.recipientUei?.trim() && keyOf(c.recipientUei ?? '') !== keyOf(n.recipientUei)) return false;
  if (n.recipient?.trim()) {
    const want = normName(n.recipient);
    if (!want || !normName(c.recipient ?? '').includes(want)) return false;
  }
  if (n.agency?.trim()) {
    const want = n.agency.trim();
    const hit = [c.awardingAgency, c.awardingSubAgency].some((a) => !!a && agencyMatches(a, want));
    if (!hit) return false;
  }
  return true;
}

/** A parent PIID that names a vehicle. "NONE" / "-NONE-" means standalone and can't promote a capped result (Reviewer B P3). */
const isRealParent = (p: string | null | undefined) => !!p && keyOf(p) !== 'NONE';

const hasNarrowing = (given: PiidNarrowing) => {
  const n = usableNarrowing(given);
  return !!(n.parentPiid || n.recipient || n.recipientUei || n.agency);
};

/**
 * PIID → generated_internal_id, without ever picking silently (#3465 Spec v2). Searches spending_by_award by EXACT
 * award id (`filters.award_ids`; the old keyword search with limit 10 hid 9 of 19 and 18 of 28 matches), pages until
 * done in BOTH type groups (USAspending forbids mixing contract and IDV codes in one query), keeps only rows whose
 * Award ID equals the PIID, then applies the caller's narrowing keys.
 */
export async function resolvePiidToIdChecked(
  piid: string,
  fetcher: typeof fetch = fetch,
  narrowing: PiidNarrowing = {},
  opts: { budgetMs?: number; hedgeMs?: number } = {},
): Promise<PiidResolution> {
  const clean = (piid || '').trim();
  const deadline = Date.now() + (opts.budgetMs ?? PIID_SEARCH_BUDGET_MS);
  const hedgeAfterMs = opts.hedgeMs ?? USASPENDING_HEDGE_MS;
  if (!clean) return { state: 'not_found', matched: 0 };
  // Already a generated id? pass through.
  if (/^CONT_(AWD|IDV)_/i.test(clean)) return { state: 'found', value: clean, candidate: null, matched: 1 };
  // Both groups run side by side: one after the other, a slow contract search left the IDV search no time at all.
  const searchGroup = async (award_type_codes: string[]): Promise<{ rows: AwardCandidate[]; capped: boolean }> => {
    const rows: AwardCandidate[] = [];
    for (let page = 1; page <= PIID_SEARCH_MAX_PAGES; page++) {
      const out = await withHedge({ hedgeAfterMs, deadline, accept: (v: { ok: boolean }) => v.ok }, async (signal) => {
        const res = await fetcher(SEARCH, {
          method: 'POST',
          headers: usaspendingHeaders(),
          body: JSON.stringify({ filters: { award_type_codes, award_ids: [clean] }, fields: CANDIDATE_FIELDS, limit: PIID_SEARCH_PAGE_SIZE, page }),
          signal,
        });
        return { ok: res.ok, status: res.status, j: res.ok ? await res.json() : null };
      });
      if (!out.ok) throw new Error(`HTTP ${out.status}`);
      const j = out.j as { results?: unknown[]; page_metadata?: { hasNext?: boolean } };
      for (const r of j.results || []) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const row = r as any;
        if (String(row['Award ID'] || '').trim().toUpperCase() !== clean.toUpperCase() || !row.generated_internal_id) continue;
        rows.push(toCandidate(row, clean));
      }
      if (!j.page_metadata?.hasNext) return { rows, capped: false };
    }
    return { rows, capped: true };
  };
  let groups: Array<{ rows: AwardCandidate[]; capped: boolean }>;
  try {
    groups = await Promise.all([searchGroup([...CONTRACT_CODES]), searchGroup([...IDV_CODES])]);
  } catch (err) {
    // A group that failed or ran out of time could hold another match: the answer is unknown, never found or not_found.
    const message = (err as Error)?.message || String(err);
    const reason = message.startsWith('HTTP ') ? `search ${message}` : `search error: ${message}`;
    return err instanceof TimeoutError ? { state: 'unavailable', reason, timedOut: true } : { state: 'unavailable', reason };
  }
  const capped = groups.some((g) => g.capped);
  const matches: AwardCandidate[] = [];
  for (const c of groups.flatMap((g) => g.rows)) if (!matches.some((m) => m.generatedId === c.generatedId)) matches.push(c);
  const left = matches.filter((c) => matchesNarrowing(c, narrowing));
  if (capped) {
    // A match may sit past the cap. More than one left: ambiguous (disclosed as capped). One left counts only when the
    // caller named the parent vehicle, USAspending's own key for an order; otherwise 0 or 1 is capped, never found.
    if (left.length > 1) return { state: 'ambiguous', candidates: left, matched: matches.length, capped: true };
    if (left.length === 1 && isRealParent(usableNarrowing(narrowing).parentPiid)) return { state: 'found', value: left[0].generatedId, candidate: left[0], matched: matches.length };
    return {
      state: 'capped', candidates: left, matched: matches.length,
      reason: `more than ${PIID_SEARCH_PAGE_SIZE * PIID_SEARCH_MAX_PAGES} awards share this contract number; the search stopped at the cap`,
    };
  }
  if (left.length === 1) return { state: 'found', value: left[0].generatedId, candidate: left[0], matched: matches.length };
  if (left.length > 1) return { state: 'ambiguous', candidates: left, matched: matches.length, capped: false };
  return { state: 'not_found', matched: hasNarrowing(narrowing) ? matches.length : 0 };
}

/** Back-compat reader: the id only when exactly one award resolves; null for a miss, an ambiguous PIID or a failure. */
export async function resolvePiidToId(piid: string): Promise<string | null> {
  const r = await resolvePiidToIdChecked(piid);
  return r.state === 'found' ? r.value : null;
}

/** Fetch + normalize the full award detail for a USASpending generated_internal_id. */
export async function fetchAwardDetail(generatedId: string): Promise<AwardDetail | null> {
  const r = await fetchAwardDetailChecked(generatedId);
  return r.state === 'found' ? r.value : null;
}

/** Fetch + normalize, distinguishing a confirmed miss (HTTP 404) from an upstream failure. */
export async function fetchAwardDetailChecked(
  generatedId: string,
  fetcher: typeof fetch = fetch,
  opts: { timeoutMs?: number; hedgeMs?: number } = {},
): Promise<AwardLookup<AwardDetail>> {
  if (!generatedId) return { state: 'not_found' };
  try {
    // Request and body read share the time box, with a second attempt hedged beside a slow first; running out of time
    // throws into the catch below and reads as unavailable. A 404 is an answer (no such award), so it is accepted.
    const deadline = Date.now() + (opts.timeoutMs ?? AWARD_DETAIL_TIMEOUT_MS);
    const fetched = await withHedge({ hedgeAfterMs: opts.hedgeMs ?? USASPENDING_HEDGE_MS, deadline, accept: (v: { ok: boolean; status: number }) => v.ok || v.status === 404 }, async (signal) => {
      const r = await fetcher(`${BASE}/${encodeURIComponent(generatedId)}/`, {
        // A descriptive User-Agent is required-in-practice: USASpending drops connections
        // from cloud/serverless IPs (Vercel) that send no UA, so the enrich cron got 0/5
        // while a local call (which sent a UA) got 200. Same contact-UA convention as the
        // EDGAR client. Harmless for the app surfaces that also call this.
        headers: usaspendingHeaders(),
        signal,
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { ok: r.ok, status: r.status, d: r.ok ? ((await r.json()) as any) : null };
    });
    if (fetched.status === 404) return { state: 'not_found' };
    if (!fetched.ok) return { state: 'unavailable', reason: `detail HTTP ${fetched.status}` };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const d: any = fetched.d;
    const loc = d.recipient?.location || {};
    const pop = d.period_of_performance || {};
    const obligated = reportedAmount(d.total_obligation);
    const { ceiling, ceilingSource } = resolveAwardCeiling(d);
    const ppop = d.place_of_performance || {};
    const value: AwardDetail = {
      awardId: d.piid || d.fain || d.uri || generatedId,
      generatedId,
      description: d.description || '',
      recipientName: d.recipient?.recipient_name || '',
      recipientCity: loc.city_name || '',
      recipientState: loc.state_code || '',
      recipientCongressionalDistrict: loc.congressional_code || '',
      recipientUei: d.recipient?.recipient_uei || '',
      obligated,
      currentValue: obligated,
      ceiling,
      ceilingSource,
      parentIdvId: d.parent_award?.generated_unique_award_id || null,
      parentIdvPiid: d.parent_award?.piid || null,
      popStart: pop.start_date || null,
      popEnd: pop.end_date || null,
      popPotentialEnd: (pop.potential_end_date || pop.end_date || '').slice(0, 10) || null,
      naicsCode: d.naics_hierarchy?.base_code?.code || d.naics || '',
      naicsDescription: d.naics_hierarchy?.base_code?.description || d.naics_description || '',
      pscCode: d.psc_hierarchy?.base_code?.code || d.product_or_service_code || '',
      pscDescription: d.psc_hierarchy?.base_code?.description || '',
      awardingAgency: d.awarding_agency?.toptier_agency?.name || '',
      awardingSubAgency: d.awarding_agency?.subtier_agency?.name || '',
      awardingOffice: d.awarding_agency?.office_agency_name || '',
      fundingAccount: d.funding_account?.federal_account_name
        || (Array.isArray(d.federal_accounts) ? d.federal_accounts[0]?.federal_account_name : null)
        || null,
      usaSpendingUrl: `https://www.usaspending.gov/award/${encodeURIComponent(generatedId)}`,
      multipleOrSingleAward: d.latest_transaction_contract_data?.multiple_or_single_award_description || null,
      setAsideDescription: d.latest_transaction_contract_data?.type_set_aside_description || null,
      competition: classifyCompetition(d.latest_transaction_contract_data ? {
        extent_competed: d.latest_transaction_contract_data.extent_competed ?? null,
        extent_competed_description: d.latest_transaction_contract_data.extent_competed_description ?? null,
        type_set_aside_description: d.latest_transaction_contract_data.type_set_aside_description ?? null,
        other_than_full_and_open_description: d.latest_transaction_contract_data.other_than_full_and_open_description ?? null,
        number_of_offers_received: d.latest_transaction_contract_data.number_of_offers_received ?? null,
        business_categories: Array.isArray(d.recipient?.business_categories) ? d.recipient.business_categories : null,
      } : null),
      popCity: ppop.city_name || null,
      popState: ppop.state_code || null,
      popCountry: ppop.country_name || null,
    };
    value.recipientMasked = isMaskedRecipient(value.recipientName);
    value.recordChecks = checkAwardRecord({
      description: value.description, naicsCode: value.naicsCode, naicsDescription: value.naicsDescription,
      pscCode: value.pscCode, pscDescription: value.pscDescription, recipientName: value.recipientName,
      recipientCity: value.recipientCity, recipientState: value.recipientState, popCity: value.popCity, popState: value.popState,
      awardingOffice: value.awardingOffice,
      offersReceived: reportedAmount(d.latest_transaction_contract_data?.number_of_offers_received),
    });
    return { state: 'found', value };
  } catch (err) {
    const reason = `detail error: ${(err as Error)?.message || String(err)}`;
    // Only a TimeoutError is a timeout: a caller must not guess it from elapsed time or the message text.
    return err instanceof TimeoutError ? { state: 'unavailable', reason, timedOut: true } : { state: 'unavailable', reason };
  }
}
