/**
 * GAO protest outcome test: the answer key and the model's input, both cut from one published decision.
 *
 * A GAO decision has a fixed shape: DIGEST (states the outcome), DECISION (an opening paragraph naming
 * the protester, agency and solicitation and stating the protester's arguments, then a one-line ruling
 * such as "We deny the protest."), BACKGROUND (the procurement facts), DISCUSSION (GAO's reasoning).
 *
 *   ANSWER KEY  GAO's own ruling line, cross-checked against the closing ruling just above the General
 *               Counsel's signature ("The protest is denied."). When the two disagree, or either is
 *               missing, the case is excluded and counted, never guessed. (Measured 2026-12-06 on the
 *               pinned dataset: 3,577 agree, 7 disagree. The DIGEST is not used: its items often state a
 *               holding with no ruling verb, or say "sustained" hypothetically.)
 *   INPUT       the opening paragraph (ruling line removed) + BACKGROUND, cut before DISCUSSION. That is
 *               what a protester knows when filing: the facts and its own arguments. The input is then
 *               scanned for words that state or hint at GAO's ruling; a hit excludes the case and is
 *               counted. This follows the "facts section" design used for court-outcome prediction.
 *
 * Only protests are kept. Requests for reconsideration and requests for protest costs are a different
 * question ("grant the request") and are excluded by name.
 */

export type Outcome = 'sustained' | 'denied' | 'dismissed';
export const OUTCOMES: readonly Outcome[] = ['sustained', 'denied', 'dismissed'];

export type Exclusion =
  | 'no_decision_header'
  | 'not_a_protest'
  | 'no_ruling_line'
  | 'no_closing_ruling'
  | 'ruling_closing_disagree'
  | 'facts_too_short'
  | 'facts_leak';

export interface LabeledDecision {
  outcome: Outcome;
  /** "in part" rulings: true when the ruling names more than one disposition (e.g. deny in part, dismiss in part). */
  mixed: boolean;
  ruling_line: string;
  facts: string;
  facts_truncated: boolean;
}

export type LabelResult =
  | { ok: true; value: LabeledDecision }
  /** outcome: GAO's ruling when it was read before the case was excluded, so exclusions can be counted per outcome. */
  | { ok: false; reason: Exclusion; detail?: string; outcome?: Outcome };

// "We deny ..." (present tense: "We sustained the protest ..." recounts an earlier decision) or "The protest is denied".
const RULING_LINE =
  /^(?:accordingly,\s+|for the reasons? (?:discussed|stated|set forth) (?:above|below),?\s+)?(?:we (?:\w+ ){0,2}?(?:sustain|deny|dismiss)\b|the protests? (?:is|are) (?:\w+ )?(?:sustained|denied|dismissed)\b)[^\n]{0,240}$/i;
// Main verbs only: "no basis to sustain" (an infinitive after "to") is not a ruling.
const VERB = /(?<!\bto\s)(?<!\bto\s\w+\s)\b(sustain(?:ed)?|den(?:y|ied)|dismiss(?:ed)?)\b/gi;
/** Reconsideration, costs and advisory requests: named in the case title, or the opening asks for one. */
const NOT_PROTEST_TITLE = /--\s*(?:reconsideration|costs?|advisory opinion|modification of remedy|request for)/i;
const REQUEST_VERB = /\brequests?\b[^.]{0,60}\b(?:reconsider(?:ation)?|recommend|reimburse(?:d|ment)?)\b/i;
const PROTEST_VERB = /\b(?:protests?|challenges?)\s+(?:the|a|an|its|that|this|these|those|any|award|agency|[A-Z])/;

/** Dispositions named in one ruling sentence, by priority: any sustained ground makes the decision sustained (GAO's own count). */
export function dispositions(sentence: string): Outcome[] {
  const found = new Set<Outcome>();
  for (const m of sentence.matchAll(VERB)) {
    const v = m[1].toLowerCase();
    found.add(v.startsWith('sustain') ? 'sustained' : v.startsWith('den') ? 'denied' : 'dismissed');
  }
  return OUTCOMES.filter((o) => found.has(o));
}

