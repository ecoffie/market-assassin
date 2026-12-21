/**
 * Per-question scorecard from saved app-arm traces, read-only, no model calls, no cost.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/app-arm/answer-audit.mts <runDir> \
 *     [--candidate research-haiku-5.5-harness-search-key] [--reference research-fable-5.2] \
 *     [--prompts file] [--runs 1] [--only ids] [--json]
 *
 * For each question, for the candidate (and the reference, audited the same way):
 *   found on its own  records the candidate's answer cites from its own evidence that the reference answer does not;
 *   missed            records the reference cites: never retrieved by the candidate, retrieved but left out, or unknown
 *                     (a candidate result was cut in the trace);
 *   wrong             answer-audit rows that fail (value, buyer, contact, date, constraint, quote), with the text;
 *   cause             Eric's seven failure causes where code can assign one (mechanicalCause); weak advice and poor
 *                     presentation are left to expert review, never guessed.
 * The reference is a point of comparison, not the target: a record it cites is a lead to check, and a candidate
 * discovery it lacks counts for the candidate.
 */
// branch-tests-ok: scorecard() branches (no reference, cut results, reference ids without evidence) are tested in src/lib/evals/answer-audit.unit.test.ts; main() only reads files and prints.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { auditAnswer, mechanicalCause, type AuditResult, type FailureCause } from '../../../src/lib/evals/answer-audit';
import { idFates, load, recordIds, type IdFate } from './coverage-diff.mjs';

type SavedCall = { tool: string; args?: Record<string, unknown>; tool_error?: boolean; truncated?: boolean; result_excerpt?: string };
type Trace = { answer?: string; tool_calls?: SavedCall[] };

export interface Scorecard {
  id: string; run: number;
  candidate: { audit: AuditResult[]; ownFinds: string[]; calls: number };
  reference: { audit: AuditResult[]; calls: number } | null;
  missed: IdFate[];
  /** Records the reference cites that its own evidence does not hold: not a candidate miss (the reference's claim). */
  refUnsupported: string[];
  causes: Partial<Record<FailureCause, number>>;
}

const evidenceOf = (t: Trace) => (t.tool_calls ?? []).filter((c) => !c.tool_error && c.result_excerpt).map((c) => c.result_excerpt!).join('\n');
const auditOf = (q: string, t: Trace) => auditAnswer({ question: q, answer: t.answer ?? '', calls: (t.tool_calls ?? []).map((c) => ({ ...c, result_excerpt: c.result_excerpt })) });

export function scorecard(question: string, cand: Trace, ref: Trace | null, id: string, run: number): Scorecard {
  const candEv = evidenceOf(cand);
  const evNorm = candEv.replace(/[-_]/g, '').toUpperCase();
  const refCited = new Set(ref ? recordIds(ref.answer ?? '') : []);
  const ownFinds = recordIds(cand.answer ?? '').filter((x) => evNorm.includes(x) && !refCited.has(x));
  const cut = (cand.tool_calls ?? []).some((c) => !c.tool_error && c.truncated);
  const refEv = ref ? evidenceOf(ref).replace(/[-_]/g, '').toUpperCase() : '';
  const refCut = !!ref && (ref.tool_calls ?? []).some((c) => !c.tool_error && c.truncated);
  const fates = ref ? idFates(ref.answer ?? '', cand.answer ?? '', candEv, cut).filter((f) => f.fate !== 'in_both_answers') : [];
  // A miss counts only when the reference retrieved the record (or its evidence was cut, so it may have).
  const missed = fates.filter((f) => refEv.includes(f.id) || refCut);
  const refUnsupported = fates.filter((f) => !missed.includes(f)).map((f) => f.id);
  const audit = auditOf(question, cand);
  const causes: Partial<Record<FailureCause, number>> = {};
  const add = (c: FailureCause | null, n = 1) => { if (c) causes[c] = (causes[c] ?? 0) + n; };
  for (const f of missed) add(mechanicalCause(f.fate as 'never_retrieved' | 'retrieved_not_written' | 'unknown_truncated'));
  for (const r of audit) if (r.status === 'fail') add(mechanicalCause(r.row), r.findings.length);
  return {
    id, run,
    candidate: { audit, ownFinds, calls: (cand.tool_calls ?? []).length },
    reference: ref ? { audit: auditOf(question, ref), calls: (ref.tool_calls ?? []).length } : null,
    missed, refUnsupported, causes,
  };
}

