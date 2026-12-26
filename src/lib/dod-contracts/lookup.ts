/**
 * Read-only lookups over dod_contract_awards (joined to dod_contract_announcements for the date and status), used by
 * get_award_detail (by contract number) and search_past_contracts (recent Defense awards by filter).
 *
 * Rules:
 *   - unknown is never zero: a missing table or a failed query is `unavailable`, never an empty list;
 *   - a multiple-award row lists every contractor and reports its amount as `shared_ceiling_usd` (one ceiling for all
 *     named firms), never as one firm's `announced_amount_usd`;
 *   - the data source is injected (`DodAwardsSource`), so the same logic runs on Supabase (production) and on SQL
 *     (PGlite tests, scripts).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { getReadClient } from '@/lib/supabase/server-clients';
import { cleanWorkLocation, completionDate as statedCompletionDate, completionDatePrecision, contractNumbers, hyphenatedContractNumber, parseCorrection, parseParagraph } from './parse';

/** One award row as stored (Supabase returns numerics as numbers, PGlite as strings, dates as strings or Date). */
export interface DodAwardDbRow {
  id: string;
  announcement_id: string;
  announcement_date: string | Date | null;
  component: string | null;
  ordinal: number;
  raw_text: string;
  parse_status: 'parsed' | 'partial' | 'unparsed';
  contractors: unknown;
  multiple_award: boolean;
  amount_usd: number | string | null;
  action: 'modification' | 'order' | 'award' | null;
  contract_numbers: string[] | null;
  primary_contract_number: string | null;
  modification_number: string | null;
  work_locations: string | null;
  completion_date: string | Date | null;
  contracting_activity: string | null;
  competed: boolean | null;
  offers_received: number | null;
  obligated_at_award_usd: number | string | null;
}

export interface AnnouncedContractor {
  name: string;
  location: string | null;
  small_business: boolean | null;
}

/** One announced award, as tools return it. */
export interface AnnouncedAward {
  contract_number: string | null;
  contract_numbers: string[];
  contractors: AnnouncedContractor[];
  multiple_award: boolean;
  /** The award's stated value. Null for a multiple-award row (see shared_ceiling_usd) or when not stated. */
  announced_amount_usd: number | null;
  /** Multiple-award rows only: ONE ceiling shared by every listed contractor, never one firm's amount. */
  shared_ceiling_usd: number | null;
  announcement_date: string | null;
  /** The buying component (ARMY, NAVY, DEFENSE LOGISTICS AGENCY, ...). */
  component: string | null;
  /** The buying command named in the award. */
  contracting_activity: string | null;
  action: 'award' | 'modification' | 'order' | null;
  modification_number: string | null;
  description: string;
  work_locations: string | null;
  completion_date: string | null;
  competed: boolean | null;
  offers_received: number | null;
  obligated_at_award_usd: number | null;
  parse_status: 'parsed' | 'partial';
  /**
   * Later dates on which DoD re-posted this same award (same contract number, action, firms, amount and work location).
   * `announcement_date` is always the FIRST post; reposts never move it.
   */
  also_announced_on?: string[];
  /** DoD CORRECTION paragraphs about this award, oldest first. Present only when DoD published one. */
  corrections?: AnnouncedCorrection[];
  /**
   * Numbers a DoD correction said were wrong for this award. `contract_number` is the corrected one; a lookup by a
   * superseded number still finds the award (and shows the corrected number).
   */
  superseded_contract_numbers?: string[];
}

/** A DoD correction to an announced award, as published (text verbatim). */
export interface AnnouncedCorrection {
  announced_on: string | null;
  text: string;
  /** The number DoD says is correct, when the correction is to the contract number. */
  correct_contract_number: string | null;
  /** The number first announced, when the correction names it. */
  replaced_contract_number: string | null;
}

export type AnnouncedLookup =
  | { state: 'found'; awards: AnnouncedAward[]; location_unknown?: number; complete?: false; modifications_excluded?: number;
      /** Corrections that could not be tied to one returned action: disclosed here, never attached to every action. */
      unmatched_corrections?: AnnouncedCorrection[] }
  | { state: 'none_found'; location_unknown?: number; complete?: false; modifications_excluded?: number }
  | { state: 'unavailable'; reason: string };

/** Which location a state filter matches, as in search_past_contracts: place of performance, contractor, or either. */
export type AnnouncedStateScope = 'pop' | 'recipient' | 'both';

export interface AnnouncedSearchFilters {
  /** Inclusive ISO dates. */
  date_from?: string | null;
  date_to?: string | null;
  /** ILIKE patterns over `component` (OR). Null or empty = every component. */
  component_patterns?: string[] | null;
  min_amount?: number | null;
  /** Substring of any contractor name. */
  contractor?: string | null;
  /** Substring of the award text. */
  keyword?: string | null;
  /** Full US state name, matched as a whole name ("Virginia" never matches "West Virginia") in the `state_scope` field. */
  state_name?: string | null;
  /** pop (default): work location only. recipient: contractor locations only. both: either. */
  state_scope?: AnnouncedStateScope | null;
  /** Contract-number prefix (letters/digits). */
  piid_prefix?: string | null;
  /**
   * Leave out modifications (they change an existing contract: the amount is the modification's, the date is not the
   * award date). Counted in `modifications_excluded` so the omission is never silent.
   */
  exclude_modifications?: boolean;
  limit?: number;
}

/** What a source must answer. Both methods throw on any database error (the lookup turns that into `unavailable`). */
export interface DodAwardsSource {
  byContractNumbers(candidates: string[], limit: number): Promise<DodAwardDbRow[]>;
  /**
   * Rows of ANY parse status whose paragraph text contains one of `patterns` (case-insensitive). Optional: finds an award
   * whose stored contract_numbers missed the number (re-parsed at read time) and DoD CORRECTION paragraphs that name it.
   */
  byText?(patterns: string[], limit: number): Promise<DodAwardDbRow[]>;
  search(filters: AnnouncedSearchFilters, fetchLimit: number): Promise<DodAwardDbRow[]>;
}

