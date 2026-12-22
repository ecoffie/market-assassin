/**
 * No-invented-facts check for the daily briefing (GPT-4o retirement, slot 9 `briefing.daily:openai`), used by
 * scripts/eval-briefing-daily.ts. Pure and deterministic: no model calls.
 *
 * A briefing is the JSON the daily prompt asks for (opportunities + teamingPlays). A fact it states is INVENTED when
 * the briefing's input (the user prompt the model was given) does not contain it:
 *  - dollar amounts, by value (ungroundedFiguresInText: "$45.2M" matches 45231000.5 in the rows);
 *  - notice ids / solicitation and contract numbers (an id-shaped token: letters and at least 4 digits), ignoring
 *    hyphens and case;
 *  - agency names: each part of an opportunity's `agency` / `subAgency` ("Department of Defense / DISA"), every
 *    "Department of ..." in free text, and the office / command / installation names namesIn() finds. A part passes
 *    when the input contains it as words, or it is the initials of an input agency ("DISA", "VA", "HHS");
 *  - an opportunity's `incumbent`: each named holder must be in the input ("None" / "No incumbent" are not names).
 * Company names the model suggests as teaming primes (targetPrimes, "Acme Systems Inc" in a rationale) are reported
 * as `unsourced` but do not fail: suggesting a prime is advice, not a claim about the input.
 */
import { ungroundedFiguresInText } from '@/lib/ask-mindy/figure-grounding';
import { namesIn } from '@/lib/ask-mindy/harness/names';

export interface DailyBriefingOutput {
  opportunities?: Array<Record<string, unknown>>;
  teamingPlays?: Array<Record<string, unknown>>;
}

export type InventedKind = 'dollar' | 'id' | 'agency' | 'incumbent';
export interface InventedFact { kind: InventedKind; value: string }
export interface GroundingResult { invented: InventedFact[]; unsourced: string[] }

const str = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Every string the customer reads in the briefing, one per line. */
export function briefingText(b: DailyBriefingOutput): string {
  const rows = [...(b.opportunities ?? []), ...(b.teamingPlays ?? [])];
  return rows.flatMap((r) => Object.values(r).flatMap(str)).join('\n');
}

