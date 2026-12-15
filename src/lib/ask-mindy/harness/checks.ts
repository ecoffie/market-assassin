/**
 * Post-answer checks added after the offline audit of the 2026-12-13 gate re-run (Eric: "fix all the bugs ... so the
 * next run is a confirmation, not exploration"). Each check targets one failure seen in the saved traces, is computed in
 * code from the answer and THIS turn's tool results, and feeds the one claim-fix rewrite (claimFixV2). None calls a model.
 *
 *  - unsupportedIds       r10:R1 run 1: "15JA7523F00000024" stated; the record is 15JA6623F00000024 (a typo'd PIID).
 *  - noneClaimsInListing  r10:R1 runs 1 and 3: an answer that lists records also says "none found" / "returned nothing"
 *                         about one slice; read as a claim that nothing exists while it lists dates in the window.
 *  - missingDataCutoff    r10:R10 run 1: a recent Navy award question answered "not found" without saying which awards the
 *                         Defense reporting delay can hide ("newer than about 90 days"); only where the delay applies.
 *  - ungroundedVehicles   bench:B4 run 2: "a GSA Schedule order" inferred from a GS-prefixed parent id; no tool result
 *                         names the schedule, so the judge marked it an invented entity.
 *  - keyword checks       r10:R6 all runs: derive_company_keywords was called with one NAICS the customer never gave, so
 *                         the warehouse and clerical job titles never came back; the place it excluded was then printed in
 *                         a list line ("Memphis ... excluded").
 */
import { extractDates, extractIds, isNoneClaim } from '@/lib/chat/eval/grade';
import { freshnessViolations } from '@/lib/chat/eval/answer-gates';

const compact = (s: string) => s.toLowerCase().replace(/[-\s]/g, '');

/** Ids in the evidence, for the "did you mean" hint: the evidence id of the same length that differs in 1 or 2 places. */
function nearestId(id: string, evIds: string[]): string | null {
  const a = compact(id);
  for (const e of evIds) {
    const b = compact(e);
    if (b.length !== a.length || b === a) continue;
    let d = 0;
    for (let i = 0; i < a.length && d <= 2; i++) if (a[i] !== b[i]) d++;
    if (d <= 2) return e;
  }
  return null;
}

/** Prefix of an identifier violation. */
export const BAD_ID = 'identifier not in the tool results: ';

/**
 * Contract, order and notice ids in the answer that no tool result (and nothing the customer gave) contains. Uses the
 * grader's own id shapes (extractIds), so a standard number or a fiscal year is not an id.
 */
export function unsupportedIds(answer: string, evidence: string, customerOwn = ''): string[] {
  const ground = compact(`${evidence}\n${customerOwn}`);
  const evIds = extractIds(evidence);
  const out: string[] = [];
  for (const id of extractIds(answer)) {
    if (ground.includes(compact(id))) continue;
    const near = nearestId(id, evIds);
    out.push(`${BAD_ID}${id}${near ? ` (the record shows ${near})` : ''}`);
  }
  return out;
}

/** Prefix of a none-claim inside a listing answer. */
export const NONE_IN_LIST = 'says nothing was found while listing records: ';

/**
 * An answer that lists records (3 or more ids) and also has a sentence claiming none were found. The sentence is
 * usually about one slice ("Arkansas admin support: none found"), but read on its own it says there are no records.
 */
export function noneClaimsInListing(answer: string, type: string, today = new Date()): string[] {
  // Only for "what is coming back / expiring" answers: there a none sentence next to in-window end dates reads as
  // "nothing expires". Elsewhere ("no forecast found for Fort Liberty", "no award date given") it is a plain
  // statement about one search, and flagging it spent the one rewrite on 15 passing answers in the replay.
  if (type !== 'recompete' || !listsRecords(answer, today)) return [];
  // "$46.0 million across 58 awards" is not "0 awards": a decimal zero is dropped before the test.
  return answer.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => s && isNone(s))
    .map((s) => `${NONE_IN_LIST}"${s.slice(0, 160)}"`);
}

/**
 * The answer lists records: 3 or more contract or notice numbers, 3 or more table rows, or 3 or more dates. A listing
 * written without numbers (a table of buyer, incumbent, end date) is still a listing (re-run 3, r10:R1 run 1).
 */
