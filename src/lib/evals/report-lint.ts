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
import { normId, recordIds } from './miss-forensics';

export interface ReportData {
  /** Per record, its fate across ALL runs (missForensics().records, merged over questions). */
  records: { id: string; fate: RecordFate }[];
  /** The cause / category table the summary draws conclusions from: label → count. */
  shares?: Record<string, number>;
}

export interface LintIssue {
  rule: 'never-found-contradicted' | 'never-found-unknown' | 'main-gap-not-largest' | 'missing-exclusions' | 'missing-not-worth-building';
  message: string;
  sentence?: string;
}

/** Strongest evidence first: a run that used or retrieved a record outranks one that did not see it. */
const FATE_RANK: Record<RecordFate, number> = { never_retrieved: 0, unknown_truncated: 1, retrieved_not_used: 2, used: 3 };

/**
 * Units to check: sentences, with a list under a heading line ("Never retrieved in any run:" then "- 36C24823P0010")
 * read as one unit per item, heading included (Neon on #3547: bullets were split from the claim).
 */
function sentences(text: string): string[] {
  const out: string[] = [];
  let heading: string | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) { heading = null; continue; }
    const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (bullet && heading) { out.push(`${heading} ${bullet[1]}`); continue; }
    if (/:\s*$/.test(line)) { heading = line; continue; }
    heading = null;
    out.push(...line.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean));
  }
  return out;
}

/** Clauses of a sentence, so "A was retrieved in r1, while B was never retrieved" judges A and B apart. */
const clauses = (s: string) => s.split(/;|,\s*(?=(?:while|whereas|but|although|and)\b)|\s+(?=(?:while|whereas)\b)/i).map((x) => x.trim()).filter(Boolean);

const NEVER = /\bnever\s+(?:been\s+)?(?:found|retrieved|surfaced|seen|returned)\b|\bnot\s+(?:found|retrieved|returned|surfaced|seen)\s+(?:in|by|across)\s+any\b|\bno\s+run\s+(?:found|retrieved|returned)\b/i;
const MAIN = /\b(?:main|biggest|largest|primary|dominant)\s+(?:gap|cause|bottleneck|problem|issue|reason)\b|\bthe\s+gap\s+is\b|\bmostly\s+(?:a|an)\b|\bbottleneck\s+is\b/i;
/** Where a main-cause claim stops: "not", "n't", "rather than". */
const NEGATION = /\bnot\b|n't\b|\brather\s+than\b/i;
const EXCLUSIONS = /\bexclud(?:ed|es|ing)\b[^.\n]*\d|\d[^.\n]*\bexclud(?:ed|es|ing)\b/i;
const NOT_WORTH = /\bnot\s+(?:worth|justif(?:y|ied|ies))\b|\bdo(?:es)?\s*n[o']t\s+justify\b|\bdo\s+not\s+build\b|\bdon't\s+build\b|\bnot\s+enough\s+(?:evidence\s+)?to\s+justify\b/i;

/**
 * A share label is named when its HEAD word appears as a whole word: "search" names search_arguments, "retrieved"
 * names retrieved_not_used (Neon on #3547: "The gap is search." slipped through when every word was required, and
 * "used" matched inside "unused"). Plural and -ing/-ed forms of the head count.
 */
function mentions(sentence: string, label: string): boolean {
  const head = label.toLowerCase().split(/[^a-z0-9]+/).find((w) => w.length > 2);
  if (!head) return false;
  const stem = head.replace(/(?:ing|ed|es|s)$/, '');
  return new RegExp(`\\b${stem}(?:s|es|ed|ing|ion|ions)?\\b`, 'i').test(sentence);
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
        }
      }
    }
    const main = MAIN.exec(s);
    if (main && data.shares && Object.keys(data.shares).length > 1) {
      const ranked = Object.entries(data.shares).sort((a, b) => b[1] - a[1]);
      const [top, topN] = ranked[0];
      // Only what the sentence CLAIMS is the main cause: the words after the claim, up to a negation ("The main gap is
      // search, not retrieval" names search; "The main gap is NOT search" names nothing).
      const claim = s.slice(main.index + main[0].length).split(NEGATION)[0];
      let named = ranked.filter(([label]) => mentions(claim, label));
      if (!named.length) {
        // "Not search but retrieval is the main gap": the claim comes BEFORE the phrase, after the last "but" / comma.
        const before = s.slice(0, main.index).split(/\bbut\b|,|;/i).pop() ?? '';
        if (!NEGATION.test(before)) named = ranked.filter(([label]) => mentions(before, label));
      }
      if (named.length && !named.some(([label, n]) => label === top || n === topN)) {
        issues.push({ rule: 'main-gap-not-largest', message: `the sentence names ${named.map(([l, n]) => `${l} (${n})`).join(', ')} as the main cause, but the largest share is ${top} (${topN})`, sentence: s });
      }
    }
  }
  if (!EXCLUSIONS.test(summary)) issues.push({ rule: 'missing-exclusions', message: 'no line says what was excluded from the counts, with a number (company ids, dates, codes)' });
  if (!NOT_WORTH.test(summary)) issues.push({ rule: 'missing-not-worth-building', message: 'no line says what the data does NOT justify building' });
  return issues;
}
