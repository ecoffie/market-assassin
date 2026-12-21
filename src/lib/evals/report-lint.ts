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

const sentences = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
const NEVER = /\bnever\s+(?:found|retrieved|surfaced|seen)\b|\bnot\s+found\s+in\s+any\s+run\b/i;
const MAIN = /\b(?:main|biggest|largest|primary|dominant)\s+(?:gap|cause|bottleneck|problem|issue|reason)\b|\bthe\s+gap\s+is\b|\bmostly\s+(?:a|an)\b|\bbottleneck\s+is\b/i;
const EXCLUSIONS = /\bexclud(?:ed|es|ing)\b[^.\n]*\d|\d[^.\n]*\bexclud(?:ed|es|ing)\b/i;
const NOT_WORTH = /\bnot\s+(?:worth|justif(?:y|ied|ies))\b|\bdo(?:es)?\s*n[o']t\s+justify\b|\bdo\s+not\s+build\b|\bdon't\s+build\b|\bnot\s+enough\s+(?:evidence\s+)?to\s+justify\b/i;

/** Words of a share label, for matching it in prose ("retrieved_not_used" → retrieved, not, used). */
const words = (label: string) => label.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 || /^\d+$/.test(w));
function mentions(sentence: string, label: string): boolean {
  const s = sentence.toLowerCase();
  const w = words(label);
  return w.length > 0 && w.every((x) => s.includes(x));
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
    if (NEVER.test(s)) {
      for (const id of recordIds(s)) {
        const f = fate.get(id);
        if (f === 'used' || f === 'retrieved_not_used') {
          issues.push({ rule: 'never-found-contradicted', message: `${id} is called never found, but the rows say ${f === 'used' ? 'a run used it' : 'a run retrieved it'}`, sentence: s });
        } else if (f === 'unknown_truncated') {
          issues.push({ rule: 'never-found-unknown', message: `${id} is called never found, but a cut result means it is unknown`, sentence: s });
        }
      }
    }
    if (MAIN.test(s) && data.shares && Object.keys(data.shares).length > 1) {
      const ranked = Object.entries(data.shares).sort((a, b) => b[1] - a[1]);
      const [top, topN] = ranked[0];
      const named = ranked.filter(([label]) => mentions(s, label));
      if (named.length && !named.some(([label, n]) => label === top || n === topN)) {
        issues.push({ rule: 'main-gap-not-largest', message: `the sentence names ${named.map(([l, n]) => `${l} (${n})`).join(', ')} as the main cause, but the largest share is ${top} (${topN})`, sentence: s });
      }
    }
  }
  if (!EXCLUSIONS.test(summary)) issues.push({ rule: 'missing-exclusions', message: 'no line says what was excluded from the counts, with a number (company ids, dates, codes)' });
  if (!NOT_WORTH.test(summary)) issues.push({ rule: 'missing-not-worth-building', message: 'no line says what the data does NOT justify building' });
  return issues;
}
