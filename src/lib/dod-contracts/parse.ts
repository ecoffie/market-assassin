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

export const PARSER_VERSION = 'dod-announcement-v1';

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

/** "Dec. 4, 2026" / "December 4, 2026" / "Sept. 30, 2031" -> "2026-12-04". */
export function parseDate(s: string): string | null {
  const m = s.match(/\b([A-Z][a-z]{2,8})\.?\s+(\d{1,2}),\s+(\d{4})\b/);
  if (!m) return null;
  const mo = MONTHS[m[1].toLowerCase()];
  const d = Number(m[2]);
  if (!mo || d < 1 || d > 31) return null;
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
 * hyphens: W31P4Q-20-C-0002, N0001925C0001, FA8615-26-F-B001, SPE4A6-26-D-0123, HQ0034-25-9-0001.
 */
const PIID = /\b([A-Z][A-Z0-9]{5})-?(\d{2})-?([A-Z0-9])-?([A-Z0-9]{4})\b/g;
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

const VERB = /\s(?:was|is|has been|have been|were|are|is being|will be)\s+(?:awarded|issued|selected|modified)|\s(?:received|receives|won)\s/;

/** "Lockheed Martin Corp.,* Grand Prairie, Texas" -> one contractor. Handles the asterisk on either side of the comma. */
function contractorFrom(chunk: string): Contractor | null {
  const t = chunk.replace(/^\s*(?:and\s+)?/, '').trim().replace(/[,;]\s*$/, '');
  if (!t) return null;
  // Name ends at the first comma that is followed by a location (two more comma-separated parts at most).
  const star = /\*/.test(t);
  const clean = t.replace(/\*/g, '');
  const parts = clean.split(/,\s*/).filter(Boolean);
  if (!parts.length) return null;
  // Corporate suffixes after a comma ("Inc.", "LLC", "Corp.", "L.P.") belong to the name.
  let n = 1;
  while (n < parts.length && /^(?:inc\.?|llc|l\.l\.c\.|corp\.?|co\.?|ltd\.?|l\.p\.|lp|plc|n\.a\.|s\.a\.|gmbh|ag|jv)$/i.test(parts[n].trim())) n++;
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
  let { list, multiple } = contractorsFrom(head);
  if (!list.length && multiple) list = listAfterColon(text);

  const nums = contractNumbers(text);
  const closing = text.match(/\(([^()]*)\)\s*\.?\s*$/);
  const closingNums = closing ? contractNumbers(closing[1]) : [];
  const mod = text.match(/\bmodification\s*\(?\s*(P\d{5}|A\d{5}|\d{4,6})\)?/i);
  const completion = text.match(/(?:estimated|expected)\s+(?:completion\s+date\s+of|to\s+be\s+completed\s+(?:by|in))\s+([A-Z][a-z]+\.?\s+\d{1,2},\s+\d{4})/i)
    ?? text.match(/completion date of\s+([A-Z][a-z]+\.?\s+\d{1,2},\s+\d{4})/i);
  const where = text.match(/Work will be performed (?:at|in)\s+(.+?)(?:,\s+(?:with|and is)\b|\s+and is expected\b|\.\s)/i);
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
    primary_contract_number: closingNums.at(-1) ?? null,
    modification_number: mod ? mod[1].toUpperCase() : null,
    work_locations: where ? where[1].trim() : null,
    completion_date: completion ? parseDate(completion[1]) : null,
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

export function parseAnnouncement(text: string, subject: string | null = null): Announcement {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const announcement_date = parseDate(subject ?? '') ?? parseDate(lines.slice(0, 15).join(' ').match(/Contracts\s+for\s+[^\n]+/i)?.[0] ?? '');
  const paragraphs: AwardParagraph[] = [];
  let component: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    const raw = buf.join(' ').trim();
    buf = [];
    if (raw.length < 40) return;
    paragraphs.push(parseParagraph(raw, component, paragraphs.length));
  };
  for (const line of lines) {
    const t = line.trim();
    if (!t) { flush(); continue; }
    if (HEADING.test(t) && !NOT_HEADING.test(t) && !/\$/.test(t)) { flush(); component = t.replace(/\s+/g, ' '); continue; }
    buf.push(t);
  }
  flush();
  // Only paragraphs that look like awards count; boilerplate (subscription footers, "*Small business") is 'unparsed'.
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