/** A none-claim, where a zero inside a number ("$46.0 million across 58 awards") is not "0 awards". */
const isNone = (s: string) => isNoneClaim(s.replace(/(\d)\.0+\b/g, '$1'));

function listsRecords(answer: string, today = new Date()): boolean {
  if (extractIds(answer).length >= 3) return true;
  // Data rows of markdown tables: pipe rows after each table's separator row ("|---|---", trailing pipe optional), so
  // every table's header is left out, not one per answer (Gemini review of #3411). A row that is itself a none-claim
  // ("| TN | None found |") lists nothing.
  let rows = 0;
  let inTable = false;
  for (const line of answer.split('\n')) {
    if (!/^\s*\|/.test(line)) { inTable = false; continue; }
    if (/^\s*\|[\s|:-]+\|?\s*$/.test(line) && line.includes('-')) { inTable = true; continue; }
    if (inTable && !isNone(line)) rows++;
  }
  if (rows >= 3) return true;
  // Distinct dates from today on, outside none-claim sentences: past awards and the asked window ("between December 13,
  // 2026 and June 13, 2028, no expiring contracts were found") are not a listing.
  const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const listed = answer.split(/(?<=[.!?])\s+|\n+/).filter((x) => x.trim() && !isNone(x)).join('\n');
  const dates = new Set(extractDates(listed).filter((d) => d.getTime() >= start).map((d) => d.toISOString().slice(0, 10)));
  return dates.size >= 3;
}

export const DATA_DATE = 'dates the data: ';

/**
 * Wording that dates Mindy's data ("are current through", "as of", "data through"), banned for customers (Eric: never
 * date the data). Same patterns the grader uses. An order's end date reads as a data date when written "are current
 * through January 31, 2027" (re-run 3, bench:B7 run 3); it is written "current period ends <date>".
 */
export function dataDateWording(answer: string): string[] {
  return freshnessViolations(answer).map((p) => `${DATA_DATE}"${p}"`);
}

export const ROUNDED = 'rounded figure: ';

/** The unit right after a dollar figure: per hour, per month, per year, million, billion, thousand, or none. */
function unitAfter(text: string, at: number): string {
  const t = text.slice(at, at + 16).toLowerCase();
  if (/^\s*(\/\s*(hr|hour)\b|per hour\b|an hour\b|hourly\b)/.test(t)) return 'hour';
  if (/^\s*(\/\s*(mo|month)\b|per month\b|a month\b|monthly\b)/.test(t)) return 'month';
  if (/^\s*(\/\s*(yr|year)\b|per year\b|a year\b|annually\b)/.test(t)) return 'year';
  if (/^\s*(m\b|million\b)/.test(t)) return 'million';
  if (/^\s*(b\b|bn\b|billion\b)/.test(t)) return 'billion';
  if (/^\s*(k\b|thousand\b)/.test(t)) return 'thousand';
  return '';
}

/** The measure a figure is about, read from the words just before it ("market median about $44"). */
const METRIC = /\b(median|average|mean|competitive|aggressive|premium|ceiling|budget|obligated|obligations?|value|total|rate)\b/gi;
const metricsBefore = (text: string, at: number) => new Set([...text.slice(Math.max(0, at - 60), at).matchAll(METRIC)].map((m) => m[1].toLowerCase()));
/** Measure words right after a figure in the same sentence or cell ("about $44 per hour at market median."). */
const metricsAfter = (text: string, at: number) => new Set([...(text.slice(at, at + 40).split(/[\n|]|\.(?:\s|$)/)[0]).matchAll(METRIC)].map((m) => m[1].toLowerCase()));
/** A table cell often drops the unit its column header gives ("| $44.08 |" under "Hourly"): a per-time unit pairs with none. */
const sameUnit = (a: string, b: string) => a === b || (['hour', 'month', 'year'].includes(a) && b === '') || (a === '' && ['hour', 'month', 'year'].includes(b));

/**
 * A dollar figure written rounded ("about $44/hour") where the answer also gives the same measure exactly ("market
 * median $44.08/hr"): the two read as different numbers, and the rounded one can be taken for another price point
 * (re-run 3, r10:R7 run 2). The pair must have the same unit and share a measure word just before each, so "about $44
 * million" next to "$44.08/hr", or two occupations' rates, are not paired (Codex review of #3411).
 */