/** Lower-case words joined by single spaces; "U.S." -> "us", punctuation dropped. */
const words = (s: string) => s.toLowerCase().replace(/\bu\.s\.(?=\s|$)/g, 'us').replace(/[’']s\b/g, '').replace(/[^a-z0-9&]+/g, ' ').trim();
const hasWords = (hay: string, needle: string) => needle !== '' && ` ${hay} `.includes(` ${needle} `);
const LINK_WORDS = new Set(['of', 'the', 'and', 'for', '&']);

/** Initials an agency is commonly written as: with and without link words, with and without "Department of". */
export function agencyInitials(name: string): string[] {
  const w = words(name).split(' ').filter(Boolean);
  const out = new Set<string>();
  const variants = [
    w,
    w[0] === 'department' ? w.slice(1).filter((x, i) => !(i < 2 && (x === 'of' || x === 'the'))) : [],
    w[0] === 'us' ? w.slice(1) : [], // "U.S. Customs and Border Protection" -> CBP
  ];
  for (const ws of variants) {
    if (ws.length < 2) continue;
    out.add(ws.map((x) => x[0]).join(''));
    out.add(ws.filter((x) => !LINK_WORDS.has(x)).map((x) => (x === 'us' ? 'us' : x[0])).join(''));
  }
  // "USDA": US + the department's initials.
  if (w[0] === 'department') out.add(`us${w.filter((x) => !LINK_WORDS.has(x)).map((x) => x[0]).join('')}`);
  return [...out].filter((x) => x.length >= 2);
}

const LEGAL = /,?\s*\b(inc|llc|l\.l\.c|corp|corporation|company|co|ltd|llp|lp|pllc)\b\.?/gi;
/**
 * An incumbent field that names no holder: "None", "Not applicable — research grant opportunity", "Not identified in the
 * provided signal", "no contract incumbent identified" (all written by models on 2026-12-22 when the input had none).
 */
const NOT_A_NAME = new RegExp('^(' + [
  'none\\b.*', 'n/a', 'na', 'unknown', 'tbd', 'various', 'multiple.*', 'several.*',
  'not (applicable|specified|identified|listed|available|known|defined)\\b.*',
  'no (current |contract )?incumbent.*', 'greenfield.*', 'new (requirement|opportunity|r&d).*', 'competitive grant.*',
  '.*\\bresearch (grant|solicitation|opportunity)\\b.*', 'baa research opportunity', 'does not link .*',
].join('|') + ')$', 'i');
/**
 * A business-size or set-aside label, which a model writes in the incumbent field or after a name: "large business",
 * "HUBZone small business", "coded 8(a)" (8 once the parenthetical is dropped), "Brackenmoor Solutions LLC – HUBZone".
 */
const SIZE_LABEL = /\s*(?:^|[–—-]|\s)\s*(?:coded\s+)?(?:large business|other than small(?: business)?|(?:8a?|hubzone|sdvosb|edwosb|wosb|vosb)?\s*small business|hubzone|sdvosb|edwosb|wosb|vosb|8a?)(?:\s+on this record)?\s*\)?\s*$/i;
/** The name without any trailing size or set-aside labels; '' when the field was only a label. */
export function withoutSizeLabel(name: string): string {
  let n = name.trim();
  for (let prev = ''; prev !== n; ) { prev = n; n = n.replace(SIZE_LABEL, '').trim(); }
  return n;
}

/** Is this company name (legal suffix ignored) in the evidence? */
function companyIn(name: string, ev: string): boolean {
  return hasWords(ev, words(name.replace(LEGAL, ' ')));
}

/** Split an incumbent field into names: "A Corp; B LLC", "A Inc and B Inc", "A / B". Parentheticals dropped. */
export function incumbentNames(field: string): string[] {
  return field.replace(/\([^)]*\)/g, ' ')
    .split(/;|\/|\band\b|,(?!\s*(?:inc|llc|l\.l\.c|corp|ltd|llp|lp|pllc)\b)/i)
    .map((s) => withoutSizeLabel(s.trim()).replace(/[.\s]+$/, ''))
    .filter((s) => s && !NOT_A_NAME.test(s));
}

/** Id-shaped tokens: notice ids, solicitation numbers, PIIDs (letters and at least 4 digits, 7+ characters). */
export function idsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?<![\w-])[A-Z0-9][A-Z0-9-]{5,}[A-Z0-9](?![\w-])/g)) {
    const t = m[0];
    const compact = t.replace(/-/g, '');
    if (compact.length < 7 || !/[A-Z]/.test(compact) || (compact.match(/\d/g) ?? []).length < 4) continue;
    if (/^(Q[1-4])?FY\d{2,4}(Q[1-4])?$/.test(compact) || /^(ISO|NIST|CMMC|SP)\d/.test(compact)) continue; // a period or a standard, not an id
    out.add(t);
  }
  return [...out];
}

/**
 * Words a model appends to an agency it names ("DOE Office of Science R&D", "Forest Service NAICS", "National Operations
 * Center Contract"). A closed set: they are stripped only from the end, and the rest must still be in the input, so an
 * invented agency never passes because of them.
 */
const AGENCY_DESCRIPTORS = new Set(['r&d', 'rd', 'naics', 'support', 'services', 'service', 'contract', 'contracts', 'task', 'order',
  'idiq', 'program', 'office', 'requirement', 'requirements', 'opportunity', 'opportunities', 'engineering', 'remediation',
  'janitorial', 'construction', 'facilities', 'commercial', 'building', 'consulting', 'management', 'small', 'business',
  'sdvosb', 'hubzone', 'wosb', '8a', 'co']);