export const ANNOUNCED_SOURCE_TAG = 'dod_contract_announcements';
export const MAX_ANNOUNCED_LIMIT = 50;

const COLUMNS = [
  'id', 'announcement_id', 'announcement_date', 'component', 'ordinal', 'raw_text', 'parse_status', 'contractors',
  'multiple_award', 'amount_usd', 'action', 'contract_numbers', 'primary_contract_number', 'modification_number',
  'work_locations', 'completion_date', 'contracting_activity', 'competed', 'offers_received', 'obligated_at_award_usd',
] as const;

export const compact = (s: string) => s.replace(/[^A-Za-z0-9]/g, '').toUpperCase();

/**
 * Every stored form a typed contract number can take: the canonical hyphenated DoD form ("SP4701-26-D-0035") and the
 * compact one ("SP470126D0035"). Case and spaces do not matter. Empty when nothing usable was given.
 */
export function contractNumberCandidates(input: string): string[] {
  const squashed = String(input ?? '').toUpperCase().replace(/\s+/g, '');
  if (!squashed) return [];
  const out = new Set<string>();
  for (const id of contractNumbers(squashed)) { out.add(id); out.add(compact(id)); }
  // Shapes contractNumbers skips (all-letter or digit-leading office codes): the hyphenated form the archive loader stores.
  const hyphenated = hyphenatedContractNumber(squashed);
  if (hyphenated) out.add(hyphenated);
  const c = compact(squashed);
  if (c.length >= 6) out.add(c);
  // As typed, for any other stored spelling.
  if (squashed.length >= 6) out.add(squashed);
  return [...out];
}

const iso = (v: string | Date | null | undefined): string | null => {
  if (v == null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const num = (v: number | string | null | undefined): number | null => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function contractorsOf(v: unknown): AnnouncedContractor[] {
  const arr = typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return []; } })() : v;
  if (!Array.isArray(arr)) return [];
  return arr.flatMap((c) => {
    if (!c || typeof c !== 'object') return [];
    const o = c as Record<string, unknown>;
    const name = typeof o.name === 'string' ? o.name.trim() : '';
    if (!name) return [];
    return [{
      name,
      location: typeof o.location === 'string' && o.location.trim() ? o.location.trim() : null,
      small_business: typeof o.small_business === 'boolean' ? o.small_business : null,
    }];
  });
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

/** Core fields missing from a partial (or incomplete) announced award row. */
export function unstatedAwardFields(a: AnnouncedAward): string[] {
  const missing: string[] = [];
  if (a.contractors.length === 0) missing.push('contractor');
  if (a.announced_amount_usd == null && a.shared_ceiling_usd == null) missing.push('amount');
  if (!a.contract_number) missing.push('contract_number');
  if (!a.action) missing.push('action');
  return missing;
}

/**
 * The completion date a row shows. A stored date is reformatted by the paragraph's precision (a month-only phrase is
 * "Month YYYY", a full date is ISO). When none is stored (the v1.1 parser does not store month-only or trailing
 * "..., performance completion date" phrasings) the date is read from the stored paragraph text with the same parser the
 * archive loader uses; a calendar-invalid date or no stated date is null (unknown).
 */
function completionFrom(r: DodAwardDbRow): string | null {
  const text = String(r.raw_text ?? '').replace(/\s+/g, ' ').trim();
  const stored = iso(r.completion_date);
  const day = stored ?? statedCompletionDate(text);
  if (!day) return null;
  return completionDatePrecision(text) === 'month' ? `${MONTH_NAMES[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}` : day;
}

/** The instrument-type letter of a DoD PIID ("N00024-26-F-6263" -> "F"), or null for another shape. */
const piidType = (id: string): string | null => /^[A-Z0-9]{6}\d{2}([A-Z0-9])/.exec(compact(id))?.[1] ?? null;

/** The order's OWN numbers: delivery/task order PIIDs (type F). The parent vehicle's number (D, G, A, C, ...) is never one. */
const orderOwnNumbers = (action: AnnouncedAward['action'], numbers: string[]): string[] => (action === 'order' ? numbers.filter((n) => piidType(n) === 'F') : []);

/**
 * The parent vehicle(s) an ORDER announcement names: its numbers that are not the order's own (type F) and not a number
 * a correction superseded. Empty for an award, a modification, or an order that names no parent. One rule for both the
 * repost key and the record-identity check (award-fill.ts), so an order's own corrected number is never read as a parent.
 */
export function orderParentNumbers(a: Pick<AnnouncedAward, 'action' | 'contract_numbers' | 'superseded_contract_numbers'>): string[] {
  if (a.action !== 'order') return [];
  const own = new Set([...orderOwnNumbers(a.action, a.contract_numbers), ...(a.superseded_contract_numbers ?? [])].map(compact));
  return [...new Set(a.contract_numbers.filter((n) => !own.has(compact(n))))];
}

