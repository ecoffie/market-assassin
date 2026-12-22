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

/** Words a notice uses for itself. */
const SELF = '(?:posting|notice|announcement|solicitation|synopsis|opportunity|requirement|rfp|rfq|rfi|request\\s+for\\s+(?:proposals?|quot(?:e|ations?)))';
/** A solicitation-number-shaped token (W912EP27RA009, 1240BG27Q0004, 36C25926Q0123, FA8101-26-R-0001). */
const SOL_TOKEN = '([A-Z0-9][A-Z0-9-]{5,}[A-Z0-9])';

const NO_LONGER_VALID = new RegExp(`\\b(?:this|the)\\s+${SELF}\\s+is\\s+no\\s+long(?:er)?\\s+valid\\b`, 'i');
const WITHDRAWN_SELF = new RegExp(`\\b(?:this|the)\\s+${SELF}\\s+(?:is\\s+(?:hereby\\s+)?|has\\s+been\\s+)withdrawn\\b`, 'i');
const CANCEL_THIS = new RegExp(
  `\\b(?:this|the)\\s+${SELF}\\s+(?:is|has\\s+been|was|will\\s+be|has\\s+to\\s+be|is\\s+being)\\s+(?:hereby\\s+)?cancell?ed\\b`,
  'i',
);
const CANCEL_NUMBERED = new RegExp(
  `\\b(?:solicitation|notice|rfp|rfq|rfi)\\s+(?:number\\s+|no\\.?\\s*|#\\s*)?${SOL_TOKEN}\\s+(?:is|has\\s+been|was|will\\s+be|has\\s+to\\s+be|is\\s+being)\\s+(?:hereby\\s+)?cancell?ed\\b`,
  'i',
);
const REPLACED_BY = new RegExp(
  `\\b(?:replaced?|superseded)\\s+(?:with|by)\\s+(?:(?:a\\s+)?new\\s+)?(?:solicitation|notice|rfp|rfq)?\\s*(?:number\\s+|no\\.?\\s*|#\\s*)?${SOL_TOKEN}`,
  'i',
);
const REPLACED_THIS = new RegExp(`\\b(?:this|the)\\s+${SELF}\\s+(?:is|has\\s+been|will\\s+be)\\s+(?:replaced|superseded)\\b`, 'i');
/** Restriction must name a vehicle, so "limited to small business concerns" never matches. */
const RESTRICTED = new RegExp(
  '\\b(?:restricted|limited)\\s+to\\s+(?:only\\s+)?(?:those\\s+|the\\s+)?(?:approved\\s+|current\\s+|existing\\s+|eligible\\s+)?'
  + '(?:companies|contractors|vendors|holders|awardees|offerors|firms|sources)\\b[^.;]{0,160}?'
  + '\\b(?:BPAs?|blanket\\s+purchase\\s+agreements?|IDIQs?|MATOCs?|MACCs?|SATOCs?|GWACs?|multiple[\\s-]award|'
  + 'contract\\s+holders|pool|GSA\\s+schedule|federal\\s+supply\\s+schedule|MAS\\b)',
  'i',
);
const SOLE_SOURCE = /\b(?:intends?|intent|intention|proposes?)\s+to\s+(?:award|issue|negotiate|enter\s+into|procure|solicit)\b[^.;]{0,140}?\bsole[\s-]source\b|\bsole[\s-]source\b[^.;]{0,60}?\b(?:award|contract|purchase\s+order|basis)\b[^.;]{0,80}?\bto\s+[A-Z]/i;
const NOT_A_SOLICITATION = /\bthis\s+is\s+not\s+a\s+(?:solicitation|request\s+for\s+(?:proposals?|quot(?:e|ations?)))\b/i;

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
  // SAM sometimes stores only the link to the description endpoint.
  if (/^https?:\/\/\S+$/i.test(t)) return null;
  return t;
}

/**
 * Read the notice's own text. `solicitationNumber` is this notice's number: a cancel sentence that names a different
 * number is about another solicitation and is ignored.
 */
export function readNoticeText(
  description: string | null | undefined,
  solicitationNumber: string | null | undefined,
): NoticeTextStatus {
  const text = readableText(description);
  if (!text) return UNAVAILABLE;
  const own = normSol(solicitationNumber);
  const findings: NoticeTextFinding[] = [];
  const add = (reason: NoticeTextReason, m: RegExpExecArray | null, extra: Partial<NoticeTextFinding> = {}) => {
    if (!m) return;
    findings.push({ reason, quote: sentenceAround(text, m.index, m.index + m[0].length), ...extra });
  };

  add('no_longer_valid', NO_LONGER_VALID.exec(text) ?? WITHDRAWN_SELF.exec(text));

  let cancel = CANCEL_THIS.exec(text);
  if (!cancel && own) {
    const re = new RegExp(CANCEL_NUMBERED.source, 'gi');
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (normSol(m[1]) === own) { cancel = m; break; }
    }
  }
  add('canceled', cancel);

  // A replacement counts when it is stated about this notice: in the same sentence as this notice's own cancel, or
  // with "this solicitation" as the subject. The replacement must be a different number.
  const replaceSearch = (from: string): RegExpExecArray | null => {
    const re = new RegExp(REPLACED_BY.source, 'gi');
    for (let m = re.exec(from); m; m = re.exec(from)) {
      if (normSol(m[1]) && normSol(m[1]) !== own) return m;
    }
    return null;
  };
  if (cancel) {
    const sentence = sentenceAround(text, cancel.index, cancel.index + cancel[0].length, 10_000);
    const r = replaceSearch(sentence);
    if (r) findings.push({ reason: 'replaced', quote: sentenceAround(text, cancel.index, cancel.index + cancel[0].length), replaced_by: r[1].toUpperCase() });
  }
  if (!findings.some((f) => f.reason === 'replaced')) {
    const self = REPLACED_THIS.exec(text);
    if (self) {
      const sentence = sentenceAround(text, self.index, self.index + self[0].length, 10_000);
      const r = replaceSearch(sentence);
      findings.push({ reason: 'replaced', quote: sentenceAround(text, self.index, self.index + self[0].length), ...(r ? { replaced_by: r[1].toUpperCase() } : {}) });
    }
  }

  add('restricted_to_holders', RESTRICTED.exec(text));
  add('sole_source', SOLE_SOURCE.exec(text));
  add('not_a_solicitation', NOT_A_SOLICITATION.exec(text));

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