/**
 * A parent department a model names for an agency in the input: "Department of Health and Human Services" for NIH,
 * "Department of Defense" for DARPA or the Army. True, and not an invented agency, but only when a component is in the
 * input (the words of the evidence are searched for one).
 */
const PARENTS: ReadonlyArray<[RegExp, RegExp]> = [
  [/^(department of )?health (and|&) human services$|^hhs$/, /\b(national institutes of health|nih|national cancer institute|centers for disease control( and prevention)?|cdc|food (and|&) drug administration|fda|centers for medicare (and|&) medicaid services|cms|indian health service)\b/],
  [/^(department of )?defense$|^dod$/, /\b(department of the (army|navy|air force)|army|navy|air force|marine corps|defense advanced research projects agency|darpa|defense information systems agency|disa|defense logistics agency|dla|missile defense agency)\b/],
];

const ORG_COMPANY = /\b(inc|llc|corp|corporation|company|co|ltd|llp|lp|pllc|technologies|solutions|services|systems|associates|partners|enterprises|industries|holdings|consulting|group)\.?$/i;

/**
 * Facts the briefing states that its input does not contain.
 * @param evidence the user prompt the model was given (the rows it may cite)
 * @param agencies every agency / sub-agency / office name in that input (for initials such as "DISA")
 */
