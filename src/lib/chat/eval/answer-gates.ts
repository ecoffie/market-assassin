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
const FRESHNESS: ReadonlyArray<RegExp> = [
  /\bas of (?:today|now|this writing|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d|\d{1,2}\/\d|20\d\d|the (?:latest|most recent) (?:data|update|sync))/gi,
  /\b(?:data|records?|information|results?|figures?) (?:is |are )?(?:current|updated|complete) (?:through|as of|to)\b/gi,
  /\bdata through\b/gi,
  /\bretrieved (?:on )?(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|\d)/gi,
  /\blast (?:updated|refreshed|synced|checked)(?: on)? (?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|\d)/gi,
];

export function freshnessViolations(answer: string): string[] {
  const out: string[] = [];
  for (const re of FRESHNESS) for (const m of answer.matchAll(re)) out.push(m[0]);
  return out;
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

function evidencePhones(evidence: string): Set<string> {
  const out = new Set<string>();
  for (const m of evidence.matchAll(PHONE_RE)) out.add(`${m[1]}${m[2]}${m[3]}`);
  // Raw digit runs too ("7035550100", "+17035550100"): tool JSON often stores phones unformatted.
  for (const m of evidence.matchAll(/\+?\d{10,11}\b/g)) out.add(digits10(m[0]));
  return out;
}

export function unsourcedContacts(answer: string, evidence: string, opts: GateOptions = {}): GateViolation[] {
  const allow = new Set((opts.allowContacts ?? []).map((c) => c.toLowerCase()));
  const allowDigits = new Set((opts.allowContacts ?? []).map(digits10).filter((d) => d.length === 10));
  const ev = evidence.toLowerCase();
  const out: GateViolation[] = [];
  for (const m of answer.matchAll(EMAIL_RE)) {
    const e = m[0].toLowerCase().replace(/\.$/, '');
    if (allow.has(e) || FIRST_PARTY.test(e) || ev.includes(e)) continue;
    out.push({ gate: 'unsourced_contact', text: m[0], detail: 'email not in this turn\'s tool evidence' });
  }
  const evPhones = evidencePhones(evidence);
  for (const m of answer.matchAll(PHONE_RE)) {
    const d = `${m[1]}${m[2]}${m[3]}`;
    if (allowDigits.has(d) || evPhones.has(d)) continue;
    out.push({ gate: 'unsourced_contact', text: m[0].trim(), detail: 'phone number not in this turn\'s tool evidence' });
  }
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

const ZERO_RE = /\b(?:0|zero|no)\s+(?:open\s+|active\s+|current\s+|matching\s+)?(?:opportunities|notices|solicitations|recompetes|forecasts|contracts|awards|results)\b|\bnone (?:are |is )?(?:open|available|active)\b|\bnothing (?:is )?(?:open|available)\b/i;
const UNAVAILABLE_RE = /"(?:result_state|status)"\s*:\s*"unavailable"/;
const VERIFIED_ZERO_RE = /"result_state"\s*:\s*"none_found"|"status"\s*:\s*"empty"/;

export function unavailableAsZero(answer: string, evidence: string): GateViolation[] {
  if (!UNAVAILABLE_RE.test(evidence) || VERIFIED_ZERO_RE.test(evidence)) return [];
  const m = answer.match(ZERO_RE);
  return m ? [{ gate: 'unavailable_as_zero', text: m[0], detail: 'a tool returned unavailable and no result is a verified zero: say it could not be checked, not zero' }] : [];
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