/** A stored row in the shape tools return. */
export function toAnnouncedAward(r: DodAwardDbRow): AnnouncedAward {
  const contractors = contractorsOf(r.contractors);
  const multiple = r.multiple_award === true || contractors.length > 1;
  const amount = num(r.amount_usd);
  const numbers = Array.isArray(r.contract_numbers) ? r.contract_numbers.filter(Boolean) : [];
  const completionDate = completionFrom(r);
  // The parser's primary is the number closing the paragraph, which for an order is often its PARENT vehicle. An order
  // shows its own order number when it states one.
  const ownOrder = orderOwnNumbers(r.action ?? null, numbers);
  const contractNumber = ownOrder.find((n) => n === r.primary_contract_number) ?? ownOrder[0] ?? r.primary_contract_number ?? numbers[0] ?? null;
  return {
    contract_number: contractNumber || null,
    contract_numbers: numbers,
    contractors,
    multiple_award: multiple,
    announced_amount_usd: multiple ? null : amount,
    shared_ceiling_usd: multiple ? amount : null,
    announcement_date: iso(r.announcement_date),
    component: r.component ?? null,
    contracting_activity: r.contracting_activity ?? null,
    action: r.action ?? null,
    modification_number: r.modification_number ?? null,
    description: r.raw_text,
    work_locations: cleanWorkLocation(r.work_locations),
    completion_date: completionDate,
    competed: typeof r.competed === 'boolean' ? r.competed : null,
    offers_received: typeof r.offers_received === 'number' ? r.offers_received : num(r.offers_received as unknown as string),
    obligated_at_award_usd: num(r.obligated_at_award_usd),
    parse_status: r.parse_status === 'partial' ? 'partial' : 'parsed',
  };
}

const reasonOf = (err: unknown): string => {
  const m = String((err as { message?: unknown })?.message ?? err ?? 'unknown error');
  if (/42P01|PGRST205|does not exist|schema cache/i.test(m)) return 'table_unavailable';
  return `query_failed: ${m.slice(0, 160)}`;
};

const boundLimit = (n: number | undefined, dflt: number) => Math.max(1, Math.min(MAX_ANNOUNCED_LIMIT, Math.floor(n ?? dflt) || dflt));

const repostKey = (a: AnnouncedAward): string => [
  a.action ?? '', compact(a.contract_number ?? ''), a.announced_amount_usd ?? a.shared_ceiling_usd ?? '',
  a.contractors.map((c) => c.name.toLowerCase().replace(/[^a-z0-9]/g, '')).sort().join('|'),
  lower(a.work_locations).replace(/[^a-z0-9]/g, ''), a.modification_number ?? '',
  // Two orders reusing one PIID under different vehicles are different orders, never reposts (Codex P2).
  orderParentNumbers(a).map(compact).sort().join('|'),
].join('#');

/**
 * One entry per award: DoD re-posts the same award paragraph on later days (W912CH26DA086: Sept. 28, then again). The
 * kept entry carries the FIRST announcement date, with the later dates in `also_announced_on`. Two paragraphs with a
 * different amount, firm or work location are different awards and both stay (SPE60326C5016: Patrick SFB and
 * Vandenberg). Order is preserved (newest first by the entry's latest post).
 */
export function collapseReposts(awards: AnnouncedAward[]): AnnouncedAward[] {
  const byKey = new Map<string, AnnouncedAward>();
  const out: AnnouncedAward[] = [];
  for (const a of awards) {
    const k = repostKey(a);
    const kept = byKey.get(k);
    if (!kept) { const copy = { ...a }; byKey.set(k, copy); out.push(copy); continue; }
    const dates = [kept.announcement_date, a.announcement_date, ...(kept.also_announced_on ?? [])].filter((d): d is string => !!d);
    const sorted = [...new Set(dates)].sort();
    kept.announcement_date = sorted[0] ?? kept.announcement_date;
    const later = sorted.slice(1);
    if (later.length) kept.also_announced_on = later; else delete kept.also_announced_on;
  }
  return out;
}

/** A stored row re-read with the CURRENT parser (an older parser version may have missed its contract number). */
function reparsed(r: DodAwardDbRow): DodAwardDbRow | null {
  const p = parseParagraph(r.raw_text, r.component, r.ordinal);
  if (p.parse_status === 'unparsed') return null;
  return {
    ...r,
    parse_status: p.parse_status,
    contractors: r.parse_status === 'unparsed' || !Array.isArray(r.contractors) || !(r.contractors as unknown[]).length ? p.contractors : r.contractors,
    multiple_award: r.multiple_award || p.multiple_award,
    amount_usd: r.amount_usd ?? p.amount_usd,
    action: r.action ?? p.action,
    contract_numbers: [...new Set([...(r.contract_numbers ?? []), ...p.contract_numbers])],
    primary_contract_number: r.primary_contract_number ?? p.primary_contract_number,
    work_locations: r.work_locations ?? p.work_locations,
    completion_date: r.completion_date ?? p.completion_date,
    contracting_activity: r.contracting_activity ?? p.contracting_activity,
    // Distinguishes one modification from another in collapseReposts: dropping it merged P00001 and P00002 (Codex P2).
    modification_number: r.modification_number ?? p.modification_number,
    competed: r.competed ?? p.competed,
    offers_received: r.offers_received ?? p.offers_received,
    obligated_at_award_usd: r.obligated_at_award_usd ?? p.obligated_at_award_usd,
  };
}

/** The word a firm is searched by: its first, never a leading "The" (it would match every "Theta"/"Theater"). */
const firmSearchWord = (name: string | null | undefined): string => String(name ?? '').trim().replace(/^the\s+/i, '').split(/\s+/)[0] ?? '';

const sameMoney = (a: number | null, b: number | null) => a != null && b != null && Math.abs(a - b) < 1;

/**
 * Awards whose contract numbers include `piid` (any element, case/space-insensitive), newest first; reposts collapsed.
 * When the source can search paragraph text, two more cases are read at query time (nothing is written back):
 *   - a paragraph naming `piid` whose stored contract_numbers missed it is re-parsed with the current parser;
 *   - a DoD CORRECTION naming `piid` is applied: a corrected contract number brings back the original award under the
 *     correct number, and every correction is attached to its award as `corrections` (text verbatim, with its date).
 */