export function groundBriefing(b: DailyBriefingOutput, evidence: string, agencies: readonly string[]): GroundingResult {
  const text = briefingText(b);
  const ev = words(evidence);
  const evCompact = evidence.toUpperCase().replace(/-/g, '');
  const initials = new Set(agencies.flatMap(agencyInitials));
  const invented: InventedFact[] = [];
  const unsourced = new Set<string>();
  const seen = new Set<string>();
  const add = (kind: InventedKind, value: string) => {
    const k = `${kind}:${value.toLowerCase()}`;
    if (!seen.has(k)) { seen.add(k); invented.push({ kind, value }); }
  };
  const agencyWords = agencies.map(words);
  // Initials of any run of 3+ words inside an input agency name: "ACC" from "ARMY CONTRACTING COMMAND ABERDEEN PROVING
  // GROUND", "NCO" from "NETWORK CONTRACTING OFFICE 21", "NOC" from "NATIONAL OPERATIONS CENTER". 3+ letters, so short
  // initials do not match by accident.
  const runInitials = new Set<string>();
  for (const a of agencyWords) {
    const ws = a.split(' ').filter((x) => x && !LINK_WORDS.has(x) && /^[a-z]/.test(x));
    for (let i = 0; i < ws.length; i++) for (let j = i + 3; j <= ws.length; j++) runInitials.add(ws.slice(i, j).map((x) => x[0]).join(''));
  }
  // One segment of an agency name: an input agency's initials ("DOE", "VA", "GSA"), or two or more words that appear
  // inside one input agency name ("Network Contracting Office" in "NETWORK CONTRACTING OFFICE 21").
  const segmentOk = (seg: string[]) => (seg.length === 1 && (initials.has(seg[0]) || runInitials.has(seg[0])))
    // A number or office code that is in the input ("NCO 21", "Office 12569", "FA8732").
    || (seg.length === 1 && /\d/.test(seg[0]) && hasWords(ev, seg[0]))
    || (seg.length === 2 && seg[0] === 'office' && /\d/.test(seg[1]) && hasWords(ev, seg[1]))
    || (seg.length >= 2 && agencyWords.some((a) => hasWords(a, seg.join(' '))));
  // "DOE Office of Science", "VA Network Contracting Office": every word covered by such segments, in order.
  const composed = (ws: string[]) => {
    const ok = [true, ...ws.map(() => false)];
    for (let j = 1; j <= ws.length; j++) for (let i = 0; i < j && !ok[j]; i++) ok[j] = ok[i] && segmentOk(ws.slice(i, j));
    return ws.length > 0 && ok[ws.length];
  };
  const grounded = (w: string) => hasWords(ev, w) || initials.has(w.replace(/\s+/g, '')) || composed(w.split(' '))
    || PARENTS.some(([parent, child]) => parent.test(w) && child.test(ev));
  const agencyOk = (part: string): boolean => {
    const w = words(part.replace(/^(the|us|u\.s\.|united states)\s+/i, ''));
    if (!w) return true;
    if (grounded(w)) return true;
    // "Computer Systems Design Services for Bureau of Land Management": the agency is what follows the last "for".
    const tail = w.split(' for ').pop()!;
    if (tail !== w && agencyOk(tail)) return true;
    // "DOE Office of Science R&D Support": trailing descriptor words off, the rest must be grounded.
    const ws = w.split(' ');
    let end = ws.length;
    while (end > 1 && AGENCY_DESCRIPTORS.has(ws[end - 1])) end--;
    return end < ws.length && grounded(ws.slice(0, end).join(' '));
  };

  // Dollar amounts (dates are out of scope for this check).
  // A signed figure ("-$9.99M", a de-obligation) is a dollar amount too.
  for (const f of ungroundedFiguresInText(text, evidence)) if (/^[-\u2212]?\$/.test(f.trim())) add('dollar', f);
  // Notice ids / solicitation and contract numbers.
  for (const id of idsIn(text)) if (!evCompact.includes(id.replace(/-/g, ''))) add('id', id);
  // Structured agency fields.
  for (const o of b.opportunities ?? []) {
    for (const field of [...str(o.agency), ...str(o.subAgency)]) {
      for (const part of field.split(/\s*(?:\/|>|›|\(|\)|,|;|\s[-–—]\s)\s*/)) if (!agencyOk(part)) add('agency', part.trim());
    }
    for (const name of str(o.incumbent).flatMap(incumbentNames)) if (!companyIn(name, ev)) add('incumbent', name);
  }
  // "Department of ..." in free text.
  // One line only: briefingText puts each field on its own line, and "Department of Defense\nNot applicable" (an
  // agency field above an incumbent field) is two fields, not one agency (2026-12-22 run).
  for (const m of text.matchAll(/\bDepartment of (?:the )?[A-Z][a-z]+(?:[ \t]+(?:and[ \t]+)?[A-Z][a-z]+)*/g)) if (!agencyOk(m[0])) add('agency', m[0]);
  // Offices, commands, installations (namesIn); company-shaped names are advice, reported only.
  for (const n of namesIn(text)) {
    if (ORG_COMPANY.test(n)) { if (!companyIn(n, ev)) unsourced.add(n); continue; }
    if (agencyOk(n)) continue;
    // namesIn joins two names across "and" ("Naval Sea Systems Command and the Department of Labor"): name each part.
    const parts = n.split(/\s+and\s+(?:the\s+)?(?=[A-Z])/);
    for (const p of parts.length > 1 ? parts : [n]) if (!agencyOk(p)) add('agency', p);
  }
  for (const o of b.teamingPlays ?? []) for (const p of str(o.targetPrimes)) if (!companyIn(p, ev)) unsourced.add(p);
  return { invented, unsourced: [...unsourced] };
}

/**
 * The summary line for the measured outputs. Unknown is never zero: a call with no reported usage makes the longest
 * output unknown, not the max of the rest.
 */
export function longestOutputLine(outputs: ReadonlyArray<number | undefined>, ceiling: number): string {
  const known = outputs.filter((n): n is number => typeof n === 'number');
  if (known.length === 0 || known.length !== outputs.length) return `longest output: unknown (${known.length}/${outputs.length} calls reported usage); ceiling ${ceiling}`;
  return `longest output: ${Math.max(...known)} tokens over ${outputs.length} call(s); ceiling ${ceiling}`;
}
