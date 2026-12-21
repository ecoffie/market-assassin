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
  unknown_truncated: ['truncation'],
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
  '\\bnot\\s+(?:found|retrieved|returned|surfaced|seen)\\s+(?:in|by|across)\\b', // "not retrieved in any run", "not found by Haiku"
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
const UNCLEAR = /^\s*(?:(?:is|was|are|were)\s+)?(?:still\s+)?(?:unclear|undetermined)\b/i;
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
  const head = label.toLowerCase().split(/[^a-z0-9]+/).find((w) => w.length > 2);
  let at = -1;
  for (const word of [head, ...aliases]) {
    if (!word) continue;
    const stem = word.toLowerCase().replace(/(?:ing|ed|es|s)$/, '');
    const m = new RegExp(`\\b${stem}(?:s|es|ed|d|ing|ion|ions)?\\b`, 'i').exec(sentence);
    if (m && (at < 0 || m.index < at)) at = m.index;
  }
  return at;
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
    const main = MAIN.exec(s);
    const strong = !!main && STRONG_MAIN.test(main[0]);
    if (main && strong && (!data.shares || Object.keys(data.shares).length < 2)) {
      issues.push({ rule: 'main-gap-unchecked', message: 'the summary names a main cause, but the data has no share table (two or more causes) to check it against', sentence: s });
    }
    if (main && data.shares && Object.keys(data.shares).length > 1) {
      const ranked = Object.entries(data.shares).sort((a, b) => b[1] - a[1]);
      const [top, topN] = ranked[0];
      // Only what the sentence CLAIMS is the main cause: the words after the phrase. Parentheses and a comma-set aside
      // ("The main gap, at 89 records, is search") are skipped (break-it pass on #3547). "is not X but Y" claims Y;
      // "is not X" alone claims nothing. The claim stops at a negation or a clause boundary.
      let rest = s.slice(main.index + main[0].length).replace(/\([^)]*\)/g, ' ').replace(/^(\s*(?:(?:is|was|are|were)\s*)?),[^,]*,/i, '$1 ');
      let denied = false;
      if (DENIAL.test(rest)) {
        const but = /\bbut\b/i.exec(rest);
        if (but) rest = rest.slice(but.index + but[0].length);
        else denied = true;
      }
      const claim = denied ? '' : rest.split(NEGATION)[0].split(/[,;]|\b(?:and|while|whereas|but|ahead\s+of|over|than|then)\b/i)[0];
      // The label named FIRST in the claim is the claimed cause: a later word from another label does not rescue it.
      const firstNamed = (text: string) => {
        let best: { label: string; n: number; at: number } | null = null;
        for (const [label, n] of ranked) {
          const at = position(text, label, data.aliases?.[label]);
          if (at >= 0 && (!best || at < best.at)) best = { label, n, at };
        }
        return best;
      };
      let named = denied ? null : firstNamed(claim);
      if (!named && !denied) {
        // "Not search but retrieval is the main gap": the claim comes BEFORE the phrase, after the last "but" / comma.
        const before = s.slice(0, main.index).split(/\bbut\b|,|;/i).pop() ?? '';
        if (!NEGATION.test(before)) named = firstNamed(before);
      }
      if (denied || (!named && UNCLEAR.test(claim))) {
        // A denial or "the main gap is unclear": no cause is claimed, nothing to check.
      } else if (!named && !rest.replace(/[^\p{L}\p{N}]+/gu, '')) {
        // Nothing at all after the phrase ("## Main gap", "Main gap:"): a label, not a claim; its list items are checked.
        // "The main gap is" with the cause cut off is NOT a label (break-it pass on #3547).
      } else if (!named) {
        // The claim names a cause the table has no label or alias for: it cannot be checked, so it is not passed (Codex on #3547).
        if (strong) issues.push({ rule: 'main-gap-unchecked', message: `the sentence names a main cause that matches no label in the share table (${ranked.map(([l]) => l).join(', ')}): the claim cannot be checked`, sentence: s });
      } else if (named.label !== top && named.n !== topN) {
        issues.push({ rule: 'main-gap-not-largest', message: `the sentence names ${named.label} (${named.n}) as the main cause, but the largest share is ${top} (${topN})`, sentence: s });
      }
    }
  }
  if (!EXCLUSIONS.test(summary)) issues.push({ rule: 'missing-exclusions', message: 'no line says what was excluded from the counts, with a number (company ids, dates, codes)' });
  if (!NOT_WORTH.test(summary)) issues.push({ rule: 'missing-not-worth-building', message: 'no line says what the data does NOT justify building' });
  return issues;
}
