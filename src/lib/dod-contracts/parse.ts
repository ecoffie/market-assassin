/**
 * Parse the Department of War (formerly Defense) daily contract announcement — the "Contracts for <date>" release
 * of awards valued at $7.5 million or more — into one row per award paragraph.
 *
 * The announcement is an independent record of the same awards USAspending reports, written by the buying
 * command on the day of award: contractor, location, amount, contract number, completion date, how it was
 * competed and how many offers came in. Mindy uses it to CHECK USAspending, so the parser is strict:
 *
 *   - every paragraph is kept with its raw text, so any parsed field can be checked against the source;
 *   - a field the paragraph does not state is null, never a default (unknown is never zero);
 *   - parse_status says how much was found: 'parsed' (contractor + amount + contract number), 'partial'
 *     (some of those missing), or 'unparsed' (not an award paragraph we recognise). Callers count, never drop;
 *   - multiple-award paragraphs ("The following companies...", or names joined with ";") keep every named
 *     contractor in `contractors`, so a shared ceiling is never credited to one firm.
 *
 * PARSER_VERSION changes whenever a rule changes, and is stored on every row, so rows can be re-parsed.
 */

export const PARSER_VERSION = 'dod-announcement-v1.1';

export interface Contractor {
  name: string;
  /** DoD marks small businesses with an asterisk after the name. */
  small_business: boolean;
  location: string | null;
}

export interface AwardParagraph {
  /** The section heading the paragraph sits under, e.g. "ARMY", "DEFENSE LOGISTICS AGENCY". */
  component: string | null;
  /** 0-based position within the announcement, stable for re-parsing. */
  ordinal: number;
  raw_text: string;
  parse_status: 'parsed' | 'partial' | 'unparsed';
  contractors: Contractor[];
  multiple_award: boolean;
  /** The first dollar figure in the paragraph: the award's stated value (or ceiling). */
  amount_usd: number | null;
  /** 'modification' when the paragraph says the award modifies an existing contract. */
  action: 'modification' | 'order' | 'award' | null;
  /** Every PIID-shaped token, in order. The last one in "(...)" before the end is usually the awarded number. */
  contract_numbers: string[];
  /** The number in the closing parenthesis ("is the contracting activity (N00019-26-C-0001)"), if any. */
  primary_contract_number: string | null;
  modification_number: string | null;
  work_locations: string | null;
  completion_date: string | null;
  contracting_activity: string | null;
  /** true: competitively procured; false: not competitively procured / sole source; null: not stated. */
  competed: boolean | null;
  offers_received: number | null;
  obligated_at_award_usd: number | null;
}

