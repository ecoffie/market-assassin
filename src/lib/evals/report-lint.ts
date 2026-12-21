/**
 * Report lint (docs/agents/known-traps.md, T9 summary-claims-unchecked): checks a results summary against the data
 * it summarizes before anyone reads it. Eric 2026-12-21: "yes" to a checker that flags
 *   - "never found" for a record some run retrieved (the Tampa VA claim);
 *   - "the main gap is X" when X is not the largest share in the table (the "gap is search" claim);
 *   - a summary with no exclusions line, or no "not worth building" line.
 * It cannot judge whether a share matters: the checklist and review do that.
 *
 * Pure: the caller passes the summary text and the data (records from missForensics, shares from its own table).
 */
import type { RecordFate } from './miss-forensics';
import { FATE_RANK, normId, recordIds } from './miss-forensics';

export interface ReportData {
  /** Per record, its fate across ALL runs (missForensics().records, merged over questions). */
  records: { id: string; fate: RecordFate }[];
  /** The cause / category table the summary draws conclusions from: label → count. */
  shares?: Record<string, number>;
  /** Other words a summary uses for a share label ("search" for never_retrieved). A main-cause claim that names no label or alias is unchecked. */
  aliases?: Record<string, string[]>;
}

/**
 * The words people write for coverage-diff's share labels (Codex on #3547: "gap = SEARCH" named none of
 * retrieved_not_used / never_retrieved / unknown_truncated, so the motivating claim passed).
 */
export const SHARE_ALIASES: Record<string, string[]> = {
  // Only words that name ONE cause: generic words (answer, evidence, use, find, cut) appear in claims about any cause
  // and let a wrong claim pass (break-it pass on #3547).
  never_retrieved: ['search', 'discovery', 'recall'],
  retrieved_not_used: ['retention', 'ranking', 'digest'],
  unknown_truncated: ['truncated'], // stem truncat: truncated, truncation
};

export interface LintIssue {
  rule: 'never-found-contradicted' | 'never-found-unknown' | 'never-found-unverified' | 'main-gap-not-largest' | 'main-gap-unchecked' | 'missing-exclusions' | 'missing-not-worth-building';
  message: string;
  sentence?: string;
}

/**
 * Units to check: sentences, with a list under a heading ("Never retrieved in any run:" or "## Never retrieved", then
 * "- 36C24823P0010", blank lines allowed) read as one unit per item, heading included (Neon on #3547).
 * - A heading is a claim too, split into sentences; only its LAST sentence prefixes the list items (Codex on #3547).
 *   A bullet ending in ':' heads the items under it.
 * - Lines are units on their own: a table row, or two lines with no period, are never merged into one claim. The one
 *   exception is a claim cut off at the line end: a last sentence with no closing punctuation and no record id that
 *   says "never found" or "the main gap is" carries into the next line ("Haiku never found\n36C24823P0010.", Codex on
 *   #3547). An indented line under a bullet continues that bullet.
 */