const fails = (a: AuditResult[]) => a.filter((r) => r.status === 'fail').reduce((n, r) => n + r.findings.length, 0);
const unknowns = (a: AuditResult[]) => a.filter((r) => r.status === 'cannot_verify').map((r) => r.row);

function main(argv: string[]): number {
  const runDir = argv[0];
  const arg = (k: string, d: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? (argv[i + 1] ?? d) : d; };
  if (!runDir || runDir.startsWith('--')) { console.error('usage: answer-audit.mts <runDir> [--candidate A] [--reference B] [--prompts file] [--runs 1] [--only ids] [--json]'); return 2; }
  const candidate = arg('candidate', 'research-haiku-5.5-harness-search-key');
  const reference = arg('reference', 'research-fable-5.2');
  const runs = arg('runs', '1').split(',').map(Number);
  const only = new Set(arg('only', '').split(',').filter(Boolean));
  const file = JSON.parse(readFileSync(resolve(arg('prompts', 'docs/benchmarks/action-plan/prompts.json')), 'utf8'));
  const prompts: Array<{ id: string; prompt: string }> = (file.prompts ?? file.questions ?? file).filter((p: { id: string }) => !only.size || only.has(p.id));
  const cards: Scorecard[] = [];
  const skipped: string[] = [];
  for (const p of prompts) for (const run of runs) {
    const c = load(runDir, candidate, p.id, run), r = load(runDir, reference, p.id, run);
    if (typeof c === 'string') { skipped.push(`${p.id}.r${run}: ${c}`); continue; }
    if (typeof r === 'string') skipped.push(`${p.id}.r${run}: reference ${r} (candidate audited alone)`);
    cards.push(scorecard(p.prompt, c as Trace, typeof r === 'string' ? null : (r as Trace), p.id, run));
  }
  if (argv.includes('--json')) { console.log(JSON.stringify({ candidate, reference, skipped, cards }, null, 1)); return 0; }
  const totals: Partial<Record<FailureCause, number>> = {};
  for (const s of cards) {
    console.log(`\n${s.id}.r${s.run}  ${candidate} (${s.candidate.calls} calls) vs ${reference} (${s.reference?.calls ?? '-'} calls)`);
    console.log(`  found on its own (cited from its evidence, not in the reference answer): ${s.candidate.ownFinds.join(', ') || 'none'}`);
    const by = (f: string) => s.missed.filter((m) => m.fate === f).map((m) => m.id);
    console.log(`  missed: never retrieved ${by('never_retrieved').join(', ') || 'none'}; retrieved but left out ${by('retrieved_not_written').join(', ') || 'none'}; unknown (result cut) ${by('unknown_truncated').join(', ') || 'none'}`);
    if (s.refUnsupported.length) console.log(`  cited by the reference but not in its own evidence (not counted as misses): ${s.refUnsupported.join(', ')}`);
    for (const r of s.candidate.audit.filter((x) => x.status !== 'pass')) {
      console.log(`  ${r.status === 'fail' ? 'WRONG' : 'UNKNOWN'} ${r.row}: ${r.findings.map((f) => f.text).join(' | ')}`);
    }
    if (s.reference) console.log(`  reference, same audit: ${fails(s.reference.audit)} failing claims${unknowns(s.reference.audit).length ? `; unknown: ${unknowns(s.reference.audit).join(', ')}` : ''}`);
    console.log(`  causes (code-assigned): ${Object.entries(s.causes).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}; weak advice / presentation: needs expert review`);
    for (const [k, n] of Object.entries(s.causes)) totals[k as FailureCause] = (totals[k as FailureCause] ?? 0) + (n ?? 0);
  }
  const sum = (f: (s: Scorecard) => number) => cards.reduce((n, s) => n + f(s), 0);
  console.log(`\n${cards.length} of ${prompts.length * runs.length} questions read${skipped.length ? ` (skipped: ${skipped.join('; ')})` : ''}.`);
  console.log(`Candidate: ${sum((s) => s.candidate.ownFinds.length)} records found on its own; ${sum((s) => fails(s.candidate.audit))} failing claims; ${sum((s) => unknowns(s.candidate.audit).length)} unknown audit rows.`);
  console.log(`Reference: ${sum((s) => (s.reference ? fails(s.reference.audit) : 0))} failing claims under the same audit.`);
  console.log(`Causes (code-assigned, candidate): ${Object.entries(totals).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}.`);
  console.log('Not decided by code: weak advice, poor presentation, and whether the advice would help the customer (expert review against the consulting library).');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