// branch-tests-ok: every branch here is exercised by lookup-defects.unit.test.ts, lookup-match.unit.test.ts,
// lookup-piid-shapes.unit.test.ts and lookup.pglite.unit.test.ts (no file named lookup.unit.test.ts).
export async function lookupAnnouncedByContractNumber(source: DodAwardsSource | null, piid: string, limit = 10): Promise<AnnouncedLookup> {
  if (!source) return { state: 'unavailable', reason: 'not_configured' };
  const candidates = contractNumberCandidates(piid);
  if (!candidates.length) return { state: 'none_found' };
  try {
    const rows = await source.byContractNumbers(candidates, boundLimit(limit, 10));
    const want = new Set(candidates.map(compact));
    const hit = (n: string | null | undefined) => !!n && want.has(compact(n));
    // Every supported spelling, hyphenated and compact: DoD prints either, and the search is a literal substring match
    // (Codex P2). A row counts only when it names the number as a whole token, so a longer number that merely
    // contains this one (SPE60227D04561) never brings in another contract's paragraph or correction.
    const named = candidates.map((c) => new RegExp(`(?<![A-Z0-9])${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Z0-9])`, 'i'));
    const textRows = (source.byText ? await source.byText(candidates, 25) : []).filter((r) => named.some((re) => re.test(r.raw_text ?? '')));
    const seen = new Set(rows.map((r) => r.id));
    const corrections: Array<{ row: DodAwardDbRow; c: NonNullable<ReturnType<typeof parseCorrection>> }> = [];
    const extra: DodAwardDbRow[] = [];
    for (const r of textRows) {
      const c = parseCorrection(r.raw_text);
      if (c) { corrections.push({ row: r, c }); continue; }
      if (seen.has(r.id)) continue;
      const fixed = reparsed(r);
      if (fixed && fixed.contract_numbers?.some(hit)) { extra.push(fixed); seen.add(r.id); }
    }
    const awards = collapseReposts([...rows, ...extra].filter((r) => r.parse_status !== 'unparsed').map(toAnnouncedAward));

    const unmatched: AnnouncedCorrection[] = [];
    for (const { row, c } of corrections.sort((a, b) => String(iso(a.row.announcement_date)).localeCompare(String(iso(b.row.announcement_date))))) {
      const note: AnnouncedCorrection = {
        announced_on: iso(row.announcement_date), text: row.raw_text.replace(/\s+/g, ' ').trim(),
        correct_contract_number: c.correct_contract_number, replaced_contract_number: c.replaced_contract_number,
      };
      const amountOf = (a: AnnouncedAward) => a.announced_amount_usd ?? a.shared_ceiling_usd;
      // The action the notice is about: announced on the date it names, to the firm it names (each only when stated).
      // An amount or replaced-number match must also be that action, so a later modification that happens to carry the
      // corrected amount never takes the correction from the base award (Codex P2).
      const firmWord = firmSearchWord(c.contractor).toLowerCase();
      const onOriginalDate = (a: AnnouncedAward) => !!c.original_announcement_date
        && (a.announcement_date === c.original_announcement_date || (a.also_announced_on ?? []).includes(c.original_announcement_date));
      const byFirm = (a: AnnouncedAward) => firmWord.length < 3 || a.contractors.some((f) => f.name.toLowerCase().includes(firmWord));
      const describes = (a: AnnouncedAward) => (!c.original_announcement_date || onOriginalDate(a)) && byFirm(a);
      // A notice that names the number it replaces identifies its action by that number alone; the amount is the fallback
      // only when it names none, so a same-day, same-value order of the same firm never takes the correction (Codex P2).
      // A number an earlier notice already renamed (a correction reposted on a later day) still names its action.
      const namesOld = (a: AnnouncedAward) => !!c.replaced_contract_number
        && [...a.contract_numbers, ...(a.superseded_contract_numbers ?? [])].some((n) => compact(n) === compact(c.replaced_contract_number!));
      // When the notice names contract numbers, the action it corrects must carry one as its OWN number: an order's own
      // number (current or superseded), never the parent vehicle it shares with its sibling orders (Codex P2).
      const named = c.contract_numbers.map(compact);
      const ownNumbers = (a: AnnouncedAward) => {
        const parents = new Set(orderParentNumbers(a).map(compact));
        return [...a.contract_numbers, ...(a.superseded_contract_numbers ?? [])].map(compact).filter((n) => !parents.has(n));
      };
      const isNamed = (a: AnnouncedAward) => !named.length || ownNumbers(a).some((n) => named.includes(n));
      let targets = awards.filter((a) => (c.replaced_contract_number ? namesOld(a) : sameMoney(amountOf(a), c.amount_usd) && isNamed(a)) && describes(a));
      // Recover the original action when no action on file is the one the notice names, and the corrected number does
      // not already resolve to an award or order of its own: a modification is recovered whether or not its base award
      // is on file (the base award is not the thing corrected), and an order that merely references the number as its
      // parent vehicle never counts as the award under it (Reviewer B P2 on #3364).
      if (c.correct_contract_number && hit(c.correct_contract_number) && !targets.length) {
        const firm = firmSearchWord(c.contractor);
        const replaced = c.replaced_contract_number;
        // The notice that names the old number identifies the original by that number; date, firm and amount are the
        // fallback only when it does not (a correction may omit the amount, and a firm may get two same-value awards
        // that day) (Codex P2).
        // A modification is recovered too when the notice names its number: it keeps its action, so it is listed as a
        // related action and never promoted to the base award (Codex P2, the 2026-04-21/23 Lockheed P00001 notice).
        const isOriginal = (a: AnnouncedAward) => (replaced
          ? a.contract_numbers.some((n) => compact(n) === compact(replaced))
          : a.action !== 'modification' && sameMoney(amountOf(a), c.amount_usd) && a.contractors.some((f) => f.name.toLowerCase().includes(firm.toLowerCase())));
        let original: AnnouncedAward[] = [];
        if (replaced) {
          // By number, never a full-day scan: a busy day exceeds the search's 50-row page and truncates (Trap T2).
          const byNumber = await source.byContractNumbers(contractNumberCandidates(replaced), 25);
          const named = collapseReposts(byNumber.filter((r) => r.parse_status !== 'unparsed').map(toAnnouncedAward)).filter(isOriginal);
          // Retrieval is by number; acceptance still honours what the notice states (its date and its firm), so a reused
          // number never pulls in another firm's announcement (Codex P2).
          original = named.filter((a) => (!c.original_announcement_date || onOriginalDate(a)) && byFirm(a));
        } else if (c.original_announcement_date && firm.length >= 3) {
          original = (await source.search({ date_from: c.original_announcement_date, date_to: c.original_announcement_date, contractor: firm }, 50))
            .filter((r) => r.parse_status !== 'unparsed').map(toAnnouncedAward).filter(isOriginal);
        }
        const resolvedUnderCorrected = (o: AnnouncedAward) => o.action !== 'modification'
          && announcedMatches(awards, c.correct_contract_number!).some((a) => a.action !== 'modification');
        if (original.length === 1 && !resolvedUnderCorrected(original[0])) {
          const o = original[0];
          const corrected: AnnouncedAward = {
            ...o, contract_number: c.correct_contract_number,
            contract_numbers: [c.correct_contract_number, ...o.contract_numbers.filter((n) => n !== c.correct_contract_number)],
          };
          awards.push(corrected);
          targets = [corrected];
        }
      }
      // A notice that names the number it replaces never falls back to date and firm: if that action is not on file, the
      // notice is disclosed as unmatched rather than given to a sibling under the same parent (Codex P2).
      if (!targets.length && !c.replaced_contract_number) {
        // The stated amount is the NEW amount and no number was replaced: identify the corrected action by the original
        // announcement date, the firm and the contract number. Never fall back to every action on the contract (a
        // separate modification is not corrected by a notice about the base award).
        targets = awards.filter((a) => onOriginalDate(a) && byFirm(a) && isNamed(a));
      }
      if (targets.length) {
        for (const a of targets) {
          a.corrections = [...(a.corrections ?? []), note];
          // A number correction renames the action it names, whichever number the caller looked up (Codex P2): the
          // replaced number is kept as superseded, never presented as current.
          const fix = c.correct_contract_number;
          const old = c.replaced_contract_number;
          if (fix && old && compact(fix) !== compact(old) && a.contract_numbers.some((n) => compact(n) === compact(old))) {
            a.contract_number = compact(a.contract_number ?? '') === compact(old) || !a.contract_number ? fix : a.contract_number;
            a.contract_numbers = [...new Set([fix, ...a.contract_numbers.filter((n) => compact(n) !== compact(old))])];
            a.superseded_contract_numbers = [...new Set([...(a.superseded_contract_numbers ?? []), old])];
          }
        }
      } else unmatched.push(note);
    }
    // A correction is a published notice even when no award or modification for it is on file: keep it (Codex P2).
    return awards.length || unmatched.length
      ? { state: 'found', awards, ...(unmatched.length ? { unmatched_corrections: unmatched } : {}) }
      : { state: 'none_found' };
  } catch (err) {
    return { state: 'unavailable', reason: reasonOf(err) };
  }
}

