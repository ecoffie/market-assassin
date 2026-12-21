/**
 * Evidence digest for action-plan research (Eric 2026-12-20, priority 1: "present relevant contract evidence in a
 * compact, structured, prioritized format that preserves important facts and provides access to the full records").
 *
 * Why: in the Dec 20 miss forensics (36 Haiku vs Fable 5.2 comparisons), 117 of 278 records Fable cited and Haiku
 * left out were already in Haiku's own tool results, most of them deep inside 30-80k-character get_expiring_contracts
 * and search_past_contracts payloads (the Tampa VA award 36C24823P0010 at 57% of one result, Fort Hood W9115123D0003 at
 * 67%, JBSA FA301625P0168 at 41%).
 *
 * What: a large row-list result gets a short header in front of it, and the full result follows unchanged:
 *   - the rows that best fit the question first (place, office, trade code), one line each with the decision facts:
 *     number, dates, value, title, buying office, place, NAICS/PSC, holder, set-aside, contact;
 *   - every other row's number, so no record is only reachable by reading to the end;
 *   - the office codes (first six characters of the contract numbers) the rows come from, the lead for the next search.
 * A missing fact is left out of the line, never shown as zero. The digest is presentation only: the raw result is
 * what the answer is checked against.
 *
 * Pure: no I/O, deterministic for the same question and result.
 */
import { STATE_NAMES } from '@/lib/utils/state-expansion';
import { recordIdsIn } from './features';

/** A result shorter than this is shown as it is: the model reads it whole. */
export const DIGEST_FROM_CHARS = 8_000;
/** A result with fewer rows than this has nothing to prioritise. */
export const DIGEST_MIN_ROWS = 6;
/** Rows written out in full in the digest. */
export const DIGEST_TOP_ROWS = 15;
/** Row numbers listed after the top rows (the rest are counted). */
export const DIGEST_MAX_IDS = 200;

export interface DigestFocus {
  /** Lower-case words from the question that can name a place, buyer or trade (stop words removed). */
  words: string[];
  /** Two-letter states the question names (by name or code). */
  states: string[];
  /** NAICS / PSC / office codes the question names, upper-case. */
  codes: string[];
  /**
   * The words of `words` the question writes as a proper name (capitalised, not opening a sentence): Tampa, Hood,
   * Killeen, Kennedy. Only these can tie a record to the customer's place; "engineering" in an office name cannot
   * (Codex review of #3544).
   */
  places: string[];
  /**
   * States of the Army posts the question names (Fort Cavazos: TX). Used only to reject a record whose work is in
   * another state (a Columbus, OH record for Fort Moore), never as a fit on their own (Codex review of #3555).
   */
  postStates?: string[];
}

const STOP = new Set(('a about above action after again against all also am an and any are as at be because been before being '
  + 'below between both but by can could did do does doing down during each few for from further get give had has have having '
  + 'help here how i if in into is it its just like make me more most my need next no nor not now of off on once only or other '
  + 'our out over own plan same should so some such than that the their them then there these they this those through to too '
  + 'under until up very want was we were what when where which while who whom why will with would you your company firm '
  + 'business small contract contracts contracting federal government work win bid bids next months year years step steps '
  + 'build give create write detailed please opportunities opportunity agency agencies office offices services service '
  // Words in many installation names: "Fort" alone must not tie Fort Sill to a Fort Hood question.
  + 'fort camp base air force joint naval station army navy marine corps center city county north south east west new saint '
  // First words of many place names: "San" alone must not tie San Diego to a San Antonio question (Neon review of #3544).
  + 'san santa los las port lake mount').split(/\s+/));

