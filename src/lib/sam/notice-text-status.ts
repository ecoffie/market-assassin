/**
 * What a notice's OWN latest text says about whether it can be bid.
 *
 * `deriveSolicitationStatus` (#1557) reads dates and the archive flag only. SAM keeps a notice active with a future
 * deadline even after the buyer posts a new version whose body says "This posting is no longer valid", "Solicitation X
 * has to be canceled and it will be replace with solicitation Y", or "This procurement is restricted to those approved
 * companies eligible for call orders under the ... BPA". The tools then showed those notices as open and biddable
 * (regression case notice-body-overrides-status, 2026-12-22: FA251827RCNECTS, W912EP27RA009, 1240BG27Q0004).
 *
 * This reads the text of the version it is given (callers pass the LATEST version) and reports what it found, each
 * finding with a quote that is an exact substring of that text. It never guesses:
 *   - text missing, empty or only a link → state 'unavailable' (unknown — not "valid", not "open");
 *   - a cancel / replace sentence counts only when its subject is THIS notice ("this solicitation", or this notice's own
 *     solicitation number). "Solicitation W912EP25R0010 was canceled" inside notice W912EP27RA009 is someone else's.
 *   - "This is not a solicitation" alone is reported but changes nothing: every RFI and sources-sought notice says it,
 *     and those are still worth answering. It is the vehicle restriction or sole-source intent that makes a notice
 *     unbiddable for the customer.
 */
import type { SolicitationStatus } from '@/lib/sam/resolve-solicitation';

export type NoticeTextReason =
  | 'no_longer_valid'
  | 'canceled'
  | 'replaced'
  | 'restricted_to_holders'
  | 'sole_source'
  | 'not_a_solicitation';

export interface NoticeTextFinding {
  reason: NoticeTextReason;
  /** Exact substring of the notice text (one sentence, trimmed). */
  quote: string;
  /** For 'replaced': the solicitation number the notice names as its replacement. */
  replaced_by?: string;
}

export interface NoticeTextStatus {
  /** 'read' = the notice text was present and checked; 'unavailable' = no readable text, so nothing is known. */
  state: 'read' | 'unavailable';
  findings: NoticeTextFinding[];
  /** The notice itself says it is withdrawn: no longer valid, canceled or replaced. */
  withdrawn: boolean;
  /** Open only to existing vehicle holders, or a sole-source intent: not biddable for a customer outside it. */
  restricted: boolean;
}

/** Reasons that mean the notice no longer stands. */
export const WITHDRAWN_REASONS: ReadonlySet<NoticeTextReason> = new Set(['no_longer_valid', 'canceled', 'replaced']);
/** Reasons that mean only named holders / one source can respond. */
export const RESTRICTED_REASONS: ReadonlySet<NoticeTextReason> = new Set(['restricted_to_holders', 'sole_source']);

const UNAVAILABLE: NoticeTextStatus = { state: 'unavailable', findings: [], withdrawn: false, restricted: false };

/** Words a notice uses for itself, after up to three qualifiers ("this combined synopsis/solicitation"). */
const SELF = '(?:[\\w()-]+[\\s/]+){0,3}?(?:posting|notice|announcement|solicitation|synopsis|opportunity|requirement|procurement|rfp|rfq|rfi|request\\s+for\\s+(?:proposals?|quot(?:e|ations?)|information))';
/** A solicitation-number-shaped token: must carry a digit, so "Amendment" or "solicitation" never qualify. */
const SOL_TOKEN = '((?=[A-Z0-9-]*\\d)[A-Z0-9][A-Z0-9-]{5,}[A-Z0-9])';
/** Present / present-perfect withdrawal verbs. Future ("will be") and past ("was") are conditional or history. */
const NOW_VERB = '(?:is|are|has\\s+been|have\\s+been|has\\s+to\\s+be|is\\s+being|is\\s+hereby|are\\s+hereby|has\\s+hereby\\s+been)';