/**
 * The announced award for `piid`, in this order, newest first within a tier:
 *   1. a base award row (action 'award', not multiple-award) whose own number is `piid`;
 *   2. a multiple-award IDIQ award row that lists `piid` among its awarded numbers;
 *   3. an order row, only when `piid` is that order's OWN number (type F). An order that merely references `piid` as its
 *      parent vehicle, or that states no order number of its own ("delivery order (0035) to contract FA8106-10-D-0001"),
 *      never matches.
 * A modification never matches. Nothing else is promoted: orders and modifications on `piid` are related actions.
 */
export function bestAnnouncedMatch(awards: AnnouncedAward[], piid: string): AnnouncedAward | null {
  return announcedMatches(awards, piid)[0] ?? null;
}

/**
 * Every announced award in the winning tier of bestAnnouncedMatch. More than one means different DoD paragraphs claim
 * the same contract number (after reposts are collapsed): callers must surface all of them and say the number is shared,
 * never pick one silently.
 */
export function announcedMatches(awards: AnnouncedAward[], piid: string): AnnouncedAward[] {
  const want = new Set(contractNumberCandidates(piid).map(compact));
  const wants = (n: string | null | undefined) => !!n && want.has(compact(n));
  // A number DoD corrected away still identifies its award: the award is returned under its corrected number.
  const base = awards.filter((a) => a.action === 'award' && !a.multiple_award && (wants(a.contract_number) || (a.superseded_contract_numbers ?? []).some(wants)));
  if (base.length) return base;
  const superseded = (a: AnnouncedAward) => a.superseded_contract_numbers ?? [];
  const multi = awards.filter((a) => a.action === 'award' && a.multiple_award && (wants(a.contract_number) || a.contract_numbers.some(wants) || superseded(a).some(wants)));
  if (multi.length) return multi;
  // An order matches by its OWN number, current or superseded by a correction; a parent-vehicle number never does (Codex P2).
  return awards.filter((a) => orderOwnNumbers(a.action, [...a.contract_numbers, ...superseded(a)]).some(wants));
}

