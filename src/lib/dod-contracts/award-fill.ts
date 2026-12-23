/**
 * The DoD contract announcement, beside an award that IS in the federal award record (USAspending). ONE decision shared
 * by the MCP get_award_detail tool and the app's /api/app/award-detail drawer (rule 9). Read-time display only: nothing
 * is written back.
 *
 * Eric's rules (2026-12-13):
 *   1. Fill only fields that are EMPTY in the award record; never overwrite a value the official record has.
 *   2. Every announced value carries its source: "from DoD announcement, <first-post date>".
 *   3. Fields: plain-language description, work location, completion date, every firm on a multiple award. NEVER amounts.
 *   4. Where both exist, the official value comes first and the announcement's is shown beside it, labelled.
 * The full announcement paragraph is attached whenever the contract number matches, even when nothing is empty. When
 * more than one different announced award claims the number, nothing is filled and all of them are shown.
 */
import {
  ANNOUNCED_SOURCE_TAG,
  SHARED_CONTRACT_NUMBER_NOTE,
  announcedMatches,
  compact,
  lookupAnnouncedByContractNumber,
  orderParentNumbers,
  type AnnouncedAward,
  type AnnouncedCorrection,
  type DodAwardsSource,
} from './lookup';

/** The award-record fields this module reads (a subset of usaspending AwardDetail; everything optional). */
export interface OfficialAwardFields {
  awardId?: string | null;
  description?: string | null;
  recipientName?: string | null;
  recipientMasked?: boolean;
  popCity?: string | null;
  popState?: string | null;
  popCountry?: string | null;
  popEnd?: string | null;
  popPotentialEnd?: string | null;
  awardingAgency?: string | null;
  /** Offers received, as the record reports them (null = not reported). */
  competition?: { offers_received?: number | null } | null;
  /** 'mindy_warehouse' = the weekly copy, which holds no offer counts: the record's own count is unknown, not empty. */
  dataSource?: string;
  /** The parent vehicle (IDV) this award was placed under, when the record names one. */
  parentIdvPiid?: string | null;
}

export type FillField = 'description' | 'work_location' | 'work_location_statement' | 'completion_date' | 'firms' | 'offers';

export interface AnnouncementField {
  field: FillField;
  /** The award record's value, exactly as reported. Null when the record leaves it empty. */
  official: string | null;
  /** The announcement's value. */
  announced: string;
  /** True only when the record is empty and the announced value fills the gap. Never true when `official` is set. */
  filled: boolean;
  /** "from DoD announcement, 2026-09-28" (the first post). */
  source: string;
  /** Both sides state a value and they disagree: `note` says so plainly ("official record: 1 offer; DoD announcement: 7 bids"). */
  conflict?: boolean;
  note?: string;
}

export interface AwardAnnouncement {
  /** not_applicable: the record is not a Department of Defense award (no announcement is looked up). */
  check: 'found' | 'none_found' | 'unavailable' | 'not_applicable';
  /** The announced award matching this contract (first-post date). Null when none matches or the number is shared. */
  matched: AnnouncedAward | null;
  /** Per-field: official first, announced beside it; `filled` marks a gap the announcement fills. Never an amount. */
  fields: AnnouncementField[];
  /** Other announced actions on this contract (orders, modifications), each with its own paragraph. */
  related: AnnouncedAward[];
  /** More than one different announced award claims this number: all are listed here and nothing is filled. */
  shared?: AnnouncedAward[];
  /** DoD CORRECTION notices for this contract that could not be tied to one action: disclosed, never attached to all. */
  unmatched_corrections?: AnnouncedCorrection[];
  note?: string;
  source: typeof ANNOUNCED_SOURCE_TAG;
}

const blank = (v: string | null | undefined) => !String(v ?? '').trim();

/** "from DoD announcement, 2026-09-28" — or without a date when the announcement has none. */
export const announcementSourceLabel = (a: Pick<AnnouncedAward, 'announcement_date'>) =>
  a.announcement_date ? `from DoD announcement, ${a.announcement_date}` : 'from DoD announcement';