const NO_LONGER_VALID = new RegExp(`\\b(?:this|the)\\s+${SELF}\\s+(?:is|was)\\s+(?:no\\s+long(?:er)?\\s+valid|invalid|void|posted\\s+in\\s+error)\\b`, 'i');
const WITHDRAWN_SELF = new RegExp(`\\b(?:this|the)\\s+${SELF}\\s+${NOW_VERB}\\s+(?:hereby\\s+)?withdrawn\\b`, 'i');
const CANCEL_THIS = new RegExp(`\\b(?:this|the)\\s+${SELF}\\s+${NOW_VERB}\\s+(?:hereby\\s+)?cancell?ed\\b`, 'i');
/** "The purpose of Amendment 0002 is to cancel this solicitation". */
const CANCEL_PURPOSE = new RegExp(`\\bto\\s+cancel\\s+this\\s+${SELF}\\b`, 'i');
/** A headline: the text opens with "Solicitation cancelled." / "CANCELLED - ...". */
const CANCEL_HEADLINE = /^\s*(?:(?:solicitation|notice|rfp|rfq|requirement|posting)\s+)?cancell?ed\b/i;
const CANCEL_NUMBERED = new RegExp(
  `\\b(?:solicitation|notice|rfp|rfq|rfi)\\s+(?:number\\s+|no\\.?\\s*|#\\s*)?${SOL_TOKEN}\\s+${NOW_VERB}\\s+(?:hereby\\s+)?cancell?ed\\b`,
  'i',
);
const REPLACED_BY = new RegExp(
  `\\b(?:replaced?|superseded)\\s+(?:with|by)\\s+(?:(?:a\\s+)?new\\s+)?(?:solicitation|notice|rfp|rfq)?\\s*(?:number\\s+|no\\.?\\s*|#\\s*)?${SOL_TOKEN}`,
  'i',
);
const REPLACED_THIS = new RegExp(`\\b(?:this|the)\\s+${SELF}\\s+${NOW_VERB}\\s+(?:replaced|superseded)\\b`, 'i');
const VEHICLE = '(?:BPAs?|blanket\\s+purchase\\s+agreements?|IDIQs?|MATOCs?|MACCs?|SATOCs?|GWACs?|multiple[\\s-]award|contract\\s+holders|GSA\\s+schedule|federal\\s+supply\\s+schedule|MAS\\b|SeaPort|OASIS|Alliant|CIO-SP|STARS|VETS|SEWP|ITES)';
/** "restricted to ... holders/awardees/approved companies/eligible for call orders" + a vehicle word in the same sentence. */
const RESTRICTED = new RegExp(
  '\\b(?:restricted|limited)\\s+to\\b[^.;]{0,160}?\\b(?:holders|awardees|approved\\s+(?:companies|contractors|vendors|sources)|'
  + '(?:current|existing)\\s+(?:\\w+\\s+){0,2}(?:contractors|vendors|companies|holders)|eligible\\s+for\\s+(?:call|task|delivery)\\s+orders|listed\\s+on\\s+the)\\b',
  'i',
);
/** "Only contractors holding a current MATOC contract are eligible". */
const ONLY_HOLDERS = /\bonly\s+(?:those\s+)?(?:contractors|vendors|firms|companies|offerors|sources)\s+(?:holding|that\s+hold|who\s+hold|on)\b/i;
/** Inside one sentence, allowing the period of "Inc." / "Co." / "LLC." / "Corp.". */
const SENT = '(?:[^.;\\n]|\\.(?=\\S)|(?<=\\b(?:Inc|Co|Corp|Ltd|LLC|L\\.L\\.C|U\\.S|No))\\.)';
const SOLE_SOURCE_INTENT = new RegExp(
  `\\b(?:intends?|intent|intention|proposes?)\\s+to\\s+(?:award|issue|negotiate|enter\\s+into|procure|solicit|sole[\\s-]source)\\b${SENT}{0,160}?\\bsole[\\s-]source\\b`
  + `|\\bintent\\s+to\\s+sole[\\s-]source\\b`,
  'i',
);
/** "sole source award/contract/basis ... to Acme": a noun phrase, so it needs a current-intent check (below). */
const SOLE_SOURCE_AWARD = new RegExp(
  `\\bsole[\\s-]source\\b${SENT}{0,60}?\\b(?:award|contract|purchase\\s+order|basis)\\b${SENT}{0,80}?\\bto\\s+[A-Z]`,
  'i',
);
/** Wording that places a sole-source contract in the past or in the incumbent's present performance, not in this buy. */
const SOLE_SOURCE_HISTORY = /\b(?:awarded|performed|performing|was|were|had\s+been|has\s+been|previously|formerly|originally|currently|existing|incumbent|expiring|expired|in\s+(?:19|20)\d{2}|under\s+(?:a|an|the)\b[^.;]{0,40}?\bcontract)\b/i;
const NOT_A_SOLICITATION = /\bthis\s+is\s+not\s+a\s+(?:solicitation|request\s+for\s+(?:proposals?|quot(?:e|ations?)))\b/i;
/** Wording that makes the event only imagined or recalled ("If this solicitation is canceled", "previously cancelled"). */
const CONDITIONAL = /\b(?:if|unless|should|in\s+the\s+event|may\s+be|could\s+be|would\s+be|previously|prior\s+to|reserves\s+the\s+right)\b/i;
/** Wording that negates the event ("is not an intent to award", "does not ..."); it governs only its own clause. */
const NEGATION = /\b(?:not\s+an?\s+(?:intent|notice)|does\s+not|is\s+not\s+(?:restricted|limited))\b/i;
/** After the matched event, only a condition on it counts; a separate reason or instruction ("because ... does not", "should be disregarded") does not. */
const CONDITION_AFTER = /\b(?:if|unless|in\s+the\s+event|provided\s+that|should\s+(?:funds?|funding|the|any|this|it|there|circumstances|requirements?))\b/i;
/** A clause boundary: a negation before it no longer governs the event after it. */
const CLAUSE_BREAK = /[,;:]|\s(?:but|and|because|however)\s/gi;
const VEHICLE_RE = new RegExp(`\\b${VEHICLE}`, 'i');

