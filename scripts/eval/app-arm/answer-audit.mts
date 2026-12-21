/**
 * Per-question scorecard from saved app-arm traces: offline, exploratory, read-only, no model calls, no cost.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/app-arm/answer-audit.mts <runDir> \
 *     [--candidate research-haiku-5.5-harness-search-key] [--reference research-fable-5.2] \
 *     [--prompts file] [--runs 1] [--only ids] [--json]
 *
 * For each question, for the candidate (and the reference, audited the same way):
 *   found on its own  records the candidate's answer cites from its own evidence that the reference answer does not;
 *   missed            confirmed reference records missing from the candidate answer: never retrieved, retrieved but
 *                     left out, unknown_truncated (candidate result cut), or unknown_unrecorded (candidate excerpt missing);
 *   refTruncated      reference-cited records absent from saved reference excerpts when a reference call was cut (never
 *                     counted as candidate misses or reference fabrications);
 *   refUnknown        reference-cited records absent from saved reference excerpts when a reference call omitted its excerpt;
 *   refUnsupported    reference-cited records absent from complete reference evidence and question (not candidate misses);
 *   audit rows        five separate states: pass, fail (objective error), needs_review (ambiguous / eligibility / script),
 *                     truncated (saved trace cut), unknown (evidence or customer status unestablished);
 *   cause             Eric's seven failure causes where code can assign one objectively (mechanicalCause); ambiguous
 *                     language, eligibility interpretation, weak advice, and presentation are left to expert review.
 *
 * Offline and exploratory only: changes no answer, no research loop, and no benchmark acceptance criteria.
 */
// branch-tests-ok: scorecard(), parseAuditArgs(), and loadPromptQuestion() branches are tested in src/lib/evals/answer-audit.unit.test.ts; main() only invokes them and prints.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { auditAnswer, mechanicalCause, type AuditResult, type AuditStatus, type FailureCause } from '../../../src/lib/evals/answer-audit';
import { idFates, load, recordIds, type IdFate } from './coverage-diff.mjs';

export type SavedCall = { tool: string; args?: Record<string, unknown>; is_error?: boolean; tool_error?: boolean; truncated?: boolean; result_excerpt?: string };
export type Trace = { answer?: string; tool_calls?: SavedCall[] };
export type MissFate = IdFate['fate'] | 'unknown_unrecorded';
export interface MissedId { id: string; fate: MissFate }

export interface Scorecard {
  id: string; run: number;
  candidate: { audit: AuditResult[]; ownFinds: string[]; calls: number };
  reference: { audit: AuditResult[]; calls: number } | null;
  /** Confirmed reference-evidenced records missing from the candidate answer (includes candidate-truncated/unknown fates). */
  missed: MissedId[];
  /** Reference-cited records absent from saved reference excerpts while a reference call was truncated (never a candidate miss). */
  refTruncated: string[];
  /** Reference-cited records absent from saved reference excerpts while a reference call had no recorded excerpt (never a candidate miss). */
  refUnknown: string[];
  /** Records the reference cites that complete reference evidence (and question) do not hold: not a candidate miss. */
  refUnsupported: string[];
  causes: Partial<Record<FailureCause, number>>;
}

const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/claude-mcp-baseline');
const isCallError = (c: SavedCall) => Boolean(c.tool_error || c.is_error);
const normCompact = (s: string) => s.replace(/[-_]/g, '').toUpperCase();
const evidenceOf = (t: Trace) => (t.tool_calls ?? []).filter((c) => !isCallError(c) && c.result_excerpt).map((c) => c.result_excerpt!).join('\n');
const auditOf = (q: string, t: Trace) => auditAnswer({ question: q, answer: t.answer ?? '', calls: (t.tool_calls ?? []).map((c) => ({ ...c })) });