/** What every surface says when one contract number is claimed by more than one announced award. */
export const SHARED_CONTRACT_NUMBER_NOTE =
  'More than one DoD announcement names this contract number with a different award (different amount, firm or work location). All are shown; none is picked as the award.';

/** How every surface labels an announced award (app award drawer, MCP get_award_detail). */
export const ANNOUNCED_NOT_PUBLISHED_LABEL = 'Announced by DoD; not yet in the federal award record';
/** The single-award read is a partial copy: a miss there does not show the government has not published the award. */
export const ANNOUNCED_NOT_IN_COPY_LABEL = 'Announced by DoD; not in our copy of the award record';

/**
 * What a contract-number lookup means when the federal award record (USAspending) has nothing: the ONE decision shared by
 * the MCP get_award_detail tool and the app's /api/app/award-detail (rule 9).
 *   - announced: the best announced award row (bestAnnouncedMatch); a modification is never promoted to the award.
 *   - related: the other announced actions (orders, modifications) referencing this contract. Each amount is that action's.
 *   - result_state: results = an announced award; partial = only related actions; unavailable = the check could not run.
 *     Undefined only when the check ran and found nothing (a verified zero for this source).
 */
export interface AnnouncedResolution {
  check: 'found' | 'none_found' | 'unavailable';
  announced: AnnouncedAward | null;
  related: AnnouncedAward[];
  result_state?: 'results' | 'partial' | 'unavailable';
  incomplete_reason?: string;
  /** Set when check is unavailable. */
  unavailable_reason?: string;
  /** Set when more than one different announced award claims this contract number; `announced` is then null. */
  shared?: AnnouncedAward[];
  /** DoD CORRECTION notices for this contract that could not be tied to one returned action (disclosed, not attached). */
  unmatched_corrections?: AnnouncedCorrection[];
}

export async function resolveAnnouncedForContract(source: DodAwardsSource | null, piid: string): Promise<AnnouncedResolution> {
  const found = await lookupAnnouncedByContractNumber(source, piid);
  const r = resolveFound(found, piid);
  if (found.state !== 'found' || !found.unmatched_corrections?.length) return r;
  const withNotes: AnnouncedResolution = { ...r, unmatched_corrections: found.unmatched_corrections };
  // Only a correction notice is on file: a partial result (never "nothing announced"), so every surface shows it.
  if (!r.announced && !r.related.length && !r.shared?.length) {
    withNotes.result_state = 'partial';
    withNotes.incomplete_reason = 'No announced award or action for this contract number is on file; only a DoD correction notice referring to it was found.';
  }
  return withNotes;
}

function resolveFound(found: AnnouncedLookup, piid: string): AnnouncedResolution {
  if (found.state === 'unavailable') {
    return {
      check: 'unavailable', announced: null, related: [], result_state: 'unavailable', unavailable_reason: found.reason,
      incomplete_reason: 'No award record was found, but the announced Defense awards could not be checked.',
    };
  }
  if (found.state === 'none_found') return { check: 'none_found', announced: null, related: [] };
  const matches = announcedMatches(found.awards, piid).filter((a) => a.action !== 'modification');
  if (matches.length > 1) {
    return {
      check: 'found', announced: null, shared: matches, related: found.awards.filter((a) => !matches.includes(a)),
      result_state: 'partial', incomplete_reason: SHARED_CONTRACT_NUMBER_NOTE,
    };
  }
  const announced = matches[0] ?? null;
  const related = found.awards.filter((a) => a !== announced);
  if (announced) return { check: 'found', announced, related, result_state: 'results' };
  if (related.length) {
    return {
      check: 'found', announced: null, related, result_state: 'partial',
      incomplete_reason: 'No award record or announced award for this contract number; only announced modifications or orders referencing it were found.',
    };
  }
  return { check: 'found', announced: null, related: [] };
}

const lower = (s: string | null | undefined) => String(s ?? '').toLowerCase();

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A whole state name in free text: "Virginia" does not match "West Virginia", "Washington" does not match "Washington, D.C.". */
export function mentionsState(text: string | null | undefined, stateName: string): boolean {
  const name = stateName.trim();
  if (!text || !name) return false;
  if (/^district\s+of\s+columbia$/i.test(name)) {
    return /(?<![a-z])(?:district\s+of\s+columbia|d\.\s?c\.|washington(?:\s*,\s*|\s+)d\.?\s?c\.?|washington\s+navy\s+yard)(?![a-z])/i.test(text);
  }
  const west = /^virginia$/i.test(name) ? '(?<!west\\s+)' : '';
  const notDc = /^washington$/i.test(name) ? '(?!\\s*,?\\s*(?:d\\.?\\s?c\\.?|district\\s+of\\s+columbia)(?![a-z])|\\s+navy\\s+yard(?![a-z]))' : '';
  return new RegExp(`${west}(?<![a-z])${escapeRe(name).replace(/\s+/g, '\\s+')}(?![a-z])${notDc}`, 'i').test(text);
}

type ExactResult = 'pass' | 'fail' | 'location_unknown' | 'modification';

/** Filters a SQL/PostgREST prefilter cannot express exactly; applied the same way on every source. */
function passesExact(a: AnnouncedAward, f: AnnouncedSearchFilters): ExactResult {
  const r = passesFilters(a, f);
  // Checked last, so `modifications_excluded` counts only modifications that matched every other filter.
  return r === 'pass' && f.exclude_modifications && a.action === 'modification' ? 'modification' : r;
}