function sentences(text: string): string[] {
  const out: string[] = [];
  let heading: string | null = null;
  let bullet: string | null = null; // the open list item, so an indented continuation joins it
  let carry = ''; // a claim cut off at the end of the previous line
  const split = (t: string) => t.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
  const closeBullet = () => {
    // Each sentence of an item is its own unit (break-it pass on #3547); the heading prefixes the first.
    if (bullet !== null) split(bullet).forEach((x, i) => out.push(i === 0 && heading ? `${heading} ${x}` : x));
    bullet = null;
  };
  const dangling = (line: string) => {
    if (/[.!?:|]\s*$/.test(line) || line.startsWith('|')) return '';
    const last = split(line).pop() ?? '';
    return !recordIds(last).length && (NEVER.test(last) || MAIN.test(last)) ? last : '';
  };
  /** A line that is structure, not prose: a heading, table row, list item, code fence or label. Never merged into a claim. */
  const structural = (t: string) => /^(?:#{1,6}\s|\||```|(?:[-*•]|\d+[.)])\s)/.test(t) || /:\s*$/.test(t);
  for (const raw of text.replace(/[’‘]/g, "'").split('\n')) {
    const indented = /^\s/.test(raw);
    const plain = raw.replace(/[ \t]+/g, ' ').trim();
    // A cut-off claim joins only a plain prose line; before a blank line or a structural line it stands alone.
    if (carry && (!plain || structural(plain))) { out.push(carry); carry = ''; }
    const line = `${carry} ${plain}`.trim();
    carry = '';
    if (!plain) { closeBullet(); continue; } // a blank line between a heading and its list keeps the heading (break-it pass on #3547)
    const item = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (item) {
      closeBullet();
      if (/:\s*$/.test(item[1])) { out.push(...split(item[1])); heading = split(item[1]).pop() ?? null; continue; }
      bullet = item[1];
      continue;
    }
    if (bullet !== null && indented && !structural(line)) { bullet = `${bullet} ${line}`; continue; }
    closeBullet();
    const md = line.match(/^#{1,6}\s+(.*)$/);
    if (md || /:\s*$/.test(line)) {
      const parts = split(md ? md[1] : line);
      out.push(...parts);
      heading = parts[parts.length - 1] ?? null;
      continue;
    }
    if (line.startsWith('|') || line.startsWith('```')) { heading = null; out.push(line); continue; }
    heading = null;
    const cut = dangling(line);
    if (cut) { out.push(...split(line.slice(0, line.lastIndexOf(cut)))); carry = cut; continue; }
    out.push(...split(line));
  }
  closeBullet();
  if (carry) out.push(carry);
  return out;
}

/** Clauses of a sentence, so "A was retrieved in r1, while B was never retrieved" judges A and B apart. */
const clauses = (s: string) => s
  .split(/;|,\s*(?=(?:while|whereas|but|although|and)\b)|\s+(?=(?:while|whereas)\b)|\s+(?=(?:and|but)\s+\S+\s+(?:was|were|is|are|had|has|got)\b)/i)
  .map((x) => x.trim()).filter(Boolean);

const NEVER = new RegExp([
  '\\bnever\\s+(?:been\\s+)?(?:found|retrieved|surfaced|seen|returned)\\b',
  '\\b(?:was|were|is|are|been)\\s+not\\s+(?:found|retrieved|returned|surfaced)\\b(?!\\s+(?:in|from)\\s+(?:the|its|their)\\s+(?:final\\s+)?(?:answer|write-?up|summary|plan|report|recommendation)s?\\b)', // "36C… was not retrieved" (Neon on #3547)
  '\\bnot\\s+(?:found|retrieved|returned|surfaced|seen)\\s+(?:by|across|in(?!\\s+(?:the|its|their)\\s+(?:final\\s+)?(?:answer|write-?up|summary|plan|report|recommendation)s?\\b))\\b', // "not retrieved in any run", "not found by Haiku"
  '\\bno\\s+run\\s+(?:found|retrieved|returned)\\b',
  "\\b(?:did\\s*not|didn't|failed\\s+to|could\\s*not|couldn't)\\s+(?:ever\\s+)?(?:find|retrieve|surface|return|see)\\b",
  // "missed" claims a retrieval miss, unless negated ("was not missed") or about the answer ("retrieved X but missed it
  // in the final answer" is the retrieved-not-used distinction itself; Codex on #3547).
  "(?<!\\bnot\\s)(?<!n't\\s)(?<!\\bnever\\s)\\bmissed\\b(?!(?:\\s+(?:it|them|this|that|[A-Za-z0-9-]*\\d[A-Za-z0-9-]*))?\\s+(?:in|from)\\s+(?:the|its|their|his|her)\\s+(?:final\\s+)?(?:answer|write-?up|summary|plan|report|recommendation)s?\\s*(?:[.,;:)!?]|$))",
].join('|'), 'i');
const MAIN = /\b(?:main|biggest|largest|primary|dominant)\s+(?:gap|cause|bottleneck|problem|issue|reason)\b|\bthe\s+gap\s+is\b|\bgap\s*(?:=|:|->|→)|\bmostly\s+(?:a|an)\b|\bbottleneck\s+is\b/i;
/** Where a main-cause claim stops: "not", "n't", "rather than". */
const NEGATION = /\bnot\b|n't\b|\brather\s+than\b/i;
/**
 * The forms that always claim ONE cause of the gap ("gap = SEARCH", "the main gap is"): a claim in this form that
 * names no share label is unchecked. Looser forms ("the main reason", "gap:", "mostly a") are judged only when they
 * name a label, because ordinary sentences use them too ("The main reason the VA order matters is its size").
 */
const STRONG_MAIN = /^(?:(?:main|biggest|largest|primary|dominant)\s+(?:gap|cause|bottleneck)|the\s+gap\s+is|gap\s*(?:=|->|→)|bottleneck\s+is)/i;
/** A main-cause claim that says no cause is known yet. Only these words: an empty claim is not "unclear". */
const UNCLEAR = /^\s*(?:(?:is|was|are|were)\s+)?(?:still\s+)?(?:(?:unclear|undetermined)\b|unknown\s*[.!?]*\s*$)/i; // "unknown truncated results" is a cause, not "unknown"
/** "is not X" / "isn't X" right after the phrase: a denial, unless a "but Y" follows (then Y is the claim). */
const DENIAL = /^\s*(?:(?:is|was|are|were)\s+not\b|(?:is|was|are|were)n't\b|not\b)/i;
const EXCLUSIONS = /\bexclud(?:ed|es|ing)\b[^.\n]*\d|\d[^.\n]*\bexclud(?:ed|es|ing)\b/i;
const NOT_WORTH = /\bnot\s+(?:worth|justif(?:y|ied|ies))\b|\bdo(?:es)?\s*n[o']t\s+justify\b|\bdo\s+not\s+build\b|\bdon't\s+build\b|\bnot\s+enough\s+(?:evidence\s+)?to\s+justify\b/i;

/**
 * A share label is named when its HEAD word appears as a whole word: "search" names search_arguments, "retrieved"
 * names retrieved_not_used (Neon on #3547: "The gap is search." slipped through when every word was required, and
 * "used" matched inside "unused"). Plural and -ing/-ed forms of the head count, and so do the label's aliases.
 * Returns where the earliest such word starts, or -1.
 */
function position(sentence: string, label: string, aliases: string[] = []): number {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // custom aliases are text, never regex (Neon on #3547)
  const stem = (w: string) => esc(w.toLowerCase().replace(/(?:ing|ed|es|s)$/, ''));
  const words = label.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  // The head word stands for the label only when it is a content word: "never" (never_retrieved) or "unknown"
  // (unknown_truncated) on their own say nothing about the cause (Neon on #3547: "never using retrieved records" read
  // as never_retrieved). Such labels match their whole phrase ("never retrieved") or an alias.
  const head = words.find((w) => w.length > 2);
  const patterns = [
    ...(head && !STOP_HEAD.test(head) ? [`\\b${stem(head)}(?:s|es|ed|d|ing|ion|ions)?\\b`] : []),
    words.length > 1 ? `\\b${words.map((w) => `${stem(w)}\\w*`).join('[\\s_-]+(?:but\\s+)?')}\\b` : '',
    ...aliases.map((w) => `\\b${stem(w)}(?:s|es|ed|d|ing|ion|ions)?\\b`),
  ].filter(Boolean);
  let at = -1;
  for (const p of patterns) {
    const m = new RegExp(p, 'i').exec(sentence);
    if (m && (at < 0 || m.index < at)) at = m.index;
  }
  return at;
}
/** Head words that are not a cause on their own. */
const STOP_HEAD = /^(?:never|unknown|not|no|non|other|all)$/;

/**
 * Checks one main-cause sentence against the share table. What the sentence CLAIMS is the words after the phrase:
 * parentheses and a comma set-aside are skipped ("The main gap, at 89 records, is search"); "is not X but Y" claims Y;
 * "is not X" alone, "is unclear/unknown", and a bare label ("## Main gap") claim nothing. The claim stops at a
 * negation or clause boundary. Only when nothing follows the phrase does the claim come before it ("Not ranking but
 * leads are the main cause"; Neon on #3547: never when a cause follows). A strong claim the table cannot check (no
 * table, all-zero counts, or a cause with no label) is unchecked, never passed.
 */
function mainCauseIssue(s: string, main: RegExpExecArray, data: ReportData): LintIssue | null {
  const strong = STRONG_MAIN.test(main[0]);
  let rest = s.slice(main.index + main[0].length).replace(/\([^)]*\)/g, ' ').replace(/^(\s*(?:(?:is|was|are|were)\s*)?),[^,]*,/i, '$1 ');
  if (DENIAL.test(rest)) {
    const but = /\bbut\b/i.exec(rest);
    if (!but) return null; // a denial claims nothing
    rest = rest.slice(but.index + but[0].length);
  }
  const claim = rest.split(NEGATION)[0].split(/[,;]|\b(?:and|while|whereas|but|ahead\s+of|over|than|then)\b/i)[0];
  if (UNCLEAR.test(claim)) return null;
  const claimEmpty = !claim.replace(/^\s*(?:is|was|are|were)\b/i, '').replace(/[^\p{L}\p{N}]+/gu, '');
  // The subject of "X is the main reason" (break-it pass on #3547). Only a copula right before the phrase makes the
  // words before it the claim: "Across all ranking runs the main gap is judgment" claims judgment, not ranking (Neon).
  const head = s.slice(0, main.index);
  const copula = /\b(?:is|was|are|were|remains?)\s+(?:the\s+|a\s+|an\s+|our\s+)?$/i.exec(head);
  const subject = copula ? (head.slice(0, copula.index).split(/\bbut\b|,|;/i).pop() ?? '') : '';
  const beforeText = subject && !NEGATION.test(subject) && subject.replace(/[^\p{L}\p{N}]+/gu, '') ? subject : '';
  if (claimEmpty && !beforeText) {
    // A bare label ("## Main gap", "Main gap:"): its list items are checked. "The main gap is" with the cause cut off
    // is NOT a label (break-it pass on #3547).
    if (!rest.replace(/[^\p{L}\p{N}]+/gu, '')) return null;
    return strong ? { rule: 'main-gap-unchecked', message: 'the sentence starts a main-cause claim but names no cause', sentence: s } : null;
  }
  const shares = data.shares ?? {};
  const ranked = Object.entries(shares).sort((a, b) => b[1] - a[1]);
  const unchecked = (why: string): LintIssue | null => (strong ? { rule: 'main-gap-unchecked', message: why, sentence: s } : null);
  if (ranked.length < 2) return unchecked('the summary names a main cause, but the data has no share table (two or more causes) to check it against');
  const [top, topN] = ranked[0];
  if (!(topN > 0)) return unchecked('the summary names a main cause, but every share in the table is 0: there is no largest cause');
  const firstNamed = (text: string) => {
    let best: { label: string; n: number; at: number } | null = null;
    for (const [label, n] of ranked) {
      const at = position(text, label, data.aliases?.[label]);
      if (at >= 0 && (!best || at < best.at)) best = { label, n, at };
    }
    return best;
  };
  // The label named FIRST is the claimed cause: a later word from another label does not rescue it.
  // The cause after the phrase wins; the subject before it counts only when the words after name no cause.
  const named = (claimEmpty ? null : firstNamed(claim)) ?? (beforeText ? firstNamed(beforeText) : null);
  if (!named) return unchecked(`the sentence names a main cause that matches no label in the share table (${ranked.map(([l]) => l).join(', ')}): the claim cannot be checked`);
  if (named.label !== top && named.n !== topN) {
    return { rule: 'main-gap-not-largest', message: `the sentence names ${named.label} (${named.n}) as the main cause, but the largest share is ${top} (${topN})`, sentence: s };
  }
  return null;
}

export function lintReport(summary: string, data: ReportData): LintIssue[] {
  const issues: LintIssue[] = [];
  // One record can appear under several questions: keep the strongest evidence, never the last row (Codex on #3547).
  // A retrieval seen anywhere contradicts an unqualified "never found", whatever the row order.
  const fate = new Map<string, RecordFate>();
  for (const r of data.records) {
    const id = normId(r.id);
    const prev = fate.get(id);
    if (!prev || FATE_RANK[r.fate] > FATE_RANK[prev]) fate.set(id, r.fate);
  }

  for (const s of sentences(summary)) {
    for (const c of clauses(s)) {
      if (!NEVER.test(c)) continue;
      for (const id of recordIds(c)) {
        const f = fate.get(id);
        if (f === 'used' || f === 'retrieved_not_used') {
          issues.push({ rule: 'never-found-contradicted', message: `${id} is called never found, but the rows say ${f === 'used' ? 'a run used it' : 'a run retrieved it'}`, sentence: s });
        } else if (f === 'unknown_truncated') {
          issues.push({ rule: 'never-found-unknown', message: `${id} is called never found, but a cut result means it is unknown`, sentence: s });
        } else if (!f) {
          // Not in the data (its question was skipped, or it is a company id): the claim is unchecked (break-it pass).
          issues.push({ rule: 'never-found-unverified', message: `${id} is called never found, but the data has no row for it: the claim cannot be checked`, sentence: s });
        }
      }
    }
    // Every main-cause phrase in the sentence: an earlier denial must not hide a later claim (Codex on #3547).
    const seen = new Set<string>();
    for (const main of s.matchAll(new RegExp(MAIN.source, 'gi'))) {
      const issue = mainCauseIssue(s, main as RegExpExecArray, data);
      if (issue && !seen.has(issue.rule)) { seen.add(issue.rule); issues.push(issue); }
    }
  }
  if (!EXCLUSIONS.test(summary)) issues.push({ rule: 'missing-exclusions', message: 'no line says what was excluded from the counts, with a number (company ids, dates, codes)' });
  if (!NOT_WORTH.test(summary)) issues.push({ rule: 'missing-not-worth-building', message: 'no line says what the data does NOT justify building' });
  return issues;
}