/** A question word as a whole word (plural allowed), never inside another word ("san" is not in "thousand"). */
export function hasWord(text: string, w: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${w.replace(/[^a-z0-9]/g, (c) => `\\${c}`)}(e?s)?([^a-z0-9]|$)`, 'i').test(text);
}

const STATE_BY_NAME = new Map(Object.entries(STATE_NAMES).map(([code, name]) => [name.toLowerCase(), code]));

/**
 * Army posts renamed in 2023 (several renamed back in 2025): records and office names use either name, and awards
 * often name only the nearest town.
 */
const FORT_NAMES: ReadonlyArray<{ names: string[]; towns: string[]; state: string }> = [
  { names: ['cavazos', 'hood'], towns: ['killeen'], state: 'TX' },
  { names: ['liberty', 'bragg'], towns: ['fayetteville'], state: 'NC' },
  { names: ['moore', 'benning'], towns: ['columbus'], state: 'GA' },
  { names: ['novosel', 'rucker'], towns: ['daleville', 'ozark'], state: 'AL' },
  { names: ['gregg-adams', 'lee'], towns: ['petersburg'], state: 'VA' },
  { names: ['johnson', 'polk'], towns: ['leesville'], state: 'LA' },
  { names: ['eisenhower', 'gordon'], towns: ['augusta'], state: 'GA' },
  { names: ['barfoot', 'pickett'], towns: ['blackstone'], state: 'VA' },
];

/** Capitalised words that name a kind of office, agency or work, never a place. */
const NOT_PLACE = new Set(['space', 'flight', 'center', 'centre', 'department', 'agency', 'office', 'command', 'service', 'services', 'administration', 'federal', 'national', 'army', 'navy', 'air', 'force', 'marine', 'corps', 'coast', 'guard', 'veterans', 'affairs', 'medical', 'district', 'engineer', 'engineers', 'contracting', 'regional', 'headquarters', 'division', 'bureau', 'institute', 'laboratory', 'research', 'station', 'facility', 'hospital', 'university', 'program', 'project', 'plan', 'action', 'small', 'business']);

/** What in the question a row can match. */
export function digestFocus(question: string): DigestFocus {
  const q = String(question || '');
  const lower = q.toLowerCase();
  const states = new Set<string>();
  // Longest names first, each match taken out, so "West Virginia" is not also Virginia; a state name that is part of a
  // city ("Kansas City", "Oklahoma City", "Washington DC") is not that state (Codex review of #3544).
  let rest = lower;
  const cityStates: string[] = [];
  for (const [name, code] of [...STATE_BY_NAME].sort((x, y) => y[0].length - x[0].length)) {
    rest = rest.replace(new RegExp(`\\b${name.replace(/ /g, '\\s+')}\\b(\\s+city\\b|,?\\s*d\\.?\\s?c\\b\\.?)?`, 'g'), (_m, city: string | undefined) => {
      // New York City is in New York; "Maryland DC" is still Maryland, only Washington DC is not Washington.
      if (!city || (code === 'NY' && /city/.test(city)) || (code !== 'WA' && !/city/.test(city))) states.add(code);
      else if (code === 'WA') states.add('DC');
      else cityStates.push(code);
      return ' ';
    });
  }
  // A bare two-letter code counts only in capitals after a comma ("Tampa, FL"), or after a capitalised place name that
  // is not the sentence's first word when the code ends the phrase ("Killeen TX.", "Killeen TX 76541"). So the agency in
  // "win VA janitorial contracts", "Build VA janitorial plan" or "the Tampa VA medical center" is not Virginia (Codex).
  for (const m of q.matchAll(/,\s*([A-Z]{2})\b/g)) if (STATE_NAMES[m[1]]) states.add(m[1]);
  for (const m of q.matchAll(/(^|[.!?:]\s+|\s)[A-Z][a-z]+\s([A-Z]{2})(?=\s*(?:$|[.,;:!?)]|\d{5}))/g)) {
    if (!/^(|[.!?:]\s+)$/.test(m[1]) && STATE_NAMES[m[2]]) states.add(m[2]);
  }
  // "Oklahoma City" alone is in Oklahoma; "Kansas City, MO" names its state (Neon review of #3544).
  if (!states.size) for (const c of cityStates) states.add(c);
  const codes = new Set<string>();
  // A year ("in 2027") is not a code: every row dated that year would match it (Neon review of #3544).
  for (const m of q.matchAll(/\b(\d{4,6}|[A-Z]\d{3}|[A-Z]{1,2}\d{4}|[A-Z]\d{5}|\d{2}C\d{3})\b/g)) if (!/^(19|20)\d{2}$/.test(m[1])) codes.add(m[1].toUpperCase());
  const words = new Set<string>();
  for (const w of lower.match(/[a-z][a-z'-]{2,}/g) ?? []) {
    const t = w.replace(/'s$/, '');
    if (t.length >= 3 && !STOP.has(t) && !STATE_BY_NAME.has(t)) words.add(t);
  }
  const places = new Set<string>();
  for (const m of q.matchAll(/(^|[.!?:]\s+|\s+|\()([A-Z][A-Za-z'-]{2,})/g)) {
    const t = m[2].toLowerCase().replace(/'s$/, '');
    // A sentence's first word is capitalised for grammar, not because it is a name. An acronym (NASA, HVAC) is an
    // agency or trade, and a word like Space or Department names a kind of office, not a place (Neon nit on #3544:
    // NASA put 80NSSC and 80MSFC in place for a Kennedy question). A possessive (NASA's) is still an acronym (Neon nit).
    if (/^(|[.!?:]\s+)$/.test(m[1]) || !words.has(t)) continue;
    if (/^[A-Z'-]+$/.test(m[2].replace(/'s$/, '')) || NOT_PLACE.has(t)) continue;
    places.add(t);
  }
  // A renamed Army post is still Fort Hood in older records and in their office names (MICC FT HOOD), and its awards
  // name the town (Killeen): every name counts as the place (step 15, AP6: Fort Cavazos). Its state only rules out work
  // elsewhere (Columbus, OH for Fort Moore); it is never a fit on its own, or any Texas record would fit Fort Hood.
  const postStates = new Set<string>();
  for (const m of q.matchAll(/\b(?:fort|ft\.?)\s+([a-z][a-z-]+)/gi)) {
    const post = FORT_NAMES.find((f) => f.names.includes(m[1].toLowerCase()));
    if (!post) continue;
    for (const n of [...post.names, ...post.towns]) places.add(n);
    postStates.add(post.state);
  }
  return { words: [...words], states: [...states], codes: [...codes], places: [...places], postStates: [...postStates] };
}

// ---- rows ---------------------------------------------------------------------------------------------------------

type Row = Record<string, unknown>;

/**
 * Every list of records in the payload, in payload order: sibling lists (find_opportunities horizons, expiring and
 * awarded lists side by side) all count (Neon review of #3544). A list of objects is a record list and is not searched
 * inside: arrays inside a record (an office's top_naics, example_awards, top_places) never count as records of their
 * own (Codex review of #3544).
 */
function recordRows(v: unknown, depth = 0): Row[] {
  if (depth > 5 || !v || typeof v !== 'object') return [];
  if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === 'object' && !Array.isArray(x))) return v as Row[];
  return (Array.isArray(v) ? v : Object.values(v as Row)).flatMap((k) => recordRows(k, depth + 1));
}

/** Scalar fields of a row, nested objects flattened one level ("place.city"). */
function fields(row: Row): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const add = (k: string, v: unknown) => {
    if (v == null || v === '') return;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out.push([k, String(v)]);
    else if (Array.isArray(v) && v.every((x) => typeof x === 'string' || typeof x === 'number')) { if (v.length) out.push([k, v.join(', ')]); }
  };
  for (const [k, v] of Object.entries(row)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k2, v2] of Object.entries(v as Row)) add(`${k}.${k2}`, v2);
    else add(k, v);
  }
  return out;
}

/** Fact kinds, in the order a line shows them. The first matching kind takes a field. */
const KINDS: Array<{ kind: string; key: RegExp; max: number }> = [
  { kind: 'dates', key: /\b(end|expir\w*|deadline|response|due|close|closing|start|signed|posted|period|date)\b/i, max: 2 },
  { kind: 'value', key: /(amount|value|obligat|ceiling|price|dollars)/i, max: 1 },
  { kind: 'title', key: /(title|description|requirement|subject|program|^name$)/i, max: 1 },
  { kind: 'office', key: /(office(?!r)|dodaac|awarding|funding|agency|buyer|department|command)/i, max: 2 },
  { kind: 'place', key: /(city|state|place|pop|location|zip|installation|base)/i, max: 2 },
  { kind: 'code', key: /(naics|psc|product_?service)/i, max: 2 },
  { kind: 'holder', key: /(recipient|vendor|incumbent|awardee|contractor|holder|company)/i, max: 1 },
  { kind: 'setaside', key: /(set_?aside|socio|eligib)/i, max: 1 },
  { kind: 'contact', key: /(email|phone|contact|officer|poc)/i, max: 2 },
];
/**
 * A key as words ("endDate" -> "end date", "vendor_name" -> "vendor name"), so a date kind never matches inside a word
 * ("vendor" holds "end"; Neon review of #3544).
 */
const keyWords = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[^A-Za-z0-9]+/g, ' ').toLowerCase();
const CODE_KEY = /(naics|psc|product_?service)/i;
// A NAICS / PSC description is a code label, never the record's title: the title slot keeps the award's own scope
// ("CLEANING AT THE KILLEEN BARRACKS", not "Janitorial Services"; Codex review of #3544).
const kindOf = (k: string) => KINDS.find((x) => (x.kind === 'dates' ? x.key.test(keyWords(k)) : x.kind === 'title' && CODE_KEY.test(k) ? false : x.key.test(k)));
/** An ISO date or timestamp shown as its day; any other date text clipped. */
const dateText = (v: string) => (/^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : clip(v, 24));
/** The office or place fields that name the buying office itself or where the work is done come first. */
const SPECIFIC_OFFICE = /(office(?!r)|dodaac)/i;

/** Fields that are links, internal keys or scores: never shown. */
// queried* / filter fields echo the search's own filters, not the record (past-contracts.ts: queriedNaics is the
// submitted filter, never award evidence; Codex review of #3544).
const SKIP = /(url|link|uuid|_id$|^id$|generated|score|rank|hash|raw|internal|lineage|candidates|updated|created|synced|fetched|cached|count|offers|queried|filter|requested)/i;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const money = (s: string) => (/^-?\d+(\.\d+)?$/.test(s) ? `$${Math.round(Number(s)).toLocaleString('en-US')}` : s);

/** Paths that name where the work is done (place of performance, an office's top places of work). */
// Not "performance" alone: period_of_performance_* is a date, place_of_performance_source a label (Neon review of #3544).
const WORK_PATH = /(pop|place_?of_?performance|top_?places|work_?(city|state|place|location)|installation)/i;
/** Paths that name a company's own address, never the work place. */
const COMPANY_PATH = /(recipient|vendor|awardee|contractor|holder|company|business|parent|hq|address|mailing)/i;

/**
 * Every value that says where a row's work is done, joined: place-of-performance fields (popCity, popState,
 * place_of_performance.city), an office's top_places[] (get_buying_offices), and plain city / state / location fields
 * that do not belong to the company. Recipient and vendor addresses never count.
 */
export function workPlaces(row: unknown): string {
  const out: string[] = [];
  const walk = (v: unknown, path: string, depth: number) => {
    if (depth > 4 || v == null) return;
    if (Array.isArray(v)) { for (const x of v) walk(x, path, depth + 1); return; }
    if (typeof v === 'object') { for (const [k, x] of Object.entries(v as Row)) walk(x, path ? `${path}.${k}` : k, depth + 1); return; }
    if (typeof v !== 'string' || !v.trim() || COMPANY_PATH.test(path) || /(source|period)/i.test(path)) return;
    const last = path.split('.').pop() ?? '';
    if (WORK_PATH.test(path) || /^(city|state|location|place|state_code|city_name)$/i.test(last)) out.push(v.trim());
  };
  walk(row, '', 0);
  return out.join(' | ');
}

/**
 * The states where a row's work is done, as two-letter codes, compared whole: a work-state field's value ("FL",
 * "Florida"), or the state after the comma in a work-place value ("Tampa, FL"). Never a substring: Kansas City, MO is
 * not Kansas, and Arkansas is not Kansas (Codex review of #3544).
 */
export function workStates(row: unknown): Set<string> {
  const out = new Set<string>();
  const add = (v: string) => {
    const t = v.trim();
    if (/^[A-Za-z]{2}$/.test(t) && STATE_NAMES[t.toUpperCase()]) out.add(t.toUpperCase());
    else { const c = STATE_BY_NAME.get(t.toLowerCase().replace(/\s+/g, ' ')); if (c) out.add(c); }
  };
  const walk = (v: unknown, path: string, depth: number) => {
    if (depth > 4 || v == null) return;
    if (Array.isArray(v)) { for (const x of v) walk(x, path, depth + 1); return; }
    if (typeof v === 'object') { for (const [k, x] of Object.entries(v as Row)) walk(x, path ? `${path}.${k}` : k, depth + 1); return; }
    if (typeof v !== 'string' || !v.trim() || COMPANY_PATH.test(path) || /(source|period)/i.test(path)) return;
    const last = path.split('.').pop() ?? '';
    const work = WORK_PATH.test(path) || /^(city|state|location|place|state_code|city_name)$/i.test(last);
    if (!work) return;
    if (/state/i.test(last)) add(v);
    else { const m = v.match(/,\s*([A-Za-z]{2})(?:\s+\d{5}(?:-\d{4})?)?\s*$/); if (m) add(m[1]); }
  };
  walk(row, '', 0);
  return out;
}

/** The row's own NAICS / PSC classification values (never the search's own filters, which SKIP drops). */
// Walks nested lists too: a buying office's codes are in top_naics[].code (Codex review of #3544).
// Only code fields: top_naics[] also holds obligated dollars, and $238,210 is not NAICS 238210 (Codex review of #3544).
const NOT_CODE = /(obligat|amount|dollar|value|total|count|share|percent|pct|rank|award|spend|date)/i;
const classCodes = (row: Row) =>
  valuesAt(row, (path) => {
    const last = path.split('.').pop() ?? '';
    return CODE_KEY.test(path) && !NOT_CODE.test(last) && (last === path ? true : /(code|naics|psc|product_?service)/i.test(last));
  }).join(' ').toUpperCase();

/** Every scalar value whose dotted path passes `keep` (lists walked, SKIP fields never). */
function valuesAt(row: unknown, keep: (path: string) => boolean): string[] {
  const out: string[] = [];
  const walk = (v: unknown, path: string, depth: number) => {
    if (depth > 4 || v == null) return;
    if (Array.isArray(v)) { for (const x of v) walk(x, path, depth + 1); return; }
    if (typeof v === 'object') { for (const [k, x] of Object.entries(v as Row)) walk(x, path ? `${path}.${k}` : k, depth + 1); return; }
    if ((typeof v === 'string' || typeof v === 'number') && String(v).trim() && !path.split('.').some((k) => SKIP.test(k)) && keep(path)) out.push(String(v));
  };
  walk(row, '', 0);
  return out;
}

/** Office names in a row (the fields the digest shows as the buying office). */
// Only the buying office's own name or code, never the agency or department: "Veterans" in a Tampa VA question must
// not make every VA award nationwide a fit (Neon review of #3544).
const officeText = (row: Row) => fields(row).filter(([k]) => !SKIP.test(k) && kindOf(k)?.kind === 'office' && SPECIFIC_OFFICE.test(k)).map(([, v]) => v).join(' ');

/** A question word where the work is done or in the office name, or the question's state where the work is done. */
export function placeFitOf(row: Row, focus: DigestFocus): boolean {
  const states = workStates(row);
  // Work done in another state than the question names is elsewhere, whatever its office is called.
  const named = focus.states.length ? focus.states : (focus.postStates ?? []);
  if (named.length && states.size && !named.some((st) => states.has(st))) return false;
  const places = focus.places ?? [];
  if (!places.length && !focus.states.length) {
    // A lower-case question with no state ("hvac work in killeen") names its place only in plain words: they count
    // where the work is done, never in an office name, where a trade or agency word would also match (Neon nit).
    const work = workPlaces(row);
    // Office-kind words (space, center) are never place evidence, here either (Codex review of #3555).
    return focus.words.some((w) => !NOT_PLACE.has(w) && hasWord(work, w));
  }
  const text = `${workPlaces(row)} ${officeText(row)}`;
  return places.some((w) => hasWord(text, w)) || focus.states.some((st) => states.has(st));
}

/** The buying office code of a federal contract number: its first six characters (W91151, FA3016, 36C248, 80KSC0). */
export function officeOf(compactId: string): string | null {
  // An office code has a letter; a date run together ("20261220T...") is never an office (step 13, AP2 "202612").
  return /^[A-Z0-9]{6}\d{2}[A-Z]/.test(compactId) && /[A-Z]/.test(compactId.slice(0, 6)) ? compactId.slice(0, 6) : null;
}

/** What the work is, in a row: its title, description and NAICS / PSC fields. */
const tradeText = (row: Row) => valuesAt(row, (path) => /(desc|title|requirement|subject|naics|psc|product_?service)/i.test(path) || kindOf(path.split('.').pop() ?? '')?.kind === 'title').join(' ');

/**
 * The row is the customer's trade: a code the question names, or a question word in what the work is that is not a
 * place word for this row ("fire" in "FIRE PROTECTION SERVICES"; "Kennedy" where the work is done is place, not trade).
 * A launch traffic-control order at Kennedy is not a fire-protection record (step 13, AP7).
 */
export function tradeFitOf(row: Row, focus: DigestFocus): boolean {
  // The row's own classification, never a filter echoed back on it (queriedNaics; Codex review of #3544).
  const codes = classCodes(row);
  if (focus.codes.some((c) => codes.includes(c))) return true;
  const where = `${workPlaces(row)} ${officeText(row)}`;
  const what = tradeText(row);
  return focus.words.some((w) => hasWord(what, w) && !hasWord(where, w));
}

interface DigestRow { id: string; line: string; score: number; office: string | null; order: number; placeFit: boolean }

function digestRow(row: Row, order: number, focus: DigestFocus): DigestRow | null {
  const json = JSON.stringify(row);
  const id = recordIdsIn(json.replace(/CONT_(?:AWD|IDV)_[A-Za-z0-9_-]+/g, ' '))[0];
  if (!id) return null;
  // Within a kind, the buying office's own field before agency / department, and where the work is done before any
  // other place; a company's own address is never shown as the place (Neon review of #3544).
  const pri = (k: string, kind?: string) => ((kind === 'office' && SPECIFIC_OFFICE.test(k)) || (kind === 'place' && WORK_PATH.test(k)) || (kind === 'code' && !/desc/i.test(k)) ? 0 : 1);
  const own = fields(row);
  // An id found only inside a list in the row (a buying office's example_awards[]) is an example, not this row: the
  // row's dollars and dates are the office's totals, so they are never shown beside that id (Codex review of #3544).
  const example = !recordIdsIn(own.map(([, v]) => v).join(' ').replace(/CONT_(?:AWD|IDV)_[A-Za-z0-9_-]+/g, ' '))
    .some((x) => x.replace(/-/g, '').toUpperCase() === id.replace(/-/g, '').toUpperCase());
  const fs = own.map(([k, v]) => ({ k, v, kind: kindOf(k) })).sort((a, b) => pri(a.k, a.kind?.kind) - pri(b.k, b.kind?.kind));
  const picked = new Map<string, string[]>();
  if (example) picked.set('title', ['example award of this office']);
  for (const { k, v, kind } of fs) {
    if (SKIP.test(k) || v.replace(/-/g, '').toUpperCase() === id.replace(/-/g, '')) continue;
    if (!kind || (kind.kind === 'place' && COMPANY_PATH.test(k))) continue;
    if (example && (kind.kind === 'value' || kind.kind === 'dates')) continue;
    const have = picked.get(kind.kind) ?? [];
    if (have.length >= kind.max) continue;
    const label = kind.kind === 'value' ? money(v) : kind.kind === 'dates' ? `${k.replace(/^.*\./, '')} ${dateText(v)}` : clip(v, kind.kind === 'title' ? 80 : 50);
    if (!have.includes(label)) have.push(label);
    picked.set(kind.kind, have);
  }
  const parts = [id, ...KINDS.flatMap((x) => (picked.get(x.kind)?.length ? [picked.get(x.kind)!.join('; ')] : []))];
  // Fit to the question: place and office words count most, then trade codes, then any other mention.
  const work = workPlaces(row);
  const where = [work, ...(picked.get('office') ?? []), ...(picked.get('title') ?? [])].join(' ');
  let score = 0;
  for (const w of focus.words) if (hasWord(json, w)) score += hasWord(where, w) ? 3 : 1;
  // The state counts where the work is done, never the company's address.
  const states = workStates(row);
  for (const s of focus.states) if (states.has(s)) score += 2;
  const codes = classCodes(row);
  for (const c of focus.codes) if (codes.includes(c)) score += 3;
  const compact = id.replace(/-/g, '').toUpperCase();
  const office = officeOf(compact);
  // The record is where the customer works: a question word in where the work is done or in its office name, or the
  // question's state where the work is done. Never the recipient's address (Codex review of #3544: a Florida-based
  // company working in Alabama is not a Florida lead), and every work place counts, not only the two shown.
  const placeFit = placeFitOf(row, focus);
  return { id, line: parts.join(' | '), score, office, order, placeFit };
}

/**
 * The digest header for one tool result, or null when the result is small, not JSON, or not a list of records.
 * The caller puts the full result after it.
 */
export function digestResult(tool: string, content: string, focus: DigestFocus): string | null {
  if (!content || content.length < DIGEST_FROM_CHARS) return null;
  let data: unknown;
  try { data = JSON.parse(content); } catch { return null; }
  const rows = recordRows(data);
  if (rows.length < DIGEST_MIN_ROWS) return null;
  const seen = new Set<string>();
  const list: DigestRow[] = [];
  rows.forEach((r, i) => {
    const d = digestRow(r, i, focus);
    if (!d || seen.has(d.id)) return;
    seen.add(d.id);
    list.push(d);
  });
  if (list.length < DIGEST_MIN_ROWS) return null;
  // Best fit first; the tool's own order breaks ties (it is already sorted by date or value).
  const ranked = [...list].sort((a, b) => b.score - a.score || a.order - b.order);
  const top = ranked.slice(0, DIGEST_TOP_ROWS);
  const rest = ranked.slice(DIGEST_TOP_ROWS);
  const offices = new Map<string, number>();
  for (const d of list) if (d.office) offices.set(d.office, (offices.get(d.office) ?? 0) + 1);
  const officeLine = [...offices.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12).map(([o, n]) => `${o} (${n})`).join(', ');
  const listed = rest.slice(0, DIGEST_MAX_IDS).map((d) => d.id);
  const more = rest.length - listed.length;
  return [
    `[Digest of this ${tool} result: ${list.length} records. The ${top.length} that best fit the question come first, one line each; every record, with all its fields, is in the full result below.]`,
    ...top.map((d, i) => `${i + 1}. ${d.line}`),
    ...(listed.length ? [`Other records in this result: ${listed.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`] : []),
    ...(officeLine ? [`Buying office codes these records come from (records each): ${officeLine}.`] : []),
    '[Full result]',
  ].join('\n');
}

// ---- leads: buying offices the results point to ---------------------------------------------------------------------

/** A buying office that this turn's results tie to the customer's place, and that no search has used yet. */
export interface OfficeLead { office: string; records: number; example: string }

/** Call arguments that search a whole buying office. */
const USED_OFFICE_ARG = /(piid_?prefix|dodaac|office)/i;

/** A field that holds an office code (the last key, so office_code_type is not one); the value has a digit. */
const OFFICE_FIELD = /(^|\.)(dodaac|office_?code|contracting_?office_?id|awarding_?office_?code)$/i;

/**
 * Buying offices worth a search of their own (Eric 2026-12-20, priority 3: "follow verified leads discovered during
 * research"). A lead is verified when a returned record shows it: an office code (the first six characters of a
 * contract number, or a DoDAAC / office-code field) on records whose place or office matches the question. In the
 * Dec 20 misses Fable searched these offices by code (FA3016 at JBSA, W91151 at Fort Hood, 80KSC at Kennedy) and
 * Haiku, with the same codes in its own results, never did. An office already used in any call's arguments is done.
 */
export function officeLeads(
  calls: ReadonlyArray<{ tool: string; result_excerpt: string; is_error?: boolean; args?: unknown }>,
  focus: DigestFocus,
  max = 2,
): OfficeLead[] {
  // An office is searched when a call filtered by it (piid_prefix, dodaac, an office code), never because one award's
  // own number was opened (get_award_detail W9115123P0000 is not a search of W91151; Codex review of #3544).
  const searched: string[] = [];
  const walk = (v: unknown, key: string, depth: number) => {
    if (depth > 4 || v == null) return;
    if (Array.isArray(v)) { for (const x of v) walk(x, key, depth + 1); return; }
    if (typeof v === 'object') { for (const [k, x] of Object.entries(v as Row)) walk(x, k, depth + 1); return; }
    if (USED_OFFICE_ARG.test(key)) searched.push(String(v).toUpperCase().replace(/[-_\s]/g, ''));
  };
  for (const c of calls) if (!c.is_error) walk(c.args, '', 0);
  const used = (office: string) => searched.some((v) => v.startsWith(office));
  const count = new Map<string, OfficeLead>();
  const trade = new Set<string>();
  let anyTrade = false;
  const add = (office: string, example: string, tradeFit: boolean) => {
    if (used(office)) return;
    const e = count.get(office) ?? { office, records: 0, example };
    e.records++;
    count.set(office, e);
    if (tradeFit) trade.add(office);
  };
  for (const c of calls) {
    if (c.is_error) continue;
    let data: unknown;
    try { data = JSON.parse(c.result_excerpt); } catch { continue; }
    recordRows(data).forEach((r, i) => {
      const d = digestRow(r, i, focus);
      const codes = fields(r).filter(([k, v]) => OFFICE_FIELD.test(k) && /^[A-Z0-9]{6}$/i.test(v) && /\d/.test(v) && /[A-Z]/i.test(v)).map(([, v]) => v.toUpperCase());
      // A row with no record number (an office with no example award) is judged by the same work-place rule.
      const fit = d ? d.placeFit : placeFitOf(r, focus);
      if (!fit) return;
      const offices = new Set([...(d?.office ? [d.office] : []), ...codes]);
      const tf = tradeFitOf(r, focus);
      if (tf) anyTrade = true;
      for (const o of offices) add(o, d?.id ?? o, tf);
    });
  }
  // When the results show the trade at all, an office is a lead only if one of its records here is the trade
  // (step 13, AP7: 80NSSC / 80MSFC and a $4K launch traffic-control vendor were leads for a fire-protection plan).
  return [...count.values()].filter((l) => !anyTrade || trade.has(l.office)).sort((a, b) => b.records - a.records || a.office.localeCompare(b.office)).slice(0, max);
}

/** A record the draft leaves out, in the shape of the evidence ledger (features.ts LedgerItem). */
export interface KeyRecord { id: string; tool: string; context: string; score: number }
export const KEY_RECORDS_MAX = 5;

/**
 * Key records (feature key_records): the records this turn's results hold that match the customer's place and trade
 * but are not in the draft, best fit first. In step 13 (Dec 21), the digest and leads raised retrieval (Fable's cited
 * records never retrieved 18 -> 12) but use stayed flat (5 -> 6): at Fort Hood the plan named W91151 and W9126G and
 * their contacts but none of the awards behind them. A record the draft already names (either its short number or the
 * long IDV form) is used.
 */
export function keyRecords(
  draft: string,
  calls: ReadonlyArray<{ tool: string; result_excerpt: string; is_error?: boolean }>,
  focus: DigestFocus,
  max = KEY_RECORDS_MAX,
): KeyRecord[] {
  const cited = draft.replace(/[-_\s]/g, '').toUpperCase();
  const best = new Map<string, KeyRecord & { order: number }>();
  let order = 0;
  for (const c of calls) {
    if (c.is_error) continue;
    let data: unknown;
    try { data = JSON.parse(c.result_excerpt); } catch { continue; }
    recordRows(data).forEach((r, i) => {
      const d = digestRow(r, i, focus);
      if (!d || !d.placeFit || !tradeFitOf(r, focus)) return;
      const k = d.id.replace(/[-_]/g, '').toUpperCase();
      if (cited.includes(k)) return;
      const cur = best.get(k);
      // The line without its leading id (a line that is only the id has no context; Neon nit on #3544).
      const context = d.line.startsWith(`${d.id} | `) ? d.line.slice(d.id.length + 3) : '';
      if (!cur) best.set(k, { id: d.id, tool: c.tool, context, score: d.score, order: order++ });
      else if (d.score > cur.score) Object.assign(cur, { tool: c.tool, context, score: d.score });
    });
  }
  return [...best.values()].sort((a, b) => b.score - a.score || a.order - b.order).slice(0, max)
    .map(({ id, tool, context, score }) => ({ id, tool, context, score }));
}

/** The one continuation that sends the model to the leads it found, in the shape of the other harness steps. */
export function leadsStep(leads: OfficeLead[], draft: string): string {
  return [
    'Mindy lead check: your own results point to buying offices near the customer that no search has used yet. Search each one by its code before the plan is final:',
    ...leads.map((l) => `- Office ${l.office} (${l.records} of the records you found, e.g. ${l.example}): search_past_contracts with piid_prefix "${l.office}" (the trade's 4-digit NAICS group, the last three years, limit 40), and search_federal_contacts with dodaac "${l.office}".`),
    'Use what they return where it changes a move (a recent award and its holder, a contracting officer, an order ending soon), and say why in one line. If nothing changes, keep the moves.',
    'Then return your answer. Your current draft is below.',
    '--- CURRENT DRAFT ---', draft, '--- END DRAFT ---',
  ].join('\n');
}

/** Search-argument method for action plans (feature `search_args`), filled in from the question. */
export function searchArgsMethod(focus: DigestFocus): string {
  const st = focus.states.length ? focus.states.join(', ') : null;
  return [
    'How to search for this plan (the arguments matter more than the number of calls):',
    `- Where the work is: ${st ? `${st}. ` : ''}Search by place of performance: the state with state_scope "pop" on search_past_contracts and search_idv_contracts, and the state on get_expiring_contracts and search_federal_events.`,
    '- Who buys it: find the buying office for the city or installation in the question first (get_buying_offices with the city or installation and the state), then search that office by its code: search_past_contracts with piid_prefix set to the code (the first six characters of its contract numbers, such as W91151 or FA3016) and search_federal_contacts with dodaac set to the code.',
    '- What it is: search by the 4-digit NAICS group (5415, 5617, 2382; 23 for construction) and also by the PSC service code, not only a list of 6-digit codes. Use an exact 6-digit code only when the customer named it.',
    '- Keywords: one or two short words of at most 10 letters each (janitorial, HVAC, fire alarm), never a phrase or a sentence.',
    '- List size: ask for at least 40 rows (limit) on past-award and expiring-contract searches for the place.',
    '- What is coming: call search_federal_events for the buying agency (and the state) with months_ahead 9, and get_agency_forecasts with the 4-digit NAICS group.',
    '- Related awards: open (get_award_detail) the award your plan leans on most; its parent vehicle and its orders are leads.',
  ].join('\n');
}