function passesFilters(a: AnnouncedAward, f: AnnouncedSearchFilters): ExactResult {
  if (f.contractor && !a.contractors.some((c) => lower(c.name).includes(lower(f.contractor)))) return 'fail';
  if (f.piid_prefix) {
    const p = compact(f.piid_prefix);
    if (!a.contract_numbers.some((n) => compact(n).startsWith(p))) return 'fail';
  }
  if (f.state_name) {
    const scope = f.state_scope ?? 'pop';
    const firmLocations = a.contractors.map((c) => c.location).filter((l): l is string => !!l);
    const checkWork = scope !== 'recipient';
    const checkFirm = scope !== 'pop';
    if (checkWork && mentionsState(a.work_locations, f.state_name)) return 'pass';
    if (checkFirm && firmLocations.some((l) => mentionsState(l, f.state_name!))) return 'pass';
    // The field the scope asks about is not stated: unknown, never counted as "not in this state".
    const firmKnown = a.contractors.length > 0 && firmLocations.length === a.contractors.length;
    const known = (!checkWork || !!a.work_locations?.trim()) && (!checkFirm || firmKnown);
    return known ? 'fail' : 'location_unknown';
  }
  return 'pass';
}

/** Recognised award rows matching the filters, newest first, at most `limit` (default 25, max 50). */
export async function searchAnnouncedAwards(source: DodAwardsSource | null, filters: AnnouncedSearchFilters): Promise<AnnouncedLookup> {
  if (!source) return { state: 'unavailable', reason: 'not_configured' };
  const limit = boundLimit(filters.limit, 25);
  const postFilter = !!(filters.contractor || filters.state_name || filters.piid_prefix || filters.exclude_modifications);
  const fetchLimit = postFilter ? Math.min(limit * 8, 400) : limit;
  try {
    const rows = await source.search({ ...filters, limit }, fetchLimit);
    let locationUnknown = 0;
    let modificationsExcluded = 0;
    const matching = rows.filter((r) => r.parse_status !== 'unparsed').map(toAnnouncedAward).filter((a) => {
      const r = passesExact(a, filters);
      if (r === 'location_unknown') locationUnknown += 1;
      if (r === 'modification') modificationsExcluded += 1;
      return r === 'pass';
    });
    const awards = matching.slice(0, limit);
    // Incomplete when matching rows may exist that are not shown: the post-filtered fetch hit its cap (rows beyond it
    // were never read), or matching rows were cut by `limit`.
    const incomplete = (postFilter && rows.length >= fetchLimit) || matching.length > awards.length;
    const extra = {
      ...(locationUnknown ? { location_unknown: locationUnknown } : {}),
      ...(modificationsExcluded ? { modifications_excluded: modificationsExcluded } : {}),
      ...(incomplete ? { complete: false as const } : {}),
    };
    return awards.length ? { state: 'found', awards, ...extra } : { state: 'none_found', ...extra };
  } catch (err) {
    return { state: 'unavailable', reason: reasonOf(err) };
  }
}

