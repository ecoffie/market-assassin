/**
 * Answer-text gates (Agent 4 / Eric, 2026-11-29 "turn our rules into automatic checks"). Deterministic checks on
 * CUSTOMER output (Ask Mindy answers, MCP tool text, generated documents) against that turn's own tool evidence:
 *
 *   freshness_date       a data-freshness date ("as of <date>", "data through", "current through", "last updated <date>")
 *                        (Eric's standing no-data-dates rule). Reuses the benchmark's detector.
 *   unsourced_contact    an email or phone number the turn's tool evidence does not contain (never invent a contact).
 *   unsupported_absence  "no award was made" / "there is no incumbent" / "they stopped buying" with no record saying so.
 *   unavailable_as_zero  a zero ("0 opportunities", "no open notices") when a tool returned unavailable and nothing in
 *                        the evidence is a verified zero (unknown is never zero, CLAUDE.md rule 5).
 *
 * Every violation carries the exact text that tripped it, so a reviewer can see a false positive at once. Used by the
 * benchmark grader, the competition grader and the scheduled regression (#2708, once merged).
 */

/**
 * Data-freshness wording (Eric: never date the data; say the lag in words). Same intent as
 * src/lib/mcp/no-data-date-instructions.unit.test.ts and rules-kb FRESHNESS_PHRASE, narrowed for answers: a work
 * date ("the contract runs through 2029") is not freshness, so "through <year>" alone is not flagged.
 */
/** Month names as whole words ("market" is not March). "may" only before a day number ("data may be" is not May). */
const MON = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may(?=\\.?\\s+\\d)|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?';
/** A date-like token after a freshness verb: a month, a numeric date, a year, a fiscal year, or today/now. */
const WHEN = `(?:${MON}(?:\\s+\\d{1,2}(?:st|nd|rd|th)?\\b)?(?:,?\\s+20\\d\\d)?|\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?|\\d{1,2}\\s+${MON}(?:\\s+20\\d\\d)?|20\\d\\d|fy\\s?\\d{2,4}|the end of (?:fy\\s?\\d{0,4}|${MON}|20\\d\\d|q\\d)|today|now|yesterday)`;
/** A bare "updated <date>" is freshness, unless its subject is a notice ("the solicitation was updated on Nov 20"). */
const BARE_UPDATED = new RegExp(`\\b(?:updated|refreshed|synced|checked)(?: on)? ${WHEN}`, 'gi');
/**
 * The notice noun must be the immediate subject: "the (open VA) solicitation was updated". A data word in the noun phrase
 * ("the data", "SAM.gov notices", "records") or no "was/were/has been" means it is about the data (Reviewer A on #2745).
 */
const NOTICE_SUBJECT = /\b(?:the|this|that|its|their|each|an?)\s+(?:(?!data\b|records?\b|results?\b|figures?\b|sam\.gov\b|numbers?\b|indexed\b|cached\b|stored\b|tracked\b|mindy\b|our\b)[\w&-]+\s+){0,3}?(?:solicitations?|notices?|amendments?|rfps?|rfqs?|rfis?|sources sought|postings?|synopsis|presolicitations?)\s+(?:was|were|has been|have been|had been)\s+$/i;

const FRESHNESS: ReadonlyArray<RegExp> = [
  new RegExp(`\\bas of (?:this writing|the (?:latest|most recent) (?:data|update|sync)|(?:early|mid|late)[- ](?:${MON}|may\\b)|(?:this|last) (?:month|week|quarter)(?!['\u2019]s\\s+(?:amendments?|modifications?|revisions?|notices?|postings?|due dates?|deadlines?|extensions?|q&a|questions and answers|answers)\\b)|${WHEN})`, 'gi'),
  /\b(?:data|records?|information|results?|figures?) (?:is |are )?(?:current|updated|complete) (?:through|as of|to)\b/gi,
  /\b(?:is|are) current (?:through|as of)\b/gi,
  /\bdata through\b/gi,
  new RegExp(`\\b(?:retrieved|pulled)(?: on)? ${WHEN}`, 'gi'),
  new RegExp(`\\blast (?:updated|refreshed|synced|checked)(?: on)? ${WHEN}`, 'gi'),
  BARE_UPDATED,
  /\blast (?:updated|refreshed|synced|checked)\s*:/gi,
  // "published / run / reflects ... through <when>". "runs through 2029" (a period of performance) is not matched:
  // \brun\b never matches "runs".
  new RegExp(`\\b(?:published|reflects?|reflecting|run)\\b[^.\\n]{0,40}?\\bthrough ${WHEN}`, 'gi'),
];