export function scorecard(question: string, cand: Trace, ref: Trace | null, id: string, run: number): Scorecard {
  const candCalls = cand.tool_calls ?? [];
  const refCalls = ref?.tool_calls ?? [];
  const candEv = evidenceOf(cand);
  const evNorm = normCompact(candEv);
  const refCited = new Set(ref ? recordIds(ref.answer ?? '') : []);
  const ownFinds = recordIds(cand.answer ?? '').filter((x) => evNorm.includes(x) && !refCited.has(x));

  const candCut = candCalls.some((c) => !isCallError(c) && c.truncated === true);
  const candUnknown = candCalls.some((c) => !isCallError(c) && !c.truncated && c.result_excerpt === undefined);
  const refCut = !!ref && refCalls.some((c) => !isCallError(c) && c.truncated === true);
  const refUnknown = !!ref && refCalls.some((c) => !isCallError(c) && !c.truncated && c.result_excerpt === undefined);
  const refEv = ref ? normCompact(`${question}\n${evidenceOf(ref)}`) : '';

  const fates = ref ? idFates(ref.answer ?? '', cand.answer ?? '', candEv, candCut).filter((f) => f.fate !== 'in_both_answers') : [];
  const missed: MissedId[] = [];
  const refTruncated: string[] = [];
  const refUnknownIds: string[] = [];
  const refUnsupported: string[] = [];

  for (const f of fates) {
    if (refEv.includes(f.id)) {
      const fate: MissFate = f.fate === 'never_retrieved' && !candCut && candUnknown ? 'unknown_unrecorded' : f.fate;
      missed.push({ id: f.id, fate });
    } else if (refCut) {
      refTruncated.push(f.id);
    } else if (refUnknown) {
      refUnknownIds.push(f.id);
    } else {
      refUnsupported.push(f.id);
    }
  }

  const audit = auditOf(question, cand);
  const causes: Partial<Record<FailureCause, number>> = {};
  const add = (c: FailureCause | null, n = 1) => { if (c) causes[c] = (causes[c] ?? 0) + n; };
  for (const f of missed) add(mechanicalCause(f.fate as 'never_retrieved' | 'retrieved_not_written' | 'unknown_truncated' | 'unknown_unrecorded'));
  for (const r of audit) if (r.status === 'fail') add(mechanicalCause(r.row), r.findings.length);
  return {
    id, run,
    candidate: { audit, ownFinds, calls: candCalls.length },
    reference: ref ? { audit: auditOf(question, ref), calls: refCalls.length } : null,
    missed, refTruncated, refUnknown: refUnknownIds, refUnsupported, causes,
  };
}

export interface PromptEntry { id: string; prompt?: string; question?: string; attachments?: string[] }

/** Combine a prompt's text with any attached fixture files (matching run.mts and plan-judge.mts). */
export function loadPromptQuestion(p: PromptEntry, fixturesDir = FIXTURES_DIR): string {
  const base = p.prompt ?? p.question ?? '';
  const atts = (p.attachments ?? []).map((f) => readFileSync(join(fixturesDir, f), 'utf8'));
  return atts.length ? [base, ...atts].join('\n\n') : base;
}

export interface ParsedAuditArgs {
  runDir: string;
  candidate: string;
  reference: string;
  promptsFile: string;
  runs: number[];
  only: Set<string>;
  json: boolean;
}

/** Parse and validate CLI flags strictly so missing values or bad --runs fail fast instead of silently skipping everything. */
export function parseAuditArgs(argv: readonly string[]): ParsedAuditArgs | { error: string } {
  const runDir = argv[0];
  if (!runDir || runDir.startsWith('--')) {
    return { error: 'usage: answer-audit.mts <runDir> [--candidate A] [--reference B] [--prompts file] [--runs 1] [--only ids] [--json]' };
  }
  const flag = (k: string, d: string): string | { error: string } => {
    const i = argv.indexOf(`--${k}`);
    if (i < 0) return d;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) return { error: `--${k} requires a value` };
    return v;
  };
  const candidate = flag('candidate', 'research-haiku-5.5-harness-search-key');
  if (typeof candidate !== 'string') return candidate;
  const reference = flag('reference', 'research-fable-5.2');
  if (typeof reference !== 'string') return reference;
  const promptsFile = flag('prompts', 'docs/benchmarks/action-plan/prompts.json');
  if (typeof promptsFile !== 'string') return promptsFile;
  const runsRaw = flag('runs', '1');
  if (typeof runsRaw !== 'string') return runsRaw;
  const runs = runsRaw.split(',').map((s) => (s.trim() === '' ? NaN : Number(s)));
  if (!runs.length || runs.some((r) => !Number.isInteger(r) || r < 1) || new Set(runs).size !== runs.length) {
    return { error: `--runs must be distinct positive integers, got "${runsRaw}"` };
  }
  const onlyRaw = flag('only', '');
  if (typeof onlyRaw !== 'string') return onlyRaw;
  const only = new Set(onlyRaw.split(',').map((s) => s.trim()).filter(Boolean));
  return { runDir, candidate, reference, promptsFile, runs, only, json: argv.includes('--json') };
}

const fails = (a: AuditResult[]) => a.filter((r) => r.status === 'fail').reduce((n, r) => n + r.findings.length, 0);
const byStatus = (a: AuditResult[], st: AuditStatus) => a.filter((r) => r.status === st).map((r) => r.row);
const STATUS_TAG: Record<Exclude<AuditStatus, 'pass'>, string> = { fail: 'WRONG', needs_review: 'REVIEW', truncated: 'TRUNCATED', unknown: 'UNKNOWN' };