/** LIKE-safe substring: wildcards and PostgREST separators removed. */
export const likeSafe = (s: string) => s.replace(/[%_\\*,()"]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Supabase (PostgREST) source: production. Read-only. With `signal`, every query is cancelled when it aborts, so a
 * time-boxed caller does not leave its queries running in the background (and a query started after the abort fails).
 */
export function supabaseDodAwardsSource(client: SupabaseClient, opts: { signal?: AbortSignal } = {}): DodAwardsSource {
  const select = `${COLUMNS.join(',')},dod_contract_announcements!inner(announcement_date,status)`;
  const base = () => {
    const q = client.from('dod_contract_awards').select(select).eq('dod_contract_announcements.status', 'accepted');
    return opts.signal ? q.abortSignal(opts.signal) : q;
  };
  const finish = async (q: ReturnType<typeof base>, limit: number): Promise<DodAwardDbRow[]> => {
    const { data, error } = await q
      .order('announcement_date', { ascending: false, nullsFirst: false })
      .order('announcement_id', { ascending: true })
      .order('ordinal', { ascending: true })
      .limit(limit);
    if (error) throw new Error(`${error.code ?? ''} ${error.message}`.trim());
    return ((data ?? []) as unknown as Array<DodAwardDbRow & { dod_contract_announcements?: { announcement_date?: string | null } | null }>)
      .map(({ dod_contract_announcements: ann, ...r }) => ({ ...r, announcement_date: r.announcement_date ?? ann?.announcement_date ?? null }));
  };
  return {
    byContractNumbers: (candidates, limit) => finish(base().neq('parse_status', 'unparsed').overlaps('contract_numbers', candidates), limit),
    byText: (patterns, limit) => {
      const safe = patterns.map(likeSafe).filter((p) => p.length >= 8);
      if (!safe.length) return Promise.resolve([]);
      return finish(base().or(safe.map((p) => `raw_text.ilike.*${p}*`).join(',')), limit);
    },
    search(f, fetchLimit) {
      let q = base().neq('parse_status', 'unparsed');
      if (f.date_from) q = q.gte('announcement_date', f.date_from);
      if (f.date_to) q = q.lte('announcement_date', f.date_to);
      if (typeof f.min_amount === 'number') q = q.gte('amount_usd', f.min_amount);
      // Patterns are this module's own constants ('%AIR FORCE%'): PostgREST spells the wildcard '*'.
      if (f.component_patterns?.length) q = q.or(f.component_patterns.map((p) => `component.ilike."${p.replace(/%/g, '*').replace(/"/g, '')}"`).join(','));
      // Contractor names appear in the award text; the exact contractor match runs after the fetch.
      for (const t of [f.keyword, f.contractor]) if (t && likeSafe(t)) q = q.ilike('raw_text', `%${likeSafe(t)}%`);
      return finish(q, fetchLimit);
    },
  };
}

/** SQL source over any `query(sql, params)` client (PGlite in tests, node-postgres in scripts). Read-only. */
export function sqlDodAwardsSource(db: { query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }> }): DodAwardsSource {
  const cols = COLUMNS.filter((c) => c !== 'announcement_date').map((c) => `w.${c}`).join(', ');
  const head = `SELECT ${cols}, COALESCE(w.announcement_date, a.announcement_date) AS announcement_date
    FROM public.dod_contract_awards w JOIN public.dod_contract_announcements a ON a.id = w.announcement_id
    WHERE a.status = 'accepted'`;
  const order = 'ORDER BY COALESCE(w.announcement_date, a.announcement_date) DESC NULLS LAST, w.announcement_id, w.ordinal';
  return {
    async byContractNumbers(candidates, limit) {
      return (await db.query<DodAwardDbRow>(`${head} AND w.parse_status <> 'unparsed' AND w.contract_numbers && $1::text[] ${order} LIMIT $2`, [candidates, limit])).rows;
    },
    async byText(patterns, limit) {
      const like = patterns.map(likeSafe).filter((p) => p.length >= 8).map((p) => `%${p}%`);
      if (!like.length) return [];
      return (await db.query<DodAwardDbRow>(`${head} AND w.raw_text ILIKE ANY($1::text[]) ${order} LIMIT $2`, [like, limit])).rows;
    },
    async search(f, fetchLimit) {
      const sql = `${head} AND w.parse_status <> 'unparsed'
        AND ($1::date IS NULL OR COALESCE(w.announcement_date, a.announcement_date) >= $1::date)
        AND ($2::date IS NULL OR COALESCE(w.announcement_date, a.announcement_date) <= $2::date)
        AND ($3::numeric IS NULL OR w.amount_usd >= $3::numeric)
        AND ($4::text[] IS NULL OR w.component ILIKE ANY($4::text[]))
        AND ($5::text IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(w.contractors) c WHERE c->>'name' ILIKE $5))
        AND ($6::text IS NULL OR w.raw_text ILIKE $6)
        ${order} LIMIT $7`;
      const like = (s?: string | null) => (s && likeSafe(s) ? `%${likeSafe(s)}%` : null);
      return (await db.query<DodAwardDbRow>(sql, [
        f.date_from || null, f.date_to || null, typeof f.min_amount === 'number' ? f.min_amount : null,
        f.component_patterns?.length ? f.component_patterns : null, like(f.contractor), like(f.keyword), fetchLimit,
      ])).rows;
    },
  };
}

/**
 * The production source, or null when the database is not configured (the lookup then reports `unavailable`). Pass the
 * time box's `signal` so its queries are cancelled when the box runs out.
 */
export function defaultDodAwardsSource(opts: { signal?: AbortSignal } = {}): DodAwardsSource | null {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return supabaseDodAwardsSource(getReadClient(), opts);
}

const GENERIC_DOD = /^(?:the\s+)?(?:u\.?s\.?\s+)?(?:department\s+of\s+(?:defense|war)|dep(?:artmen)?t\.?\s+of\s+(?:defense|war)|dod|dow|defense|war\s+department|pentagon|military|armed\s+forces|office\s+of\s+the\s+secretary\s+of\s+defense|osd)$/i;

const COMPONENT_RULES: Array<[RegExp, string[]]> = [
  [/\b(?:dla|defense logistics)\b/i, ['%LOGIS%']],
  [/\b(?:navy|naval|marine corps|usmc|navsea|navair|navsup|navfac|navwar|spawar|military sealift)\b/i, ['%NAVY%', '%MARINE CORPS%']],
  [/\b(?:army|usace|corps of engineers)\b/i, ['%ARMY%']],
  [/\b(?:space force|space development)\b/i, ['%SPACE%']],
  [/\b(?:air force|usaf|afrl|afcec)\b/i, ['%AIR FORCE%']],
  [/\b(?:missile defense|MDA)\b/, ['%MISSILE DEFENSE%']],
  [/\bdarpa\b|advanced research projects/i, ['%ADVANCED RESEARCH%']],
  [/\bdha\b|defense health/i, ['%DEFENSE HEALTH%']],
  [/\bsocom\b|special operations/i, ['%SPECIAL OPERATIONS%']],
  [/\btranscom\b|transportation command/i, ['%TRANSPORTATION COMMAND%', '%TRANSCOM%']],
  [/\bwhs\b|washington headquarters/i, ['%WASHINGTON HEADQUARTER%']],
  [/\bdisa\b|defense information systems/i, ['%INFORMATION SYSTEMS%']],
  [/\bdfas\b|finance and accounting/i, ['%FINANCE AND ACCOUNTING%']],
  [/\bdtra\b|threat reduction/i, ['%THREAT REDUCTION%']],
  [/\bdcsa\b|counterintelligence/i, ['%COUNTERINTELLIGENCE%']],
  [/\bdia\b|defense intelligence/i, ['%DEFENSE INTELLIGENCE%']],
  [/\bdeca\b|commissary/i, ['%COMMISSARY%']],
  [/\bdodea\b|education activity/i, ['%EDUCATION ACTIVITY%']],
  [/\bdcma\b|contract management agency/i, ['%CONTRACT MANAGEMENT%']],
];

/**
 * Which award components an agency phrase covers: `all` for the whole Department (or no agency), a list of ILIKE
 * patterns for a component, or `unmapped` for a Defense name this lookup cannot place (the caller then does not check,
 * rather than showing the whole Department as that agency's awards).
 */
export function componentPatternsForAgency(agency: string | null | undefined): { kind: 'all' } | { kind: 'patterns'; patterns: string[] } | { kind: 'unmapped' } {
  const a = String(agency ?? '').trim();
  if (!a || GENERIC_DOD.test(a)) return { kind: 'all' };
  for (const [re, patterns] of COMPONENT_RULES) if (re.test(a)) return { kind: 'patterns', patterns };
  return { kind: 'unmapped' };
}
