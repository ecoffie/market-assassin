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
/** "superseded by a new notice": another notice or solicitation, with no number named. An amendment is the same notice. */
const REPLACED_BY_UNNAMED = /\b(?:replaced?|superseded)\s+(?:with|by)\s+(?:a|an|another)\s+(?:(?:new|different|replacement|revised|re-?issued|follow-?on)\s+)?(?:notice|solicitation|rfp|rfq|posting)\b/i;
const REPLACED_THIS = new RegExp(`\\b(?:this|the)\\s+${SELF}\\s+${NOW_VERB}\\s+(?:replaced|superseded)\\b`, 'i');
/** Inside one sentence, allowing the period of "Inc." / "Co." / "LLC." / "Corp.". */
const SENT = '(?:[^.;\\n]|\\.(?=\\S)|(?<=\\b(?:Inc|Co|Corp|Ltd|LLC|L\\.L\\.C|U\\.S|No))\\.)';
const VEHICLE = '(?:BPAs?|blanket\\s+purchase\\s+agreements?|IDIQs?|MATOCs?|MACCs?|SATOCs?|GWACs?|multiple[\\s-]award|contract\\s+holders|GSA\\s+schedule|federal\\s+supply\\s+schedule|MAS\\b|SeaPort|OASIS|Alliant|CIO-SP|STARS|VETS|SEWP|ITES)';
/** "restricted to ... holders/awardees/approved companies/eligible for call orders" + a vehicle word in the same sentence. */
const RESTRICTED = new RegExp(
  `\\b(?:restricted|limited)\\s+to\\b${SENT}{0,160}?\\b(?:holders|awardees|approved\\s+(?:companies|contractors|vendors|sources)|`
  + '(?:current|existing)\\s+(?:\\w+\\s+){0,2}(?:contractors|vendors|companies|holders)|eligible\\s+for\\s+(?:call|task|delivery)\\s+orders|listed\\s+on\\s+the)\\b',
  'i',
);
/** "Only contractors holding a current MATOC contract are eligible" / "Only current BPA holders may submit quotes". */
const ONLY_HOLDERS = /\bonly\s+(?:those\s+)?(?:(?:contractors|vendors|firms|companies|offerors|sources)\s+(?:holding|that\s+hold|who\s+hold|on)\b|(?:(?:current|existing|approved)\s+)?(?:[\w-]+\s+){0,3}?(?:holders|awardees)\b)/i;
/** Current intent: "intends to negotiate a sole-source contract with X", "intent to sole source". */
const SOLE_SOURCE_INTENT = new RegExp(
  `\\b(?:intends?|intent|intention|proposes?)\\s+to\\s+(?:award|issue|negotiate|enter\\s+into|procure|solicit|sole[\\s-]source)\\b${SENT}{0,160}?\\bsole[\\s-]source\\b`
  + `|\\b(?:intends?|intent|intention|proposes?|plans?)\\s+to\\s+sole[\\s-]source\\b`,
  'i',
);
/**
 * "... on a sole source basis to Acme": counts only when the sentence is about THIS action, not a past award, and a
 * capitalised recipient follows (RECIPIENT, case-sensitive: "a sole-source award to support these systems" names none).
 */
const SOLE_SOURCE_TO = new RegExp(`\\bsole[\\s-]source\\b${SENT}{0,60}?\\b(?:award|contract|purchase\\s+order|basis)\\b`, 'i');
/** A named recipient after the award phrase: "to" + a capitalised word, in the same sentence. Deliberately not /i. */
const RECIPIENT = new RegExp(`^${SENT}{0,80}?\\bto\\s+[A-Z]`);
/**
 * A definitive statement that THIS action is sole-sourced, with no recipient named: "This requirement will be procured
 * on a sole-source basis", "This procurement is a sole-source acquisition". A negation ("is not a sole-source ...")
 * never matches, and a condition before or right after it hedges it like every other finding.
 */
const SOLE_SOURCE_DEFINITIVE = new RegExp(
  '\\b(?:this|the)\\s+(?:[\\w-]+\\s+){0,2}?(?:requirement|procurement|acquisition|action|effort|purchase|contract)\\s+'
  + '(?:will\\s+be|is\\s+being|is|are)\\s+(?:(?!not\\b|never\\b|no\\b)[\\w-]+\\s+){0,4}?sole[\\s-]sourc(?:e|ed)\\b(?:\\s+(?:basis|procurement|acquisition|award|contract))?',
  'i',
);
/**
 * A qualifier that names ANOTHER notice ("the prior solicitation", "the draft RFP", "the original notice"): its withdrawal
 * is not this notice's (Neon review on #3607). "current" and "existing" are left out: "the current solicitation is
 * cancelled" is this one.
 */