function main(argv: string[]): number {
  const parsed = parseAuditArgs(argv);
  if ('error' in parsed) { console.error(parsed.error); return 2; }
  const { runDir, candidate, reference, promptsFile, runs, only, json } = parsed;
  const file = JSON.parse(readFileSync(resolve(promptsFile), 'utf8'));
  const rawPrompts: PromptEntry[] = Array.isArray(file) ? file : (file.held_out_questions ?? file.prompts ?? file.questions ?? []);
  const prompts = rawPrompts.filter((p) => !only.size || only.has(p.id));
  const cards: Scorecard[] = [];
  const skipped: string[] = [];
  for (const p of prompts) {
    const question = loadPromptQuestion(p);
    for (const run of runs) {
      const c = load(runDir, candidate, p.id, run), r = load(runDir, reference, p.id, run);
      if (typeof c === 'string') { skipped.push(`${p.id}.r${run}: ${c}`); continue; }
      if (typeof r === 'string') skipped.push(`${p.id}.r${run}: reference ${r} (candidate audited alone)`);
      cards.push(scorecard(question, c as Trace, typeof r === 'string' ? null : (r as Trace), p.id, run));
    }
  }
  if (json) {
    console.log(JSON.stringify({ candidate, reference, skipped, cards }, null, 1));
    return cards.length ? 0 : 1;
  }
  const totals: Partial<Record<FailureCause, number>> = {};
  for (const s of cards) {
    console.log(`\n${s.id}.r${s.run}  ${candidate} (${s.candidate.calls} calls) vs ${reference} (${s.reference?.calls ?? '-'} calls)`);
    console.log(`  found on its own (cited from its evidence, not in the reference answer): ${s.candidate.ownFinds.join(', ') || 'none'}`);
    const by = (f: MissFate) => s.missed.filter((m) => m.fate === f).map((m) => m.id);
    console.log(`  missed: never retrieved ${by('never_retrieved').join(', ') || 'none'}; retrieved but left out ${by('retrieved_not_written').join(', ') || 'none'}; truncated ${by('unknown_truncated').join(', ') || 'none'}; unknown ${by('unknown_unrecorded').join(', ') || 'none'}`);
    if (s.refTruncated.length) console.log(`  reference truncated (not counted as misses or fabrications): ${s.refTruncated.join(', ')}`);
    if (s.refUnknown.length) console.log(`  reference evidence unrecorded (not counted as misses or fabrications): ${s.refUnknown.join(', ')}`);
    if (s.refUnsupported.length) console.log(`  cited by the reference but not in its own evidence (not counted as misses): ${s.refUnsupported.join(', ')}`);
    for (const r of s.candidate.audit.filter((x) => x.status !== 'pass')) {
      console.log(`  ${STATUS_TAG[r.status as Exclude<AuditStatus, 'pass'>]} ${r.row}: ${r.findings.map((f) => f.text).join(' | ')}`);
    }
    if (s.reference) {
      const refNotes = [
        byStatus(s.reference.audit, 'needs_review').length ? `review: ${byStatus(s.reference.audit, 'needs_review').join(', ')}` : '',
        byStatus(s.reference.audit, 'truncated').length ? `truncated: ${byStatus(s.reference.audit, 'truncated').join(', ')}` : '',
        byStatus(s.reference.audit, 'unknown').length ? `unknown: ${byStatus(s.reference.audit, 'unknown').join(', ')}` : '',
      ].filter(Boolean).join('; ');
      console.log(`  reference, same audit: ${fails(s.reference.audit)} failing claims${refNotes ? `; ${refNotes}` : ''}`);
    }
    console.log(`  causes (code-assigned, objective fails only): ${Object.entries(s.causes).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}; review items / weak advice / presentation: needs expert review`);
    for (const [k, n] of Object.entries(s.causes)) totals[k as FailureCause] = (totals[k as FailureCause] ?? 0) + (n ?? 0);
  }
  const sum = (f: (s: Scorecard) => number) => cards.reduce((n, s) => n + f(s), 0);
  console.log(`\n${cards.length} of ${prompts.length * runs.length} questions read${skipped.length ? ` (skipped: ${skipped.join('; ')})` : ''}.`);
  console.log(`Candidate: ${sum((s) => s.candidate.ownFinds.length)} records found on its own; ${sum((s) => fails(s.candidate.audit))} failing claims; ${sum((s) => byStatus(s.candidate.audit, 'needs_review').length)} review rows; ${sum((s) => byStatus(s.candidate.audit, 'truncated').length)} truncated rows; ${sum((s) => byStatus(s.candidate.audit, 'unknown').length)} unknown rows.`);
  console.log(`Reference: ${sum((s) => (s.reference ? fails(s.reference.audit) : 0))} failing claims under the same audit.`);
  console.log(`Causes (code-assigned, candidate): ${Object.entries(totals).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}.`);
  console.log('Exploratory offline audit only. Not decided by code: ambiguous language, eligibility interpretation, weak advice, poor presentation, and whether advice helps the customer (expert review).');
  return cards.length ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