export function roundedFigures(answer: string): string[] {
  const exact = [...answer.matchAll(/\$(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})\b/g)].map((m) => ({
    value: Number(`${m[1].replace(/,/g, '')}.${m[2]}`), text: m[0], unit: unitAfter(answer, (m.index ?? 0) + m[0].length), metrics: metricsBefore(answer, m.index ?? 0),
  }));
  const out = new Set<string>();
  // "~" is outside \b: it is not a word character, so "\b~" only matched after a letter (Gemini review of #3411).
  for (const m of answer.matchAll(/(?:~|\b(?:about|around|roughly|approximately|nearly|almost))\s*\$(\d{1,3}(?:,\d{3})+|\d+)(?![.,]?\d)/gi)) {
    const n = Number(m[1].replace(/,/g, ''));
    const at = m.index ?? 0;
    const unit = unitAfter(answer, at + m[0].length);
    const metrics = new Set([...metricsBefore(answer, at), ...metricsAfter(answer, at + m[0].length)]);
    // A figure in millions, billions or thousands is never the twin of a plain one: unitAfter must agree, and a scale
    // word on either side ("about $44M", "$44.08 million") makes the units differ.
    const twin = exact.find((e) => Math.round(e.value) === n && sameUnit(e.unit, unit) && [...metrics].some((w) => e.metrics.has(w)));
    if (twin) out.add(`${ROUNDED}"${m[0].trim()}" is ${twin.text} elsewhere in the answer`);
  }
  return [...out];
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const RECENT_WORDS = /\b(last|this|past)\s+(week|month|quarter)\b|\brecent(ly)?\b|\bjust (won|awarded)\b/i;
const AWARD_ASK = /\b(won|win|winner|awarded|award|awards|who (got|holds|has))\b/i;
/** Wording that tells the customer how current the award data is. */
/** "current through <date>" is not one: it dates the data (dataDateWording). */
const CUTOFF = /\bnewer than\b|\bdata cutoff\b/i;

const MONTH_YEAR = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})\b/gi;
const DAY_MS = 86_400_000;

/**
 * The question asks who won an award in a recent period: "last month", "recently", or a named month that ends no more
 * than `days` before `today` (and has started). 180 days for a tool-reported delay, 90 for the Defense fallback.
 */
export function asksRecentAward(question: string, today: Date, days = 180): boolean {
  if (!AWARD_ASK.test(question)) return false;
  if (RECENT_WORDS.test(question)) return true;
  for (const m of question.matchAll(MONTH_YEAR)) {
    const year = +m[2];
    const month = MONTHS.indexOf(m[1].toLowerCase());
    const start = Date.UTC(year, month, 1);
    const end = Date.UTC(year, month + 1, 1) - 1;
    if (start <= today.getTime() && end >= today.getTime() - days * DAY_MS) return true;
  }
  return false;
}

const DEFENSE_BUYER = /\b(navy|naval|army|air force|space force|marine corps|marines|dod|defense|pentagon|usace|army corps|dla|disa|darpa|socom|navfac|navsea|navair|navsup)\b/i;