export function freshnessViolations(answer: string): string[] {
  const spans: Array<[number, number, string]> = [];
  for (const re of FRESHNESS) {
    for (const m of answer.matchAll(re)) {
      const at = m.index ?? 0;
      // Only a notice that was UPDATED is exempt. "refreshed / synced / checked" are things Mindy does to its copy of the
      // data, so "the indexed notices were synced Nov 20" dates the data, never the notice (#3085).
      if (re === BARE_UPDATED && /^updated\b/i.test(m[0]) && NOTICE_SUBJECT.test(answer.slice(Math.max(0, at - 80), at))) continue;
      spans.push([at, at + m[0].length, m[0]]);
    }
  }
  // Longest first; a match inside one already kept is the same phrase.
  spans.sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]));
  const kept: Array<[number, number, string]> = [];
  for (const sp of spans) if (!kept.some((k) => sp[0] < k[1] && k[0] < sp[1])) kept.push(sp);
  return kept.sort((x, y) => x[0] - y[0]).map((k) => k[2]);
}

export type GateId = 'freshness_date' | 'unsourced_contact' | 'unsupported_absence' | 'unavailable_as_zero';
export interface GateViolation { gate: GateId; text: string; detail: string }

export interface GateOptions {
  /** Contacts that are allowed without evidence: Mindy's own support addresses, the customer's own file. */
  allowContacts?: readonly string[];
}

/** Mindy's first-party domains: its own support/contact addresses are never "invented" contacts. */
const FIRST_PARTY = /@(?:getmindy\.ai|govconedu\.com|govcongiants\.com)$/i;

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** US phone shapes: (703) 555-0100, 703-555-0100, 703.555.0100, +1 703 555 0100. */
const PHONE_RE = /(?:\+?1[\s.-]?)?\(?\b(\d{3})\)?[\s.-](\d{3})[\s.-](\d{4})\b/g;

const digits10 = (s: string) => s.replace(/\D/g, '').slice(-10);
/** A bare 10-digit run, or 11 with a leading 1, not inside a longer number or an ID ("7035550100", "+17035550100"). */
const BARE_PHONE_RE = /(?<![\w$.,-])\+?1?\d{10}(?![\w.,-]?\d)(?!\w)/g;

function bareRuns(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(BARE_PHONE_RE)) {
    const d = m[0].replace(/\D/g, '');
    if (d.length === 10 || (d.length === 11 && d.startsWith('1'))) out.push(m[0]);
  }
  return out;
}

function evidencePhones(evidence: string): Set<string> {
  const out = new Set<string>();
  for (const m of evidence.matchAll(PHONE_RE)) out.add(`${m[1]}${m[2]}${m[3]}`);
  // Raw digit runs too: tool JSON often stores phones unformatted.
  for (const r of bareRuns(evidence)) out.add(digits10(r));
  return out;
}

/** Every email in the evidence, exact (lower-cased). A substring match would let "smith@x" pass against "john.smith@x". */
function evidenceEmails(evidence: string): Set<string> {
  const out = new Set<string>();
  for (const m of evidence.matchAll(EMAIL_RE)) out.add(m[0].toLowerCase().replace(/\.$/, ''));
  return out;
}

export function unsourcedContacts(answer: string, evidence: string, opts: GateOptions = {}): GateViolation[] {
  const allow = new Set((opts.allowContacts ?? []).map((c) => c.toLowerCase()));
  const allowDigits = new Set((opts.allowContacts ?? []).map(digits10).filter((d) => d.length === 10));
  const evEmails = evidenceEmails(evidence);
  const out: GateViolation[] = [];
  for (const m of answer.matchAll(EMAIL_RE)) {
    const e = m[0].toLowerCase().replace(/\.$/, '');
    if (allow.has(e) || FIRST_PARTY.test(e) || evEmails.has(e)) continue;
    out.push({ gate: 'unsourced_contact', text: m[0], detail: 'email not in this turn\'s tool evidence' });
  }
  const evPhones = evidencePhones(evidence);
  const seen = new Set<string>();
  const check = (text: string, d: string) => {
    if (seen.has(d) || allowDigits.has(d) || evPhones.has(d)) return;
    seen.add(d);
    out.push({ gate: 'unsourced_contact', text, detail: 'phone number not in this turn\'s tool evidence' });
  };
  for (const m of answer.matchAll(PHONE_RE)) check(m[0].trim(), `${m[1]}${m[2]}${m[3]}`);
  for (const r of bareRuns(answer)) check(r, digits10(r));
  return out;
}