const OTHER_NOTICE = /\b(?:prior|previous|earlier|former|original|draft|old|older|predecessor|preceding|initial)\b/i;
/** A qualifier that names the incumbent or another contract ("the incumbent contract is a sole-source contract"). */
const OTHER_ACTION = /\b(?:prior|previous|earlier|former|original|old|predecessor|preceding|incumbent|existing|current|expiring|legacy|follow-?on)\b/i;
/** A sentence that describes the incumbent or a past award, not the action this notice proposes. */
const HISTORY = /\b(?:awarded|was|were|had|currently|performed|incumbent|previous(?:ly)?|existing|predecessor|background|history|in\s+(?:19|20)\d\d)\b/i;
const NOT_A_SOLICITATION = /\bthis\s+is\s+not\s+a\s+(?:solicitation|request\s+for\s+(?:proposals?|quot(?:e|ations?)))\b/i;
/** A sentence that only imagines or negates the event ("If this solicitation is canceled", "is not an intent to award"). */
const HEDGED = /\b(?:if|unless|should|in\s+the\s+event|may\s+be|could\s+be|would\s+be|previously|prior\s+to|not\s+(?:an?\s+)?(?:intent(?:ion)?s?|notice)|no\s+(?:current\s+)?(?:intent(?:ion)?s?|plans?)|(?:do|does|did|will|shall)\s+not\s+(?:currently\s+|presently\s+)?(?:intend|plan|propose|anticipate)|does\s+not|(?:no\s+longer|not)\s+(?:be\s+)?(?:restricted|limited)|reserves\s+the\s+right)\b/i;
/**
 * A condition right AFTER the disposition ("is cancelled if no offers are received"). Words later in the sentence that
 * explain or follow from it ("... and should be disregarded", "... because the Government does not have funding")
 * never undo a definitive withdrawal.
 */
// "cancelled until/pending further notice" states how long a cancellation lasts, not whether it takes effect (Codex round 5).
const TAIL_HEDGED = /^\s*,?\s*(?:if|unless|in\s+the\s+event|subject\s+to|(?:pending|until)(?!\s+further\s+notice\b))\b/i;
const VEHICLE_RE = new RegExp(`\\b${VEHICLE}`, 'i');
/**
 * "Only ... holders" limits THIS notice unless it recalls who took part before ("Only current BPA holders responded to
 * the previous solicitation"; Codex round 5), named by a past-tense verb right after it. Any other wording ("may bid",
 * "need respond", "are to submit", "are eligible to bid") limits it (Codex rounds 6-7).
 */
/** The words before an intent to sole source place it in the past ("In 2021, the Government issued a notice of ..."). */
// Publication verbs alone ("has issued this notice of intent") describe THIS notice, so they are not history; a year or
// an earlier-procurement word is (Codex round 10 on #3607).
const PAST_INTENT = /\b(?:was|were|had|previous(?:ly)?|prior|earlier|former(?:ly)?|in\s+(?:19|20)\d\d)\b/i;
/** The words before "restricted/limited to" place it in the past or in another procurement. */
const PAST_RESTRICTION = /\b(?:was|were|had\s+been|has\s+been\s+previously|previous(?:ly)?|prior|earlier|former(?:ly)?|predecessor|last\s+(?:solicitation|procurement|acquisition|contract|competition|time))\b/i;
const PAST_PARTICIPATION = /^\s*(?:(?:have|had)\s+)?(?:previously\s+|already\s+|also\s+)?(?:responded|submitted|participated|competed|quoted|offered|received|won|needed|were|was|(?:have|had)\s+bid|bid\s+(?:on|for)\s+(?:the|a)\s+(?:previous|prior|last|original|incumbent|predecessor)\b)\b/i;
/** A negated response instruction in the same clause ("do not need to respond", "may not submit", "will not be considered"). */
const NEGATED_RESPONSE = /^\s*(?:[\w./'’-]+\s+){0,6}?(?:not|never|cannot|no\s+longer|\w+n['’]t)\b/i;
/** The clause after a holder phrase: up to 120 chars, cut at the first sentence or clause end. */
const clauseAfter = (text: string, at: number): string => text.slice(at, at + 120).split(/[.;!?\n]/, 1)[0];