/** Start and end of the sentence around [start, end). */
function sentenceBounds(text: string, start: number, end: number): { s: number; e: number } {
  let s = start;
  while (s > 0 && !/[.!?\n]/.test(text[s - 1])) s -= 1;
  let e = end;
  while (e < text.length && !/[.!?\n]/.test(text[e])) e += 1;
  if (e < text.length && text[e] !== '\n') e += 1;
  return { s, e };
}

/**
 * Is the event matched at [start, end) only imagined, recalled or negated? Judged where the words sit: a hedge before
 * the event, a negation in the event's own clause, or a condition after it. Unrelated wording elsewhere in the sentence
 * ("... is cancelled because the Government does not have funding", "... is no longer valid and should be disregarded")
 * does not make a definitive statement conditional.
 */
function isHedgedAt(text: string, start: number, end: number): boolean {
  const { s, e } = sentenceBounds(text, start, end);
  const before = text.slice(s, start);
  if (CONDITIONAL.test(before) || CONDITIONAL.test(text.slice(start, end))) return true;
  let clauseFrom = 0;
  for (const b of before.matchAll(CLAUSE_BREAK)) clauseFrom = (b.index ?? 0) + b[0].length;
  if (NEGATION.test(before.slice(clauseFrom) + text.slice(start, end))) return true;
  return CONDITION_AFTER.test(text.slice(end, e));
}

/** The sentence around [start, end), as an exact substring of `text`, at most `max` chars. */
function sentenceAround(text: string, start: number, end: number, max = 280): string {
  let s = start;
  while (s > 0 && !/[.!?\n]/.test(text[s - 1])) s -= 1;
  let e = end;
  while (e < text.length && !/[.!?\n]/.test(text[e])) e += 1;
  if (e < text.length && text[e] !== '\n') e += 1;
  let quote = text.slice(s, e).trim();
  if (quote.length > max) {
    // Keep the match itself; trim around it.
    const from = Math.max(s, end - max);
    quote = text.slice(from, Math.min(from + max, text.length)).trim();
  }
  return quote;
}

