/**
 * Report lint (docs/agents/known-traps.md, T9 summary-claims-unchecked): checks a results summary against the data
 * it summarizes before anyone reads it. Eric 2026-12-21: "yes" to a checker that flags
 *   - "never found" for a record some run retrieved (the Tampa VA claim);
 *   - a summary with no exclusions line, or no "not worth building" line.
 * It checks only claims it can tie to a row. It does not parse "the main gap is X" prose: which cause is largest is
 * read from the share table itself, and the checklist and review judge whether a share matters (Eric 2026-12-21,
 * trimming #3547 to the principles: a free-text cause parser took 8 review rounds and still failed correct reports).
 *
 * Pure: the caller passes the summary text and the data (records from missForensics).
 */
import type { RecordFate } from './miss-forensics';
import { FATE_RANK, normId, recordIds } from './miss-forensics';
import { normalizeRecordId } from '../records/record-keys';

export interface ReportData {
  /** Per record, its fate across ALL runs (missForensics().records, merged over questions). */
  records: { id: string; fate: RecordFate }[];
}

export interface LintIssue {
  rule: 'never-found-contradicted' | 'never-found-unknown' | 'never-found-unverified' | 'missing-exclusions' | 'missing-not-worth-building';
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
 *   says "never found" carries into the next line ("Haiku never found\n36C24823P0010.", Codex on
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
    return !recordIds(last).length && NEVER.test(last) ? last : '';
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
  "\\b(?:did\\s*not|didn't|failed\\s+to|could\\s*not|couldn't)\\s+(?:ever\\s+)?(?:find|retrieve|surface|return|see)\\b(?!(?:\\s+(?:it|them|this|that|[A-Za-z0-9-]*\\d[A-Za-z0-9-]*))?\\s+(?:in|from)\\s+(?:the|its|their)\\s+(?:final\\s+)?(?:answer|write-?up|summary|plan|report|recommendation)s?\\b)", // "did not return it in the answer" is not a retrieval claim (Neon on #3547)
  // "missed" claims a retrieval miss, unless negated ("was not missed") or about the answer ("retrieved X but missed it
  // in the final answer" is the retrieved-not-used distinction itself; Codex on #3547).
  "(?<!\\bnot\\s)(?<!n't\\s)(?<!\\bnever\\s)\\bmissed\\b(?!(?:\\s+(?:it|them|this|that|[A-Za-z0-9-]*\\d[A-Za-z0-9-]*))?\\s+(?:in|from)\\s+(?:the|its|their|his|her)\\s+(?:final\\s+)?(?:answer|write-?up|summary|plan|report|recommendation)s?\\s*(?:[.,;:)!?]|$))",
].join('|'), 'i');
const EXCLUSIONS = /\bexclud(?:ed|es|ing)\b[^.\n]*\d|\d[^.\n]*\bexclud(?:ed|es|ing)\b/i;
const NOT_WORTH = /\bnot\s+(?:worth|justif(?:y|ied|ies))\b|\bdo(?:es)?\s*n[o']t\s+justify\b|\bdo\s+not\s+build\b|\bdon't\s+build\b|\bnot\s+enough\s+(?:evidence\s+)?to\s+justify\b/i;

export function lintReport(summary: string, data: ReportData): LintIssue[] {
  summary = summary.replace(/[’‘]/g, "'"); // "don’t justify" is "don't justify" (Neon on #3547)
  const issues: LintIssue[] = [];
  // One record can appear under several questions: keep the strongest evidence, never the last row (Codex on #3547).
  // A retrieval seen anywhere contradicts an unqualified "never found", whatever the row order.
  const fate = new Map<string, RecordFate>();
  for (const r of data.records) {
    const id = normId(normalizeRecordId(r.id)); // a raw CONT_AWD_/CONT_IDV_ key is its own PIID (Neon on #3547)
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
  }
  if (!EXCLUSIONS.test(summary)) issues.push({ rule: 'missing-exclusions', message: 'no line says what was excluded from the counts, with a number (company ids, dates, codes)' });
  if (!NOT_WORTH.test(summary)) issues.push({ rule: 'missing-not-worth-building', message: 'no line says what the data does NOT justify building' });
  return issues;
}