/** Words whose trailing period does not end a sentence ("Corp.", "Inc.", "FAR 15.206" is handled as a decimal). */
const ABBREVIATIONS = new Set([
  'inc', 'corp', 'co', 'ltd', 'llc', 'llp', 'lp', 'plc', 'mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'vs', 'sec', 'secs',
  'para', 'paras', 'ref', 'dept', 'dist', 'gov', 'fed', 'ave', 'blvd', 'approx', 'est', 'fig', 'vol', 'ext', 'tel', 'attn',
  'mfg', 'assn', 'bros', 'amdt', 'mod', 'no', 'nos',
]);

/**
 * Whether text[i] ends a sentence. A period inside a decimal or section number ("FAR 15.206"), after an abbreviation
 * ("Acme Corp.", "Solicitation No. W912...") or inside an initialism ("U.S.", "e.g.") does not.
 */
function endsSentence(text: string, i: number): boolean {
  const c = text[i];
  if (c === '\n' || c === '!' || c === '?') return true;
  if (c !== '.') return false;
  // A period after a period ("Note...", "Acme Inc..") ends the sentence; the token below would end in "." and has no
  // last word to test (Neon review on #3607: this threw on any ellipsis).
  if (text[i - 1] === '.') return true;
  if (/\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? '')) return false;
  const before = text.slice(Math.max(0, i - 24), i);
  const token = /([A-Za-z][A-Za-z.]*)$/.exec(before)?.[1];
  if (!token) return true;
  const lower = token.toLowerCase();
  const word = /[A-Za-z]+$/.exec(token)?.[0];
  if (!word) return true;
  if (word.length === 1) return false;
  if (lower.includes('.') && lower.split('.').every((p) => p.length <= 1)) return false;
  if (ABBREVIATIONS.has(lower)) {
    // "No." is a number marker only before a solicitation-style token; "No." alone can answer a question.
    if (lower === 'no' || lower === 'nos') return !/^\s*[A-Z0-9#-]*\d/.test(text.slice(i + 1, i + 40));
    return false;
  }
  return true;
}

function sentenceStart(text: string, from: number): number {
  let s = from;
  while (s > 0 && !endsSentence(text, s - 1)) s -= 1;
  return s;
}