function normSol(v: string | null | undefined): string {
  return String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function readableText(text: string | null | undefined): string | null {
  const t = String(text ?? '').trim();
  if (!t) return null;
  // SAM sometimes stores only the link to the description endpoint, or a placeholder.
  if (/^https?:\/\/\S+$/i.test(t)) return null;
  if (/^(?:description\s+not\s+found|not\s+available|none|n\/a|null|\[\]|\{\})\.?$/i.test(t)) return null;
  return t;
}

/** The first match of `re` (global scan) whose sentence is not hedged and passes `ok`. */
function firstUnhedged(
  text: string,
  re: RegExp,
  ok: (m: RegExpExecArray, sentence: string) => boolean = () => true,
): { m: RegExpExecArray; sentence: string } | null {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (let m = g.exec(text); m; m = g.exec(text)) {
    const sentence = sentenceAround(text, m.index, m.index + m[0].length, 10_000);
    if (!isHedgedAt(text, m.index, m.index + m[0].length) && ok(m, sentence)) return { m, sentence };
    if (m[0].length === 0) g.lastIndex += 1;
  }
  return null;
}

/**
 * Read the notice's own text. `solicitationNumber` is this notice's number: a cancel sentence that names a different
 * number is about another solicitation and is ignored. A sentence that only imagines, negates or recalls the event
 * ("If this solicitation is canceled", "is not an intent to award", "was previously cancelled") never counts.
 */
export function readNoticeText(
  description: string | null | undefined,
  solicitationNumber: string | null | undefined,
): NoticeTextStatus {
  const text = readableText(description);
  if (!text) return UNAVAILABLE;
  const own = normSol(solicitationNumber);
  const findings: NoticeTextFinding[] = [];
  const quoteOf = (m: RegExpExecArray) => sentenceAround(text, m.index, m.index + m[0].length);
  /** A replacement number named in `sentence` that is not this notice's own. */
  const replacementIn = (sentence: string): string | null => {
    const re = new RegExp(REPLACED_BY.source, 'gi');
    for (let m = re.exec(sentence); m; m = re.exec(sentence)) {
      if (normSol(m[1]) && normSol(m[1]) !== own) return m[1].toUpperCase();
    }
    return null;
  };

  const invalid = firstUnhedged(text, NO_LONGER_VALID) ?? firstUnhedged(text, WITHDRAWN_SELF);
  if (invalid) findings.push({ reason: 'no_longer_valid', quote: quoteOf(invalid.m) });

  const cancel = firstUnhedged(text, CANCEL_THIS)
    ?? firstUnhedged(text, CANCEL_PURPOSE)
    ?? (own ? firstUnhedged(text, CANCEL_NUMBERED, (m) => normSol(m[1]) === own) : null)
    ?? firstUnhedged(text, CANCEL_HEADLINE);
  if (cancel) {
    findings.push({ reason: 'canceled', quote: quoteOf(cancel.m) });
    // "Solicitation X has to be canceled and it will be replace with solicitation Y": the replacement is stated in
    // this notice's own cancel sentence.
    const by = replacementIn(cancel.sentence);
    if (by) findings.push({ reason: 'replaced', quote: quoteOf(cancel.m), replaced_by: by });
  }
  if (!findings.some((f) => f.reason === 'replaced')) {
    // "This solicitation has been superseded by W912...": counts only with a real replacement number, never
    // "superseded by Amendment 0001" (an amendment is the same notice).
    const self = firstUnhedged(text, REPLACED_THIS, (_m, sentence) => !!replacementIn(sentence));
    if (self) findings.push({ reason: 'replaced', quote: quoteOf(self.m), replaced_by: replacementIn(self.sentence)! });
  }

  const restricted = firstUnhedged(text, RESTRICTED, (_m, sentence) => VEHICLE_RE.test(sentence))
    ?? firstUnhedged(text, ONLY_HOLDERS, (_m, sentence) => VEHICLE_RE.test(sentence));
  if (restricted) findings.push({ reason: 'restricted_to_holders', quote: quoteOf(restricted.m) });
  const sole = firstUnhedged(text, SOLE_SOURCE_INTENT)
    ?? firstUnhedged(text, SOLE_SOURCE_AWARD, (_m, sentence) => !SOLE_SOURCE_HISTORY.test(sentence));
  if (sole) findings.push({ reason: 'sole_source', quote: quoteOf(sole.m) });
  const notSol = NOT_A_SOLICITATION.exec(text);
  if (notSol) findings.push({ reason: 'not_a_solicitation', quote: quoteOf(notSol) });

  return {
    state: 'read',
    findings,
    withdrawn: findings.some((f) => WITHDRAWN_REASONS.has(f.reason)),
    restricted: findings.some((f) => RESTRICTED_REASONS.has(f.reason)),
  };
}

/**
 * The date status, overridden by the notice's own words. A withdrawn notice is closed whatever its dates say. A
 * restricted notice keeps its date status (its window is real) but is never biddable.
 */
export function statusWithNoticeText(
  dateStatus: SolicitationStatus,
  text: NoticeTextStatus,
): { status: SolicitationStatus; not_biddable: boolean } {
  const status: SolicitationStatus = text.withdrawn && dateStatus === 'open' ? 'closed' : dateStatus;
  return { status, not_biddable: status !== 'open' || text.restricted };
}

/** One plain sentence for a customer-facing tool output, or null when the text changes nothing. */
export function noticeTextNote(text: NoticeTextStatus): string | null {
  if (!text.withdrawn && !text.restricted) return null;
  const f = text.findings.find((x) => WITHDRAWN_REASONS.has(x.reason) || RESTRICTED_REASONS.has(x.reason))!;
  const replaced = text.findings.find((x) => x.reason === 'replaced' && x.replaced_by);
  if (text.withdrawn) {
    return `The latest version of this notice says it no longer stands: "${f.quote}"${replaced ? ` It names ${replaced.replaced_by} as the replacement.` : ''} Do not present it as open or biddable.`;
  }
  return `The latest version of this notice limits who can respond: "${f.quote}" Do not present it as open to the customer unless they hold that vehicle or are that source.`;
}