export interface Announcement {
  /** The date in the title ("Contracts for Dec. 4, 2026"), ISO, or null if not found. */
  announcement_date: string | null;
  paragraphs: AwardParagraph[];
  counts: { total: number; parsed: number; partial: number; unparsed: number };
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

/** Days in a calendar month (Gregorian leap years: 2000 and 2020 leap, 2100 not). */
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * "Dec. 4, 2026" / "December 4, 2026" / "Sept. 30, 2031" -> "2026-12-04". A date that is not on the calendar
 * ("Feb. 29, 2018", "April 31, 2017") is null (unknown), never clamped to a nearby real day: Postgres rejects it (22008).
 */
export function parseDate(s: string): string | null {
  const m = s.match(/\b([A-Z][a-z]{2,8})\.?\s+(\d{1,2}),\s+(\d{4})\b/);
  if (!m) return null;
  const mo = MONTHS[m[1].toLowerCase()];
  const d = Number(m[2]);
  const y = Number(m[3]);
  if (!mo || d < 1 || y < 1 || d > daysInMonth(y, mo)) return null;
  return `${m[3]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** "$1,234,567" / "$12.5 million" / "$1.2 billion" -> number. */
export function parseMoney(s: string): number | null {
  const m = s.match(/\$\s?([\d,]+(?:\.\d+)?)(?:\s+(million|billion))?/i);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const mult = m[2]?.toLowerCase() === 'billion' ? 1e9 : m[2]?.toLowerCase() === 'million' ? 1e6 : 1;
  return Math.round(n * mult * 100) / 100;
}

const WORD_NUM: Record<string, number> = {
  no: 0, zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20,
};
const toCount = (w: string): number | null => (/^\d+$/.test(w) ? Number(w) : WORD_NUM[w.toLowerCase()] ?? null);

/**
 * DoD PIIDs: 6-character activity code, 2-digit fiscal year, 1-letter type, 4-character serial, with or without
 * hyphens: W31P4Q-20-C-0002, N0001925C0001, FA8615-26-F-B001, SPE4A6-26-D-0123, HQ0034-25-9-0001. A space in place of
 * the last hyphen ("SPE300-20-D V350", a typo the announcements carry) is read as the hyphen it stands for.
 */
const PIID = /\b([A-Z][A-Z0-9]{5})-?(\d{2})-?([A-Z0-9])(?:-| (?=[A-Z0-9]{4}\b))?([A-Z0-9]{4})\b/g;
/**
 * A DoD solicitation number, not an award: instrument type B (invitation for bids), Q (request for quotations), R (request
 * for proposals) or T (automated request for quotations), DFARS 204.1603. Some paragraphs close with one; it stays in
 * contract_numbers but is never the primary (awarded) number.
 *
 * The id is normalised first (upper case, hyphens and spaces removed), so "N4008519R9148" and "n40085-19-r-9148" match,
 * then read as a 6-character alphanumeric activity code (all-letter DoDAACs like SPMELX, digit-leading GSA codes like
 * 47QTCK), a 2-digit fiscal year, the type letter and a serial of 4 or more characters (W912DY26R00012). Award types
 * (C, D, F, P, A, G, H, ...) never match.
 */
export const isSolicitationNumber = (id: string) => /^[A-Z0-9]{6}\d{2}[BQRT][A-Z0-9]{4,}$/.test(id.toUpperCase().replace(/[\s-]+/g, ''));

/**
 * Any contract number of the federal 6-2-1-4+ shape (office code, fiscal year, instrument type, serial), hyphenated,
 * whatever the office code looks like: "47QTCK24F0001" -> "47QTCK-24-F-0001", "SPMELX16D0009" -> "SPMELX-16-D-0009".
 * `contractNumbers` only extracts DoD activity codes from prose; this covers the shapes it skips, so the archive loader
 * and the lookup spell one contract the same way. Null when the input does not have that shape.
 */
export function hyphenatedContractNumber(s: string): string | null {
  const c = String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  // A contract number always carries a letter; an all-digit run of the same length is an amount or a phone number.
  // FAR 4.1603: the serial is 4 to 8 characters, so two numbers glued together ("47QRAD20D3050-H9224124F0044") are not one.
  const m = /[A-Z]/.test(c) ? /^([A-Z0-9]{6})(\d{2})([A-Z0-9])([A-Z0-9]{4,8})$/.exec(c) : null;
  return m ? `${m[1]}-${m[2]}-${m[3]}-${m[4]}` : null;
}

// Whole tokens only: not inside a longer run ("W912LM-16-D-000122192-1214Hamline", where the archive glued two lines).
const ANY_PIID = /(?<![A-Za-z0-9])(?<![A-Za-z0-9]-)[A-Z0-9]{6}-?\d{2}-?[A-Z0-9]-?[A-Z0-9]{4,8}(?![A-Za-z0-9])/g;

/**
 * The contract numbers in `text` that `contractNumbers` skips, hyphenated: all-letter or digit-leading office codes
 * (SPMELX-16-D-0009, 47QTCK-18-D-0009) and 5- to 8-character serials (FA2291-24-C-B0008, N00019-24-F-50291).
 * Numbers `contractNumbers` already finds are left out, compared without hyphens.
 */
export function otherContractNumbers(text: string): string[] {
  const squash = (x: string) => x.replace(/-/g, '');
  const known = new Set(contractNumbers(text).map(squash));
  const out: string[] = [];
  for (const m of String(text ?? '').matchAll(ANY_PIID)) {
    const id = hyphenatedContractNumber(m[0]);
    if (!id || known.has(squash(id)) || out.includes(id)) continue;
    // Printed without hyphens and with a digit where the instrument letter goes ("N00016724D0016" for N00167-24-D-0016):
    // a source typo with an extra character, which the fixed 6-2-1 split would turn into a number that does not exist.
    // Real non-FAR instruments with a digit there (agreements, other transactions) are printed hyphenated and are kept.
    if (!m[0].includes('-') && /\d/.test(id.split('-')[2])) continue;
    // A long serial carries at most two letters (B0008, WS004, 0001U); "ER16URS" is a number glued to the next firm's name.
    const serial = id.split('-')[3];
    if (serial.length > 4 && (serial.match(/[A-Z]/g) ?? []).length > 2) continue;
    out.push(id);
  }
  return out;
}

export function contractNumbers(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(PIID)) {
    const id = `${m[1]}-${m[2]}-${m[3]}-${m[4]}`;
    // A 6-char code must contain a digit (activity codes do; plain words like "CONTRACT" don't match the shape anyway).
    if (!/\d/.test(m[1])) continue;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * The words that end the contractor head and start the award statement. Multiple-award paragraphs that open with a
 * list of firms ("A, City, State (PIID); B, City, State (PIID); ... have each been awarded ...") use a few more.
 */
const VERB = /\s(?:(?:was|is|has been|have been|were|are|is being|are being|will be|have each been|has each been|are each being|are each|were each|is each|have collectively been)\s+(?:awarded|issued|selected|modified)|(?:received|receives|won|will compete|will share|are sharing)\s)/;

/** "Lockheed Martin Corp.,* Grand Prairie, Texas" -> one contractor. Handles the asterisk on either side of the comma. */
function contractorFrom(chunk: string): Contractor | null {
  // In a list of firms each entry carries its own contract number "(N66604-18-D-C801)" and sometimes its own ", $128,303,724".
  const t = chunk.replace(/\(\s*[A-Z][A-Z0-9]{5}-?\d{2}-?[A-Z0-9]-?[A-Z0-9]{4}[^)]*\)/g, '').replace(/,?\s*\$\s?[\d,]+(?:\.\d+)?(?:\s(?:million|billion))?/g, '')
    .replace(/\s+/g, ' ').replace(/^\s*(?:and\s+)?/, '').trim().replace(/[,;]\s*$/, '');
  if (!t) return null;
  // Name ends at the first comma that is followed by a location (two more comma-separated parts at most).
  const star = /\*/.test(t);
  const clean = t.replace(/\*/g, '');
  const parts = clean.split(/,\s*/).filter(Boolean);
  if (!parts.length) return null;
  // Corporate suffixes after a comma ("Inc.", "LLC", "Corp.", "L.P.") belong to the name.
  let n = 1;
  // "TPMC-WRT, LLC JV" and "Example, A Joint Venture" too.
  while (n < parts.length && /^(?:(?:inc\.?|llc|l\.l\.c\.?|pllc|corp\.?|co\.?|ltd\.?|l\.p\.|lp|llp|l\.l\.p\.|plc|p\.c\.|n\.a\.|s\.a\.|s\.p\.a\.|b\.v\.|n\.v\.|a\.s\.|gmbh|ag|limited|incorporated)(?:\s+(?:jv|joint venture))?|jv|(?:a\s+)?joint venture)$/i.test(parts[n].trim())) n++;
  const name = parts.slice(0, n).join(', ').trim();
  const location = parts.slice(n).join(', ').trim() || null;
  return name ? { name, small_business: star, location } : null;
}

function contractorsFrom(head: string): { list: Contractor[]; multiple: boolean } {
  // "The following companies have been awarded ...: A, City, State; B, City, State; and C, City, State."
  if (/^the following\b/i.test(head)) return { list: [], multiple: true };
  const chunks = head.split(/;\s*/).filter((c) => c.trim());
  const list = chunks.map(contractorFrom).filter((c): c is Contractor => !!c);
  return { list, multiple: list.length > 1 };
}

function listAfterColon(text: string): Contractor[] {
  // Multiple-award lists after a colon: "...: Alpha Inc.,* Reston, Virginia (W52P1J-26-D-0001); Beta LLC, ..."
  const i = text.indexOf(':');
  if (i < 0) return [];
  const tail = text.slice(i + 1).split(/\.\s+(?=[A-Z])/)[0];
  return tail.split(/;\s*/).map((c) => contractorFrom(c.replace(/\([^)]*\)/g, ''))).filter((c): c is Contractor => !!c && c.name.length > 2);
}

/** Sentence ends, skipping the abbreviations announcements use inside names ("U.S. Army", "Washington, D.C.", "Inc."). */
const SENTENCE_END = /(?<!\b(?:U\.S|D\.C|Inc|Co|Corp|Ltd|St|Jr|No|Mt|Ft|[A-Z]))\.\s+(?=[A-Z])/;

/** "... U.S. Army Contracting Command, Redstone Arsenal, Alabama, is the contracting activity (W31P4Q-...)." and
 * the DLA form "The contracting activity is the Defense Logistics Agency Troop Support, Philadelphia, Pennsylvania (SPE...)." */
function contractingActivity(text: string): string | null {
  const a = text.match(/,?\s+(?:is|are)\s+the\s+contracting\s+activit(?:y|ies)\b/i);
  if (a && a.index !== undefined) {
    const sentence = text.slice(0, a.index).split(SENTENCE_END).at(-1)?.trim() ?? '';
    return sentence.replace(/,$/, '').trim() || null;
  }
  const b = text.match(/\bthe\s+contracting\s+activity\s+is\s+(?:the\s+)?(.+?)(?:\s*\([^)]*\))?\s*\.?\s*$/i);
  return b ? b[1].trim() : null;
}

const FULL_DATE = String.raw`([A-Z][a-z]{2,8}\.?\s+\d{1,2},\s*\d{4})`;
const MONTH_YEAR = String.raw`([A-Z][a-z]{2,8})\.?,?\s+(\d{4})\b`;
/** The words in front of the date, in the phrasings the announcements use (sampled over the FY2015-FY2027 archive). */
const COMPLETION_LEADS = [
  // "with an estimated completion date of Sept. 30, 2027" / "The performance completion date is June 3, 2027" /
  // "with an estimated completion of Sept. 16, 2027"
  String.raw`\b(?:estimated\s+|expected\s+|performance\s+)?completion(?:\s+date)?\s+(?:of|is|will\s+be)\s+`,
  // "is expected to be completed by Sept. 30, 2027" / "expected to begin August 2026 and be completed by August 2027" /
  // "is expected to be completed, if all options are exercised, by Sept. 30, 2031" / "expected to be ultimately
  // completed by" / "is expected to complete by September 2016"
  String.raw`\b(?:expected|scheduled|estimated|anticipated)\s+to\s+(?:begin\s+[^.;]{0,30}?\s+and\s+)?(?:be\s+(?:ultimately\s+)?complete(?:d)?|complete)`
    + String.raw`(?:\s*,?\s*if\s+[^.;]{0,50}?exercised\s*,?|\s*,[^,.;]{0,60},)?\s+(?:by\s+|in\s+|on\s+|no\s+later\s+than\s+)?`,
  // "work will be completed by February 2027"
  String.raw`\bwill\s+be\s+completed\s+(?:by\s+|in\s+|on\s+)?`,
];
const COMPLETION_FULL = COMPLETION_LEADS.map((l) => new RegExp(l + FULL_DATE, 'i'));
const COMPLETION_TRAILING = new RegExp(FULL_DATE + String.raw`,?\s+performance\s+completion\s+date`, 'i');
// "with an expected completion date of September 2016" / "with an Oct. 2018 performance completion date"
const COMPLETION_MONTH = [
  ...COMPLETION_LEADS.map((l) => new RegExp(l + MONTH_YEAR, 'i')),
  new RegExp(MONTH_YEAR + String.raw`,?\s+performance\s+completion\s+date`, 'i'),
];

/** Whether the paragraph's stated completion date names a specific day, only a month and year, or is absent. */
export function completionDatePrecision(text: string): 'day' | 'month' | null {
  if (!text) return null;
  for (const re of [...COMPLETION_FULL, COMPLETION_TRAILING]) {
    const m = text.match(re);
    if (m && parseDate(m[1].replace(/,\s*(\d{4})$/, ', $1'))) return 'day';
  }
  for (const re of COMPLETION_MONTH) {
    const m = text.match(re);
    if (m && MONTHS[m[1].toLowerCase()]) return 'month';
  }
  return null;
}

/**
 * The completion date the paragraph states, ISO. A full date wins ("Sept. 30, 2027"; "with a Dec. 13, 2014, performance
 * completion date"). A month and year only ("is expected to be completed by September 2027") is the LAST day of that
 * month: "completed by/in September 2027" means no later than its end. Null when no completion date is stated.
 */
export function completionDate(text: string): string | null {
  for (const re of [...COMPLETION_FULL, COMPLETION_TRAILING]) {
    const m = text.match(re);
    const d = m ? parseDate(m[1].replace(/,\s*(\d{4})$/, ', $1')) : null;
    if (d) return d;
  }
  for (const re of COMPLETION_MONTH) {
    const m = text.match(re);
    const mo = m ? MONTHS[m[1].toLowerCase()] : undefined;
    if (!m || !mo) continue;
    const y = Number(m[2]);
    const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    return `${y}-${String(mo).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  }
  return null;
}

/**
 * A work location without a trailing completion clause. DoD sometimes omits the comma before it ("Wilmington, North
 * Carolina with an estimated completion date of April 30, 2027"); rows stored before the parser handled that are cleaned
 * here at read time too. Null when nothing is left.
 */
export function cleanWorkLocation(v: string | null | undefined): string | null {
  const s = String(v ?? '')
    .replace(/\s*,?\s+with\s+an?\s+(?:estimated\s+|expected\s+|anticipated\s+)?completion\b.*$/i, '')
    .replace(/\s*,?\s+and\s+is\s+expected\s+to\b.*$/i, '')
    .replace(/[\s,;]+$/, '')
    .trim();
  return s || null;
}

/** What a DoD CORRECTION paragraph changes, read from its text. Null for any other paragraph. */
export interface CorrectionNotice {
  /** The corrected contract number, when the correction is to the contract number. */
  correct_contract_number: string | null;
  /** The contract number originally announced, when stated. */
  replaced_contract_number: string | null;
  /** The date of the original announcement the correction refers to ("announced on Oct. 14, 2026"). */
  original_announcement_date: string | null;
  /** The firm named in the correction ("to Shift5 Inc.,* Arlington, Virginia"). */
  contractor: string | null;
  amount_usd: number | null;
  /** Every contract number the correction text mentions. */
  contract_numbers: string[];
}

export function parseCorrection(raw: string): CorrectionNotice | null {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!/^correction\b/i.test(text)) return null;
  const nums = contractNumbers(text);
  const correctM = text.match(/\bcorrect\s+contract\s+number\s+is\s*\(?\s*([A-Z0-9-]{10,20})/i);
  const correct = correctM ? (contractNumbers(correctM[1])[0] ?? null) : null;
  const announced = text.match(/\b(?:announced|awarded|published)\s+on\s+([A-Z][a-z]{2,8}\.?\s+\d{1,2},\s+\d{4})/i);
  // "announced on Oct. 14, 2025, to <Firm>," (Army/DoD) or "announced on April 21, 2026, for <Firm>," (Navy/AF/DLA).
  const firm = text.match(/\b(?:[Aa]nnounced|[Aa]warded|[Pp]ublished)\s+on\s+[A-Z][a-z]{2,8}\.?\s+\d{1,2},\s+\d{4}\s*,\s*for\s+([A-Z0-9][^,;()]{1,80}?)\s*,\*?\s/)
    ?? text.match(/\bto\s+([A-Z0-9][^,;()]{1,80}?)\s*,\*?\s/);
  // The number being replaced is the one of the corrected number's own instrument type (an order's F, not the parent
  // vehicle's D listed before it); a solicitation number is never one.
  const typeOf = (id: string) => /^[A-Z0-9]{6}\d{2}([A-Z0-9])/.exec(id.replace(/[^A-Za-z0-9]/g, '').toUpperCase())?.[1] ?? null;
  const olds = correct ? nums.filter((n) => n !== correct && !isSolicitationNumber(n)) : [];
  const replaced = olds.find((n) => typeOf(n) === typeOf(correct ?? '')) ?? olds[0] ?? null;
  return {
    correct_contract_number: correct,
    replaced_contract_number: replaced,
    original_announcement_date: announced ? parseDate(announced[1]) : null,
    contractor: firm ? firm[1].replace(/\*+$/, '').trim() : null,
    amount_usd: parseMoney(text),
    contract_numbers: nums,
  };
}

export function parseParagraph(raw: string, component: string | null, ordinal: number): AwardParagraph {
  const text = raw.replace(/\s+/g, ' ').trim();
  const base: AwardParagraph = {
    component, ordinal, raw_text: raw.trim(), parse_status: 'unparsed', contractors: [], multiple_award: false,
    amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null, modification_number: null,
    work_locations: null, completion_date: null, contracting_activity: null, competed: null, offers_received: null,
    obligated_at_award_usd: null,
  };
  const verb = text.match(VERB);
  if (!verb || verb.index === undefined || !/\$\s?\d/.test(text)) return base;

  const head = text.slice(0, verb.index);
  const rest = text.slice(verb.index);
  const { list: headList, multiple } = contractorsFrom(head);
  const list = !headList.length && multiple ? listAfterColon(text) : headList;

  const nums = contractNumbers(text);
  // A trailing "(Awarded on Oct. 28, 2026)" / "(Issued Nov. 3, 2026)" is a date note, not the closing contract number
  // (FA8806-27-C-B003, 2026-11-20): read the closing parentheses before it.
  const closing = text.replace(/\s*\((?:awarded|issued|signed|announced)\b[^()]*\)\s*\.?\s*$/i, '').match(/\(([^()]*)\)\s*\.?\s*$/);
  const closingNums = closing ? contractNumbers(closing[1]) : [];
  const mod = text.match(/\bmodification\s*\(?\s*(P\d{5}|A\d{5}|\d{4,6})\)?/i);
  const where = text.match(/Work will be performed (?:at|in)\s+(.+?)(?:,\s+(?:with|and is)\b|\s+and is expected\b|\s+with\s+an?\s+(?:estimated\s+|expected\s+|anticipated\s+)?completion\b|\.\s)/i)
    // DLA: "Location of performance is Georgia, with a ..." / "Locations of performance are Maryland and Illinois, with ..."
    ?? text.match(/\bLocations?\s+of\s+performance\s+(?:is|are)\s+(.+?)(?:,?\s+with\b|\.\s|\.$)/i);
  const activity = contractingActivity(text);
  const obligated = text.match(/funds in the amount of\s+(\$[\d,]+(?:\.\d+)?)\s+(?:were|are|will be|are being|is being|was)\s+obligated at (?:the )?time of (?:the )?award/i)
    ?? text.match(/(\$[\d,]+(?:\.\d+)?)\s+(?:were|are|will be|are being|is being|was)\s+obligated at (?:the )?time of (?:the )?award/i);
  const offers = text.match(/\bwith\s+(\w+)\s+(?:offers?|bids?|proposals?|quotes?)\s+received/i)
    ?? text.match(/\b(\w+)\s+(?:offers?|bids?|proposals?|quotes?)\s+(?:were|was)\s+received/i)
    ?? text.match(/\bsolicited via the internet with\s+(\w+)\s+received/i);
  let competed: boolean | null = null;
  if (/not\s+(?:been\s+)?competitively\s+procured|sole[- ]source|other than full and open|was not competed/i.test(text)) competed = false;
  else if (/competitively\s+procured|full and open competition|was competed|bids were solicited|offers? received|proposals? received/i.test(text)) competed = true;

  const p: AwardParagraph = {
    ...base,
    contractors: list,
    multiple_award: multiple || list.length > 1,
    amount_usd: parseMoney(rest),
    action: /\bmodification\b/i.test(rest.slice(0, 160)) ? 'modification' : /\b(?:task|delivery)\s+order\b/i.test(rest.slice(0, 160)) ? 'order' : 'award',
    contract_numbers: nums,
    primary_contract_number: closingNums.filter((n) => !isSolicitationNumber(n)).at(-1) ?? null,
    modification_number: mod ? mod[1].toUpperCase() : null,
    work_locations: where ? cleanWorkLocation(where[1]) : null,
    completion_date: completionDate(text),
    contracting_activity: activity,
    competed,
    offers_received: offers ? toCount(offers[1]) : null,
    obligated_at_award_usd: obligated ? parseMoney(obligated[1]) : null,
  };
  const have = [p.contractors.length > 0, p.amount_usd != null, p.contract_numbers.length > 0];
  p.parse_status = have.every(Boolean) ? 'parsed' : 'partial';
  return p;
}

/** A section heading: an all-caps line such as "ARMY", "AIR FORCE", "DEFENSE LOGISTICS AGENCY", "U.S. SPECIAL OPERATIONS COMMAND". */
const HEADING = /^(?:U\.S\.\s+)?[A-Z][A-Z .,&'-]{2,60}$/;
const NOT_HEADING = /^(?:CONTRACTS?|CORRECTION|UPDATE)\b/;

/**
 * The buying components that head a section of the announcement, as the archive prints them (3,000 pages, FY2015-FY2027).
 * An email can show a heading as "Army" or "**ARMY**" or run it into the first award; a line that IS one of these is a
 * heading whatever its case or decoration.
 */
const COMPONENTS = [
  'ARMY', 'NAVY', 'AIR FORCE', 'SPACE FORCE', 'MARINE CORPS', 'DEFENSE LOGISTICS AGENCY', 'MISSILE DEFENSE AGENCY',
  'DEFENSE ADVANCED RESEARCH PROJECTS AGENCY', 'DEFENSE HEALTH AGENCY', 'U.S. SPECIAL OPERATIONS COMMAND', 'SPECIAL OPERATIONS COMMAND',
  'U.S. TRANSPORTATION COMMAND', 'WASHINGTON HEADQUARTERS SERVICES', 'DEFENSE INFORMATION SYSTEMS AGENCY',
  'DEFENSE FINANCE AND ACCOUNTING SERVICE', 'DEFENSE THREAT REDUCTION AGENCY', 'DEFENSE INTELLIGENCE AGENCY',
  'DEFENSE COUNTERINTELLIGENCE AND SECURITY AGENCY', 'DEFENSE COMMISSARY AGENCY', 'DEPARTMENT OF DEFENSE EDUCATION ACTIVITY',
  'DEFENSE HUMAN RESOURCES ACTIVITY', 'DEFENSE MICROELECTRONICS ACTIVITY', 'UNIFORMED SERVICES UNIVERSITY OF THE HEALTH SCIENCES',
  'SPACE DEVELOPMENT AGENCY', 'DEFENSE SECURITY SERVICE', 'DEFENSE CONTRACT MANAGEMENT AGENCY', 'DEFENSE MEDIA ACTIVITY',
].sort((a, b) => b.length - a.length);
const COMPONENT_SET = new Set(COMPONENTS);

/** Characters an HTML-to-text pass leaves around a heading: markdown emphasis, brackets, a trailing colon. */
const DECORATION = /^[\s*_#>|[\]]+|[\s*_#|[\]:]+$/g;

/** A heading line, plus any award text that ran into it on the same line. Null when the line is not a heading. */
function headingOf(line: string, startsBlock: boolean): { heading: string; rest: string } | null {
  // "ARMY Alpha Corp., Reston, Virginia, was awarded ..." (no block tag between heading and paragraph): upper case only,
  // because a paragraph that starts "Army Contracting Command ..." is not a heading.
  for (const c of COMPONENTS) {
    if (line.startsWith(`${c} `)) {
      const rest = line.slice(c.length).trim();
      if (rest.length >= 40 && /[a-z]/.test(rest)) return { heading: c, rest };
    }
  }
  const bare = line.replace(DECORATION, '').replace(/\s+/g, ' ');
  if (!bare || /\$/.test(bare)) return null;
  if (HEADING.test(bare) && !NOT_HEADING.test(bare)) return { heading: bare, rest: '' };
  if (startsBlock && COMPONENT_SET.has(bare.toUpperCase())) return { heading: bare.toUpperCase(), rest: '' };
  return null;
}

/** Zero-width and soft-hyphen characters (email preheader padding) that stop a heading line from matching; NBSP to space. */
const INVISIBLE = /[\u200b-\u200d\u2060\ufeff\u00ad]/g;

/**
 * Remove CSS that an email's <style> block leaked into the text: the tag itself, then every "selector { ... }" block,
 * nested ones (@media) included. A block counts as CSS only if it is empty or holds a "property: value" declaration.
 */
export function stripCss(text: string): string {
  let t = text.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  for (let n = 0; n < 6; n++) {
    const next = t.replace(/[^{}\n]*\{(?:\s*|[^{}]*[a-z-]+\s*:[^{}]*)\}/gi, '');
    if (next === t) break;
    t = next;
  }
  return t.replace(/^[\s{};]*$/gm, '');
}

/**
 * Words only an award paragraph uses. Email chrome (masthead, "View Online", navigation, unsubscribe, sender footer) has
 * none of them.
 */
const THRESHOLD_LINE = /\bvalued at \$\s?[\d.,]+(?:\s(?:million|billion))?\s+or more\b/i;
const AWARD_LANGUAGE = /\b(?:awarded|contracting activit(?:y|ies)|firm-fixed|fixed-price|cost-plus|indefinite-delivery)\b/i;

export function parseAnnouncement(text: string, subject: string | null = null): Announcement {
  const clean = stripCss(text.replace(/\r\n?/g, '\n').replace(INVISIBLE, '').replace(/\u00a0/g, ' '));
  const lines = clean.split('\n');
  const announcement_date = parseDate(subject ?? '') ?? parseDate(lines.slice(0, 15).join(' ').match(/Contracts\s+for\s+[^\n]+/i)?.[0] ?? '');

  // Split into blocks (blank-line separated), carrying the section heading each sits under.
  const blocks: { raw: string; component: string | null }[] = [];
  let component: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    const raw = buf.join(' ').trim();
    buf = [];
    if (raw.length >= 40) blocks.push({ raw, component });
  };
  lines.forEach((line, n) => {
    const t = line.trim();
    if (!t) { flush(); return; }
    const h = headingOf(t, n === 0 || !lines[n - 1].trim());
    if (h) { flush(); component = h.heading; if (h.rest) buf.push(h.rest); return; }
    buf.push(t);
  });
  flush();

  // Everything before the first dollar amount and after the last is the email's own chrome. It is not an award, so it is
  // not stored as an unparsed award row (the email body is kept whole in body_text). A paragraph with award wording is
  // kept wherever it sits, so an award shape the parser cannot read still shows up as unparsed, never vanishes.
  // The anchors are paragraphs with a dollar amount AND award wording: the masthead's "Contracts valued at $7.5 million
  // or more are announced each business day" has a dollar sign but is not an award.
  const dollars = blocks.flatMap((b, n) => (/\$\s?\d/.test(b.raw) && AWARD_LANGUAGE.test(b.raw) ? [n] : []));
  const first = dollars[0] ?? Infinity;
  const last = dollars.at(-1) ?? -Infinity;
  // Corrections and cancellations ("CORRECTION: ... for $8,426,952 ...") carry an amount but no award wording, and can sit
  // outside the award run; they are kept (the legacy parser stored them too). Only the masthead's threshold line is not.
  const kept = blocks.filter((b, n) => (n >= first && n <= last) || AWARD_LANGUAGE.test(b.raw) || (/\$\s?\d/.test(b.raw) && !THRESHOLD_LINE.test(b.raw)));

  const paragraphs = kept.map((b, n) => parseParagraph(b.raw, b.component, n));
  const counts = { total: paragraphs.length, parsed: 0, partial: 0, unparsed: 0 };
  for (const p of paragraphs) counts[p.parse_status]++;
  return { announcement_date, paragraphs, counts };
}

/** Plain text from the HTML part of an email, keeping paragraph breaks. Used when an email has no text part. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h\d|li|tr)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}
