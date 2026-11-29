/**
 * The "Download rebuild notes" file: the Rebuild notes as plain Markdown, separate from the one-page statement
 * (Agent 4 / Eric, 2026-11-29: no page 2 in the statement download). Pure. No em dashes; no dates except the SBA
 * record's own exit date, which the notes may carry (never the statement).
 */
import type { RebuildNotes } from './compose';

const FIELD: Record<string, string> = { value_statement: 'Value statement', competencies: 'Core Competencies', differentiators: 'Differentiators' };
const REASON: Record<string, string> = {
  no_citation: 'cited no fact',
  unknown_fact_id: 'cited a fact that does not exist',
  uncited_number: 'stated a number no cited fact carries',
  award_value_without_label: 'stated an award amount without its label (obligated, current award amount or ceiling)',
  uncited_agency: 'named an agency no cited fact names',
  uncited_code: 'stated a NAICS or PSC code no cited fact carries',
  uncited_contract_number: 'stated a contract number no cited fact carries',
  self_certified: 'said "self-certified"',
  sba_certified_without_record: 'said "SBA-certified" without a current SBA record',
  em_dash: 'contained an em dash',
  date: 'contained a date',
  filler: 'used generic filler',
  unknown_history_as_zero: 'claimed no award history when the history could not be checked',
};

export function dropReasonText(reason: string): string {
  return REASON[reason] ?? reason;
}

const clean = (s: string) => s.replace(/[—–]/g, ', ');

export function rebuildNotesMarkdown(title: string, n: RebuildNotes): string {
  const out: string[] = [`# Rebuild notes: ${clean(title)}`, ''];
  if (n.history) out.push(`**Award history:** ${n.history}.`, '');
  if (!n.tailored) out.push('**Not tailored:** no target agency was given.', '');

  out.push('## Before (your current statement)', '');
  if (n.before?.length) for (const b of n.before) out.push(`- ${clean(b)}`);
  else out.push('- None provided.');
  out.push('');

  out.push('## After: what Mindy wrote, and the source for each line', '');
  if (!n.kept.length) out.push('- Nothing could be written from the facts on record.');
  for (const k of n.kept) out.push(`- (${FIELD[k.field] ?? k.field}) ${clean(k.text)}  \n  Sources: ${k.sources.join(', ')}`);
  out.push('');

  out.push('## Past Performance (award records only)', '');
  if (!n.pastPerformance.length) out.push('- No award record to show. The statement keeps a placeholder for you to fill.');
  for (const p of n.pastPerformance) out.push(`- ${clean(p.agency)} | ${clean(p.work)} | ${p.value}${p.source ? `  \n  ${p.source}` : ''}`);
  out.push('');

  out.push('## Removed, and why', '');
  if (!n.dropped.length) out.push('- Nothing was removed.');
  for (const d of n.dropped) out.push(`- (${FIELD[d.field] ?? d.field}) "${clean(d.text)}": removed because it ${dropReasonText(d.reason)}${d.detail ? ` (${clean(d.detail)})` : ''}.`);
  out.push('');

  if (n.certificationRecords.length) {
    out.push('## Certifications', '');
    for (const c of n.certificationRecords) out.push(`- ${clean(c.text)}${c.sbaRecordExit ? ` (SBA record valid through ${c.sbaRecordExit})` : ''}`);
    out.push('');
  }

  out.push('## Every fact used, with its source', '');
  for (const f of n.facts) out.push(`- ${clean(f.text)} [${f.source}]${f.url ? ` ${f.url}` : ''}`);
  out.push('');

  out.push('## What this rebuild will not do', '');
  for (const w of n.wontDo) out.push(`- ${clean(w)}`);
  out.push('');
  return out.join('\n');
}

export function notesFileName(title: string): string {
  const base = title.replace(/\s+Capability Statement$/i, '').replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-') || 'capability-statement';
  return `${base}-rebuild-notes.md`;
}