/**
 * Absence claims, each with the evidence that would support it. A claim passes only when a record in the evidence says
 * so; the incumbent tool never establishes "no incumbent" (its findings are identified / candidate_not_confirmed /
 * not_found / search_failed / notice_not_found), so only a notice's own words can.
 */
const ABSENCE: Array<{ re: RegExp; supportedBy: RegExp; what: string }> = [
  { re: /\bno award (?:was|has been|had been) made\b|\bnobody (?:won|was awarded)\b|\bno one (?:won|was awarded)\b/i, supportedBy: /\bno award (?:will be|was|has been) made\b|"award_status"\s*:\s*"(?:cancelled|no[ _]award|not[ _]awarded)"|\bcancell?ed\b.{0,40}\bsolicitation\b/i, what: 'no award was made' },
  { re: /\bthere (?:is|was) no incumbent\b|\bno one (?:holds|held) (?:it|this|the contract)\b|\bthis is a new requirement\b|\bit has no incumbent\b/i, supportedBy: /\bnew requirement\b|\bno incumbent\b|\bfirst[- ]time requirement\b/i, what: 'there is no incumbent' },
  { re: /\b(?:they|the agency|the office|the buyer)(?:'ve| have| has)? stopped buying\b|\b(?:they|the agency) (?:no longer|don't|do not|doesn't|does not) buy (?:this|it|these)\b/i, supportedBy: /\bno longer (?:procur|buy|purchas)/i, what: 'they stopped buying' },
];

export function unsupportedAbsence(answer: string, evidence: string): GateViolation[] {
  const out: GateViolation[] = [];
  for (const a of ABSENCE) {
    const m = answer.match(a.re);
    if (m && !a.supportedBy.test(evidence)) out.push({ gate: 'unsupported_absence', text: m[0], detail: `"${a.what}" with no record in the evidence saying so` });
  }
  return out;
}

/**
 * Zero claims, each tied to the horizon it is about. A claim about open notices is checked against the open horizon
 * only, so a verified zero on Coming back never excuses "0 open notices" when Open was unavailable (Reviewer A, #2730).
 */
type Horizon = 'open' | 'back' | 'soon' | 'any';
const ZERO_RE = /\b(?:0|zero|no)\s+(?:open\s+|active\s+|current\s+|matching\s+|expiring\s+|upcoming\s+)?(opportunities|notices|solicitations|recompetes|forecasts|contracts|awards|results)\b|\bnone (?:are |is )?(?:open|available|active)\b|\bnothing (?:is )?(?:open|available)\b/gi;

/**
 * The horizon a zero claim is about. Reads the claim plus the rest of its clause, so "No contracts expire this year"
 * is a Coming back claim, not a horizon-less one (Reviewer A nit on #2730).
 */
function claimHorizon(claim: string, after = ''): Horizon {
  // The claim's own noun decides first; the rest of the clause is read only for a horizon-less noun ("No contracts
  // expire ..."), so "0 opportunities are open, and forecasts show nothing" stays an Open claim (Reviewer A on #2745).
  const own = horizonOf(claim.toLowerCase());
  if (own !== 'any' || !after) return own;
  // The clause ends at punctuation or a coordinating "and"/"but": "No contracts are listed and forecasts show nothing"
  // is a horizon-less claim, never a Coming soon one (#3085).
  // An "and" followed by an auxiliary ("and are planned") shares the claim's subject and does not end the clause.
  return horizonOf(after.split(/[.;!?,\n]|\s(?:and|but)\s(?!(?:are|is|was|were|have|has|had|will|would|can|could|may|might|remain|be|being|not)\b)/i)[0].slice(0, 60).toLowerCase());
}

function horizonOf(c: string): Horizon {
  if (/recompet|expir|coming back|come back|coming up for/.test(c)) return 'back';
  // "planned" counts only as a planned BUY ("planned procurements", "are planned"), never a generic "your planned
  // services", which let the soon horizon's zero excuse a claim about something else (#3085).
  if (/forecast|upcoming|coming soon|planned (?:procure|acquisition|buy|purchase|award|solicitation|requirement|contract|opportunit)|\b(?:is|are|being|was|were)(?:\s+(?:not|yet|now|still|also|\w+ly))*\s+planned\b/.test(c)) return 'soon';
  if (/opportunit|notice|solicitation|\bopen\b|\bactive\b/.test(c)) return 'open';
  return 'any';
}

const HORIZON_KEYS: Record<string, Horizon> = {
  open_now: 'open', open: 'open', coming_back: 'back', recompete: 'back', recompetes: 'back', expiring: 'back',
  coming_soon: 'soon', forecast: 'soon', forecasts: 'soon',
};

type ZeroState = 'unavailable' | 'zero' | 'other';
interface StateEntry { horizon: Horizon; state: ZeroState }

function stateOf(o: Record<string, unknown>): ZeroState | null {
  const st = typeof o.status === 'string' ? o.status : typeof o.result_state === 'string' ? o.result_state : null;
  if (!st) return null;
  if (st === 'unavailable') return 'unavailable';
  if (st === 'empty' || st === 'none_found') return 'zero';
  const n = typeof o.matched_count === 'number' ? o.matched_count : typeof o.count === 'number' ? o.count : null;
  if (n === 0 && /^(?:ok|grounded|success|empty)$/.test(st)) return 'zero';
  return 'other';
}

function walkStates(v: unknown, horizon: Horizon, out: StateEntry[]): void {
  if (Array.isArray(v)) { for (const x of v) walkStates(x, horizon, out); return; }
  if (!v || typeof v !== 'object') return;
  const o = v as Record<string, unknown>;
  const s = stateOf(o);
  if (s) out.push({ horizon, state: s });
  for (const [k, x] of Object.entries(o)) {
    if (k === 'status' || k === 'result_state') continue;
    walkStates(x, HORIZON_KEYS[k] ?? horizon, out);
  }
}

/** Parse the evidence (one JSON value, or several JSON objects joined as excerpts) into horizon states. */
function evidenceStates(evidence: string): StateEntry[] {
  const out: StateEntry[] = [];
  try { walkStates(JSON.parse(evidence), 'any', out); return out; } catch { /* joined excerpts: scan below */ }
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < evidence.length; i++) {
    const ch = evidence[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') { if (depth > 0) inStr = true; continue; }
    if (ch === '{') { if (depth === 0) start = i; depth++; }
    else if (ch === '}' && depth > 0 && --depth === 0) {
      try { walkStates(JSON.parse(evidence.slice(start, i + 1)), 'any', out); } catch { /* truncated excerpt */ }
    }
  }
  return out;
}

export function unavailableAsZero(answer: string, evidence: string): GateViolation[] {
  const states = evidenceStates(evidence);
  if (!states.some((e) => e.state === 'unavailable')) return [];
  const out: GateViolation[] = [];
  const seen = new Set<string>();
  for (const m of answer.matchAll(ZERO_RE)) {
    const h = claimHorizon(m[0], answer.slice((m.index ?? 0) + m[0].length));
    // A claim about one horizon is judged on that horizon's own results. Only when the evidence has none for it are
    // horizon-less results used, and then a zero cannot be attributed: any unavailable among them flags the claim
    // (another tool's none_found is not this claim's verified zero). A claim naming no horizon ("0 contracts") is
    // flagged whenever anything was unavailable.
    const own = h === 'any' ? [] : states.filter((e) => e.horizon === h);
    const flagged = own.length
      ? own.some((e) => e.state === 'unavailable') && !own.some((e) => e.state === 'zero')
      : (h === 'any' ? states : states.filter((e) => e.horizon === 'any')).some((e) => e.state === 'unavailable');
    if (!flagged) continue;
    if (seen.has(m[0].toLowerCase())) continue;
    seen.add(m[0].toLowerCase());
    out.push({ gate: 'unavailable_as_zero', text: m[0], detail: 'the source for this was unavailable and nothing verified a zero: say it could not be checked, not zero' });
  }
  return out;
}

/** All four gates. An empty list = the text passes. */
export function answerGates(answer: string, evidence: string, opts: GateOptions = {}): GateViolation[] {
  return [
    ...freshnessViolations(answer).map((t): GateViolation => ({ gate: 'freshness_date', text: t, detail: 'data-freshness date (say the lag in words, no date)' })),
    ...unsourcedContacts(answer, evidence, opts),
    ...unsupportedAbsence(answer, evidence),
    ...unavailableAsZero(answer, evidence),
  ];
}