function firstSentence(line: string): string {
  const m = line.match(/^.*?\.(?=\s|\[|\d|$)/);
  return (m ? m[0] : line).trim();
}

/** Words that state or hint at GAO's ruling on THIS protest. A hit in the input excludes the case. */
// Conservative: "sustain" or "dismiss" anywhere, including an earlier round's, excludes the case.
// Not a leak: "corrective action", which nearly always describes an earlier round the protester already knew.
export const LEAK_PATTERNS: readonly RegExp[] = [
  /\bsustain(?:s|ed|ing|able)?\b/i,
  /\bwe (?:deny|dismiss|conclude|find|agree|disagree|recommend)\b/i,
  /\bprotests? (?:is|are) (?:denied|dismissed|granted)\b/i,
  // Any form of "dismiss": an agency's request or reply for dismissal is a filing made after the protest that
  // points at the ruling, and it is cited in many forms ("Req. for Dismissal", "Reply to Opposition for
  // Dismissal", "motion to dismiss"). An earlier round dismissed as academic is excluded with them, conservatively.
  /\bdismiss(?:al|als|ed|es|ing)?\b/i,
];

export function leakTerms(text: string): string[] {
  return LEAK_PATTERNS.filter((p) => p.test(text)).map((p) => p.source);
}

const FOOTNOTE = /\[\d+\]/g;

/** Cut to at most maxChars at a sentence end. */
function capAtSentence(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  const cut = text.slice(0, maxChars);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.\n'));
  return { text: (end > maxChars * 0.5 ? cut.slice(0, end + 1) : cut).trim(), truncated: true };
}

export interface LabelOptions {
  /** Longest input given to a model, in characters. Default 12,000 (about 3K tokens). */
  maxFactsChars?: number;
  /** Shortest usable input. Default 400. */
  minFactsChars?: number;
}

const CLOSING_SENTENCE =
  /(?:^|[.!?]\s+)((?:accordingly,\s+)?(?:we (?:\w+ ){0,2}?(?:sustain|deny|dismiss)\b|the protests? (?:is|are) (?:\w+ )?(?:sustained|denied|dismissed)\b)[^.]*)\./gi;

/** The closing ruling: the last ruling sentence in the few lines above the "General Counsel" signature. */
export function closingRuling(lines: string[], after: number): string | null {
  let sig = -1;
  for (let i = lines.length - 1; i > after; i--) if (/^(?:Acting )?General Counsel$/.test(lines[i])) { sig = i; break; }
  if (sig < 0) return null;
  for (let i = sig - 1; i > Math.max(after, sig - 7); i--) {
    const all = [...lines[i].matchAll(CLOSING_SENTENCE)];
    if (all.length) return all[all.length - 1][1];
  }
  return null;
}

export function labelDecision(decisionText: string, opts: LabelOptions & { caseName?: string } = {}): LabelResult {
  const maxChars = opts.maxFactsChars ?? 12_000;
  const minChars = opts.minFactsChars ?? 400;
  const lines = decisionText.split('\n').map((l) => l.trim());

  const di = lines.indexOf('DECISION');
  if (di < 0) return { ok: false, reason: 'no_decision_header' };

  let ri = -1;
  for (let i = di + 1; i < Math.min(lines.length, di + 8); i++) {
    if (/^(BACKGROUND|DISCUSSION)$/.test(lines[i])) break;
    if (RULING_LINE.test(lines[i]) && dispositions(firstSentence(lines[i])).length) { ri = i; break; }
  }
  const opening = lines.slice(di + 1, ri < 0 ? di + 2 : ri).join(' ');
  const requestAt = opening.search(REQUEST_VERB);
  const protestAt = opening.search(PROTEST_VERB);
  if ((opts.caseName && NOT_PROTEST_TITLE.test(opts.caseName)) || protestAt < 0 || (requestAt >= 0 && requestAt < protestAt)) {
    return { ok: false, reason: 'not_a_protest' };
  }
  if (ri < 0) return { ok: false, reason: 'no_ruling_line' };

  const ruling = firstSentence(lines[ri]);
  const fromRuling = dispositions(ruling);
  const closing = closingRuling(lines, ri);
  if (!closing) return { ok: false, reason: 'no_closing_ruling', outcome: fromRuling[0] };
  const fromClosing = dispositions(closing);
  if (!fromClosing.length || fromClosing[0] !== fromRuling[0]) {
    return { ok: false, reason: 'ruling_closing_disagree', detail: `${ruling} || ${closing}`, outcome: fromRuling[0] };
  }

  // Input: opening paragraph + BACKGROUND, stopping at DISCUSSION. Text on the ruling line after its first
  // sentence (some decisions run on into BACKGROUND) is dropped with the ruling.
  const bi = lines.findIndex((l, i) => i > ri && l === 'BACKGROUND');
  const si = lines.findIndex((l, i) => i > ri && l === 'DISCUSSION');
  const background = bi >= 0 ? lines.slice(bi + 1, si > bi ? si : undefined) : [];
  const raw = [opening, ...background].filter(Boolean).join('\n').replace(FOOTNOTE, '').replace(/[ \t]+/g, ' ').trim();
  const capped = capAtSentence(raw, maxChars);
  if (capped.text.length < minChars) return { ok: false, reason: 'facts_too_short', outcome: fromRuling[0] };
  const leaks = leakTerms(capped.text);
  if (leaks.length) return { ok: false, reason: 'facts_leak', detail: leaks.join(' '), outcome: fromRuling[0] };

  return {
    ok: true,
    value: { outcome: fromRuling[0], mixed: fromRuling.length > 1, ruling_line: ruling, facts: capped.text, facts_truncated: capped.truncated },
  };
}