/** Whether an award record is a Department of Defense award (the only ones DoD announces). */
export const isDefenseAward = (award: OfficialAwardFields) => /\b(?:department\s+of\s+(?:defense|the\s+army|the\s+navy|the\s+air\s+force|war)|defense)\b/i.test(award.awardingAgency ?? '');

/** The record's place of performance as one string, or null when it reports none. */
const officialLocation = (a: OfficialAwardFields) => {
  const parts = [a.popCity, a.popState].map((p) => String(p ?? '').trim()).filter(Boolean);
  const country = String(a.popCountry ?? '').trim();
  if (country && !/^(?:usa|united states(?: of america)?)$/i.test(country)) parts.push(country);
  return parts.length ? parts.join(', ') : null;
};

/**
 * The plain-language purpose of the award from its paragraph ("... firm-fixed-price contract for barracks renovation." ->
 * "barracks renovation"). The paragraph also states amounts, so it is never used whole as a description fill (rule 3):
 * a purpose clause that carries a dollar figure is rejected (null), and the full paragraph stays attached as `matched`.
 */
export function plainDescription(paragraph: string | null | undefined): string | null {
  const text = String(paragraph ?? '').replace(/\s+/g, ' ').trim();
  const verb = text.search(/\b(?:awarded|been awarded|is awarded|was awarded|received)\b/i);
  const tail = verb >= 0 ? text.slice(verb) : text;
  const m = tail.match(/\b(?:for|to provide|to procure|to support)\s+(.+?)(?:\.\s|\.$|$)/i);
  const out = m ? m[1].trim().replace(/[\s,;:]+$/, '') : '';
  if (!out || /\$\s?\d|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/.test(out)) return null;
  return out;
}

/**
 * What the announcement says INSTEAD of a work location ("Work locations and funding will be determined with each
 * order"). It is a stated fact, shown beside the record as a statement: it never fills or replaces a location.
 */