/** What a tool said about the Defense reporting delay: true (applies or "unknown"), false, or null when none said. */
function toolLag(evidence: string): boolean | null {
  if (/"lag"\s*:\s*\{[^{}]*"applies"\s*:\s*(true|"unknown")/.test(evidence)) return true;
  if (/"lag"\s*:\s*\{[^{}]*"applies"\s*:\s*false/.test(evidence)) return false;
  return null;
}

/**
 * The Defense reporting delay applies here, under the same rule the research prompt gives (LAG_WINDOW_RULES): a tool
 * returned _meta.lag with applies true or "unknown", or the buyer is Defense. A tool that says applies false, or a
 * civilian buyer with no lag returned, gets no delay line (Codex review of #3411).
 */
export function lagApplies(question: string, evidence: string): boolean {
  return toolLag(evidence) ?? DEFENSE_BUYER.test(question);
}

export const NO_CUTOFF = 'recent award question without the reporting-delay window: ';

/**
 * A recent-award question inside the Defense reporting delay, answered without saying which awards may be missing.
 * With a tool-reported delay, any recent period counts; with only a Defense buyer and no _meta.lag, the asked months
 * must fall within the last 90 days (LAG_WINDOW_RULES; a July question in December is outside the delay). The line to
 * add names the window ("newer than about 90 days"), never a data date and never "are not yet published".
 */
export function missingDataCutoff(question: string, answer: string, evidence: string, today: Date): string[] {
  if (CUTOFF.test(answer)) return [];
  const lag = toolLag(evidence);
  const applies = lag === true
    ? asksRecentAward(question, today)
    : lag === null && DEFENSE_BUYER.test(question) && asksRecentAward(question, today, 90);
  return applies ? [`${NO_CUTOFF}add that awards newer than about 90 days may not be published yet`] : [];
}

/** Contract vehicles and programs named by brand. Named only when a tool result (or the customer) names them. */
const VEHICLES: Array<[string, RegExp]> = [
  ['GSA Schedule', /\bGSA Schedules?\b|\bFederal Supply Schedules?\b|\bMultiple Award Schedules?\b|\bGSA MAS\b/i],
  ['SEWP', /\bSEWP\b/i],
  ['OASIS', /\bOASIS\+?/],
  ['Alliant', /\bAlliant\b/],
  ['CIO-SP', /\bCIO-SP\d?\b/i],
  ['STARS', /\b8\(a\) STARS\b|\bSTARS III\b/i],
  ['Polaris', /\bPolaris\b/],
  ['SeaPort', /\bSeaPort(-NxG|-e)?\b/i],
  ['ITES', /\bITES-\w+\b/i],
];

export const BAD_VEHICLE = 'vehicle not named in the tool results: ';

export function ungroundedVehicles(answer: string, groundText: string): string[] {
  const out: string[] = [];
  for (const [name, re] of VEHICLES) if (re.test(answer) && !re.test(groundText)) out.push(`${BAD_VEHICLE}${name}`);
  return out;
}

/** derive_company_keywords results that used a NAICS the customer never gave ("via":"caller"). */
export function keywordsNarrowedByCaller(question: string, results: string[]): boolean {
  if (/\b\d{6}\b/.test(question)) return false;
  return results.some((r) => /"naics_used"\s*:\s*\[[^\]]*"via"\s*:\s*"caller"/.test(r));
}

export const KEYWORDS_RETRY = 'Mindy evidence check: the keyword search was limited to a code the customer did not give, so the job titles for the other kinds of work they named never came back. Call derive_company_keywords once more WITHOUT naics (it infers a code for each kind of work from the description), with the customer\'s words as the description and one capability per kind of work. Then return the answer with the new keywords and job titles.';

export const KEYWORD_STYLE = 'keyword list: ';

/**
 * A keyword answer: no list line may carry a place the tool excluded (places are filters, not keywords), and the job
 * titles the tool returned (occupational_titles) are the keywords buyers write: at least half of the top 8 are listed.
 */
export function keywordAnswerIssues(answer: string, results: string[]): string[] {
  const out: string[] = [];
  const places = new Set<string>();
  const titles: string[] = [];
  for (const r of results) {
    for (const m of r.matchAll(/"locations"\s*:\s*\[([^\]]*)\]/g)) for (const p of m[1].matchAll(/"([^"]+)"/g)) places.add(p[1].toLowerCase());
    const occ = r.match(/"occupational_titles"\s*:\s*\[([\s\S]*?)\]\s*,\s*"excluded_terms"/);
    if (occ) for (const k of occ[1].matchAll(/"keyword"\s*:\s*"([^"]+)"/g)) if (!titles.includes(k[1])) titles.push(k[1]);
  }
  const items = answer.split('\n').filter((l) => /^\s*(\d+[.)]|[-*•])\s+/.test(l)).map((l) => l.toLowerCase());
  const hit = [...places].filter((p) => items.some((l) => l.includes(p)));
  if (hit.length) out.push(`${KEYWORD_STYLE}place names in list lines (${hit.join(', ')}); places are search filters, not keywords, so leave them out of every list line, notes included`);
  const top = titles.slice(0, 15);
  const missing = top.filter((t) => !answer.toLowerCase().includes(t.toLowerCase()));
  if (top.length >= 4 && missing.length > top.length / 2) out.push(`${KEYWORD_STYLE}job titles the tool returned are missing: ${missing.join(', ')}; list every job title the tool returned as a job-title keyword`);
  return out;
}