/** The sentence around [start, end), as an exact substring of `text`, at most `max` chars. */
function sentenceAround(text: string, start: number, end: number, max = 280): string {
  const s = sentenceStart(text, start);
  let e = end;
  while (e < text.length && !endsSentence(text, e)) e += 1;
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
    const end = m.index + m[0].length;
    const sentence = sentenceAround(text, m.index, end, 10_000);
    // The hedge must govern the disposition itself: the sentence up to and including the match, or a condition
    // directly after it. Not anything later in the sentence.
    const start = sentenceStart(text, m.index);
    const governing = text.slice(start, end);
    const tail = text.slice(end, end + 40);
    if (!HEDGED.test(governing) && !TAIL_HEDGED.test(tail) && ok(m, sentence)) return { m, sentence };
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
  /**
   * The replacement `sentence` names. `number` is a solicitation number that is not this notice's own; `hedged` means
   * a condition follows the replacement phrase ("... by a new notice if funds are approved"), so it does not count.
   * The numbered form is checked before the unnamed one: "by a new solicitation W912... if funds" is the same phrase.
   */
  const replacementIn = (sentence: string): { number: string | null; unnamed: boolean; hedged: boolean } => {
    const re = new RegExp(REPLACED_BY.source, 'gi');
    for (let m = re.exec(sentence); m; m = re.exec(sentence)) {
      if (normSol(m[1]) && normSol(m[1]) !== own) {
        return { number: m[1].toUpperCase(), unnamed: false, hedged: TAIL_HEDGED.test(sentence.slice(m.index + m[0].length)) };
      }
    }
    const u = REPLACED_BY_UNNAMED.exec(sentence);
    if (u) return { number: null, unnamed: true, hedged: TAIL_HEDGED.test(sentence.slice(u.index + u[0].length)) };
    return { number: null, unnamed: false, hedged: false };
  };

  // The subject must be THIS notice: "the prior solicitation was posted in error" is about another one.
  const thisNotice = (m: RegExpExecArray) => !OTHER_NOTICE.test(m[0]);
  const invalid = firstUnhedged(text, NO_LONGER_VALID, thisNotice) ?? firstUnhedged(text, WITHDRAWN_SELF, thisNotice);
  if (invalid) findings.push({ reason: 'no_longer_valid', quote: quoteOf(invalid.m) });

  const cancel = firstUnhedged(text, CANCEL_THIS, thisNotice)
    ?? firstUnhedged(text, CANCEL_PURPOSE, thisNotice)
    ?? (own ? firstUnhedged(text, CANCEL_NUMBERED, (m) => normSol(m[1]) === own) : null)
    ?? firstUnhedged(text, CANCEL_HEADLINE);
  if (cancel) {
    findings.push({ reason: 'canceled', quote: quoteOf(cancel.m) });
    // "Solicitation X has to be canceled and it will be replace with solicitation Y": the replacement is stated in
    // this notice's own cancel sentence.
    const by = replacementIn(cancel.sentence);
    if (by.number && !by.hedged) findings.push({ reason: 'replaced', quote: quoteOf(cancel.m), replaced_by: by.number });
  }
  if (!findings.some((f) => f.reason === 'replaced')) {
    // "This solicitation has been superseded by W912..." or "...by a new notice": counts when another notice replaces
    // it, with or without a number named; never "superseded by Amendment 0001" (an amendment is the same notice).
    // A condition after the replacement phrase ("...superseded by a new notice if funds are approved") hedges it.
    const self = firstUnhedged(text, REPLACED_THIS, (m, sentence) => {
      if (!thisNotice(m)) return false;
      const by = replacementIn(sentence);
      return (!!by.number || by.unnamed) && !by.hedged;
    });
    if (self) {
      const by = replacementIn(self.sentence);
      findings.push({ reason: 'replaced', quote: quoteOf(self.m), ...(by.number ? { replaced_by: by.number } : {}) });
    }
  }

  // A restriction recalled from an earlier procurement ("Under the previous solicitation, participation was restricted
  // to existing BPA holders") is not one on this notice (Codex round 8 on #3607).
  const restricted = firstUnhedged(text, RESTRICTED, (m, sentence) => VEHICLE_RE.test(sentence) && !PAST_RESTRICTION.test(text.slice(sentenceStart(text, m.index), m.index)))
    // "Not only existing BPA holders may bid" invites everyone (Neon review on #3607).
    ?? firstUnhedged(text, ONLY_HOLDERS, (m, sentence) => VEHICLE_RE.test(sentence)
      && !/\bnot\s*$/i.test(text.slice(Math.max(0, m.index - 8), m.index))
      && !PAST_PARTICIPATION.test(text.slice(m.index + m[0].length, m.index + m[0].length + 120))
      && !NEGATED_RESPONSE.test(clauseAfter(text, m.index + m[0].length)));
  if (restricted) findings.push({ reason: 'restricted_to_holders', quote: quoteOf(restricted.m) });
  // An intent recalled from an earlier notice ("In 2021, the Government issued a notice of intent to sole source ...")
  // is not this notice's intent (Codex round 9 on #3607).
  const sole = firstUnhedged(text, SOLE_SOURCE_INTENT, (m) => !PAST_INTENT.test(text.slice(sentenceStart(text, m.index), m.index)))
    ?? firstUnhedged(text, SOLE_SOURCE_TO, (m, sentence) => !HISTORY.test(sentence) && RECIPIENT.test(text.slice(m.index + m[0].length)))
    // "The incumbent contract is a sole-source contract" describes another contract, not this action (Neon review).
    ?? firstUnhedged(text, SOLE_SOURCE_DEFINITIVE, (m) => !OTHER_ACTION.test(m[0].split(/\s(?:will|is|are)\s/i, 1)[0]));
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
 * restricted notice keeps its date status (its window is real) but is never biddable. A notice whose text could not be
 * read is 'unknown' (not confirmed open, so not presented as biddable), never open on its dates alone.
 */
export function statusWithNoticeText(
  dateStatus: SolicitationStatus,
  text: NoticeTextStatus,
): { status: SolicitationStatus; not_biddable: boolean } {
  // Unreadable text is unknown, never confirmed: the dates alone cannot say the notice still stands.
  const status: SolicitationStatus = dateStatus === 'open'
    ? (text.withdrawn ? 'closed' : text.state === 'unavailable' ? 'unknown' : 'open')
    : dateStatus;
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