export function workLocationStatement(paragraph: string | null | undefined): string | null {
  const text = String(paragraph ?? '').replace(/\s+/g, ' ');
  if (/\bwork\s+locations?\b[^.]{0,60}\bwill\s+be\s+determined\s+with\s+each\s+(?:order|task\s+order|delivery\s+order)/i.test(text)) return 'determined with each order';
  return null;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The per-field comparison of one announced award against the record (rules 1-4). Amounts are never compared or filled. */
export function announcementFields(award: OfficialAwardFields, a: AnnouncedAward): AnnouncementField[] {
  const source = announcementSourceLabel(a);
  const out: AnnouncementField[] = [];
  const add = (field: FillField, official: string | null | undefined, announced: string | null | undefined) => {
    if (blank(announced)) return;
    const off = blank(official) ? null : String(official).trim();
    out.push({ field, official: off, announced: String(announced).trim(), filled: off === null, source });
  };
  add('description', award.description, plainDescription(a.description));
  add('work_location', officialLocation(award), a.work_locations);
  if (!a.work_locations) {
    const statement = workLocationStatement(a.description);
    if (statement) out.push({ field: 'work_location_statement', official: officialLocation(award), announced: statement, filled: false, source });
  }
  add('completion_date', award.popPotentialEnd || award.popEnd || null, a.completion_date);
  if (a.offers_received != null) {
    // Offers are a count, not an amount (rule 3 allows them). The record's count stays first; a disagreement is said plainly.
    const word = /\bbids?\b/i.test(a.description) ? 'bid' : /\bproposals?\b/i.test(a.description) ? 'proposal' : 'offer';
    const off = award.competition?.offers_received;
    const announcedText = plural(a.offers_received, word);
    const field: AnnouncementField = { field: 'offers', official: off == null ? null : plural(off, 'offer'), announced: announcedText, filled: off == null && award.dataSource !== 'mindy_warehouse', source };
    if (off == null && award.dataSource === 'mindy_warehouse') field.note = "official record: not available right now (Mindy's weekly copy has no offer counts)";
    if (off != null && off !== a.offers_received) { field.conflict = true; field.note = `official record: ${plural(off, 'offer')}; DoD announcement: ${announcedText}`; }
    out.push(field);
  }
  if (a.multiple_award && a.contractors.length > 1) {
    // Every firm on a multiple award; the record names one recipient. A placeholder recipient is still a recorded value.
    add('firms', award.recipientName, a.contractors.map((c) => c.name).join('; '));
  }
  return out;
}

const NAME_NOISE = /\b(?:the|inc|incorporated|llc|l\s*l\s*c|corp|corporation|co|company|ltd|limited|lp|llp|plc|pc)\b/g;
const firmKey = (name: string | null | undefined) =>
  String(name ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(NAME_NOISE, ' ').replace(/\s+/g, ' ').trim();

/** Why an announcement that names this contract number is NOT this award, or null when nothing contradicts it. */
export function identityMismatch(award: OfficialAwardFields, a: AnnouncedAward, number: string): string | null {
  // Parent vehicle: an order announcement that names its parent contract must name THIS award's parent.
  // Only numbers the announcement names as the order's PARENT count; its own order number (current, or one a correction
  // superseded) is never a parent (Codex P2).
  const parent = award.parentIdvPiid ? compact(award.parentIdvPiid) : '';
  const parents = orderParentNumbers(a);
  if (parent && parents.length && !parents.some((n) => compact(n) === parent)) {
    return `The DoD announcement for ${number} is under a different parent contract (${parents.join(', ')}), not this award's ${award.parentIdvPiid}.`;
  }
  // Recipient: when the record names a real recipient and the announcement names firms, one must be the same firm.
  const recipient = award.recipientMasked ? '' : firmKey(award.recipientName);
  const firms = a.contractors.map((c) => firmKey(c.name)).filter(Boolean);
  if (recipient && firms.length && !firms.some((f) => f === recipient || f.includes(recipient) || recipient.includes(f))) {
    return `The DoD announcement for ${number} names ${a.contractors.map((c) => c.name).join('; ')}, not this award's recipient (${award.recipientName}).`;
  }
  return null;
}

/** The announcement block for an award that is in the record. Never throws: a failed check is `unavailable`. */
export async function announcementForAward(source: DodAwardsSource | null, award: OfficialAwardFields, piid: string | null | undefined): Promise<AwardAnnouncement> {
  const none = (check: AwardAnnouncement['check'], note?: string): AwardAnnouncement =>
    ({ check, matched: null, fields: [], related: [], source: ANNOUNCED_SOURCE_TAG, ...(note ? { note } : {}) });
  const number = String(piid || award.awardId || '').trim();
  if (!number || !isDefenseAward(award)) return none('not_applicable');
  const found = await lookupAnnouncedByContractNumber(source, number);
  if (found.state === 'unavailable') return none('unavailable', 'The DoD contract announcements could not be checked right now.');
  if (found.state === 'none_found') return none('none_found');
  const all = announcedMatches(found.awards, number).filter((a) => a.action !== 'modification');
  // Several announcements under one reused number: when exactly one is consistent with THIS record (its parent
  // vehicle, its recipient), that one is this award's and the others are not. Otherwise all are shown, none picked.
  const consistent = all.length > 1 ? all.filter((a) => !identityMismatch(award, a, number)) : all;
  const matches = consistent.length === 1 ? consistent : all;
  const unmatched = found.unmatched_corrections?.length ? { unmatched_corrections: found.unmatched_corrections } : {};
  if (matches.length > 1) {
    return { check: 'found', matched: null, fields: [], shared: matches, related: found.awards.filter((a) => !matches.includes(a)), note: SHARED_CONTRACT_NUMBER_NOTE, source: ANNOUNCED_SOURCE_TAG, ...unmatched };
  }
  const candidate = matches[0] ?? null;
  // A reused number (a task-order PIID under more than one vehicle) can name another firm's award: fill only from an
  // announcement that is this award; otherwise disclose it with the reason and fill nothing (Codex P2).
  const mismatch = candidate ? identityMismatch(award, candidate, number) : null;
  const matched = mismatch ? null : candidate;
  return {
    check: 'found',
    matched,
    ...(mismatch ? { note: `${mismatch} Shown for reference; nothing from it is used to fill this record.` } : {}),
    fields: matched ? announcementFields(award, matched) : [],
    related: found.awards.filter((a) => a !== matched),
    source: ANNOUNCED_SOURCE_TAG,
    ...unmatched,
  };
}
