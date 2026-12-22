/**
 * Per-question scorecard from saved app-arm traces: offline, exploratory, read-only, no model calls, no cost.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/app-arm/answer-audit.mts <runDir> \
 *     [--candidate research-haiku-5.5-harness-search-key] [--reference research-fable-5.2] \
 *     [--prompts file] [--runs 1] [--only ids] [--json]
 *
 * For each question, for the candidate (and the reference, audited the same way):
 *   found on its own  records the candidate's answer cites from its own evidence (echoed request fields and
 *                     unparseable JSON-looking excerpts excluded) that the reference answer does not;
 *   missed            confirmed reference records missing from the candidate answer: never retrieved, retrieved but
 *                     left out, unknown_truncated (candidate result cut), or unknown_unrecorded (candidate excerpt missing);
 *   refTruncated      reference-cited records absent from saved reference excerpts when a reference call was cut (never
 *                     counted as candidate misses or reference fabrications);
 *   refUnknown        reference-cited records absent from saved reference excerpts when a reference call omitted its excerpt;
 *   refUnsupported    reference-cited records absent from complete reference evidence and customer turns/attachments;
 *   audit rows        five separate states: pass, fail (objective error), needs_review (heuristics / ambiguous /
 *                     eligibility / unattributed quotes), truncated (saved trace cut), unknown (evidence or customer
 *                     status unestablished);
 *   cause             Eric's seven failure causes where code can assign one objectively (mechanicalCause, hard findings
 *                     only); heuristics, ambiguous language, eligibility interpretation, weak advice, and presentation
 *                     need expert review.
 *
 * Offline and exploratory only: changes no answer, no research loop, and no benchmark acceptance criteria.
 */
// branch-tests-ok: scorecard(), parseAuditArgs(), loadPromptInput(), and failingClaimCount() and reviewFindingsBehindOtherStatus() branches are tested in src/lib/evals/answer-audit.unit.test.ts; main() only invokes them and prints.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  auditAnswer,
  mechanicalCause,
  sanitizeExcerpt,
  type AuditResult,
  type AuditStatus,
  type FailureCause,
} from '../../../src/lib/evals/answer-audit';
import { caseTurns, type TurnCase } from '../../../src/lib/evals/multi-turn';
import { idFates, load, loadEvidenceRun, recordIds, type IdFate } from './coverage-diff.mjs';
import { acrossQuestions, DATE_LIKE, entityIds, idTokens, returnedIdTokens, stripQueryEchoes, type ForensicRun } from '../../../src/lib/evals/miss-forensics';

export type SavedCall = { tool: string; args?: Record<string, unknown>; is_error?: boolean; tool_error?: boolean; truncated?: boolean; result_excerpt?: string };
export type Trace = { answer?: string; tool_calls?: SavedCall[]; turns?: string[] };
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
  /** Records the reference cites that complete reference evidence (and customer input) do not hold: not a candidate miss. */
  refUnsupported: string[];
  causes: Partial<Record<FailureCause, number>>;
}

const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/claude-mcp-baseline');
const isCallError = (c: SavedCall) => Boolean(c.tool_error || c.is_error);

/** Extract sanitized tool evidence and truncation/unrecorded flags (unparseable JSON-looking excerpts count as truncated). */
function traceEvidence(t: Trace): { text: string; cut: boolean; unrecorded: boolean; calls: { text: string; truncated: boolean }[] } {
  const parts: string[] = [];
  const calls: { text: string; truncated: boolean }[] = [];
  let cut = false;
  let unrecorded = false;
  for (const c of t.tool_calls ?? []) {
    if (isCallError(c)) continue;
    if (c.truncated === true) cut = true;
    let callCut = c.truncated === true;
    if (c.result_excerpt === undefined) {
      if (!c.truncated) unrecorded = true;
      continue;
    }
    const san = sanitizeExcerpt(c.result_excerpt);
    if (san.truncatedJson) { cut = true; callCut = true; }
    if (san.text) { parts.push(san.text); calls.push({ text: san.text, truncated: callCut }); }
  }
  return { text: parts.join('\n'), cut, unrecorded, calls };
}

/** Review findings sitting in a row whose status is not needs_review (a cut or unrecorded call, or a hard fail, sets the row status; the review items still need an expert). */
export function reviewFindingsBehindOtherStatus(audit: readonly AuditResult[]): number {
  return audit
    .filter((r) => r.status !== 'needs_review')
    .reduce((n, r) => n + r.findings.filter((f) => f.severity === 'review').length, 0);
}

/** Count ONLY hard findings on failing rows (review findings on a mixed row never enter cause or fail totals). */
export function failingClaimCount(audit: readonly AuditResult[]): number {
  return audit
    .filter((r) => r.status === 'fail')
    .reduce((n, r) => n + r.findings.filter((f) => f.severity === 'hard').length, 0);
}

const auditOf = (q: string, attachments: string, t: Trace) =>
  auditAnswer({ question: q, attachments: attachments || undefined, answer: t.answer ?? '', calls: (t.tool_calls ?? []).map((c) => ({ ...c })) });

/** Parent IDV tokens embedded inside sanitized non-echo USAspending `CONT_AWD_<order>_<ag>_<parent>_<ag>` keys (support check only, never miss accounting). */
function parentIdvTokens(calls: readonly { text: string; truncated: boolean }[]): Set<string> {
  const out = new Set<string>();
  for (const c of calls) {
    const clean = stripQueryEchoes(c.text, c.truncated);
    for (const m of clean.toUpperCase().matchAll(/(?<![A-Z0-9_-])CONT_AWD_[A-Z0-9-]+?_(?:[0-9A-Z]{4}|-NONE-)_([A-Z0-9-]+?)_(?:[0-9A-Z]{4}|-NONE-)(?![A-Z0-9_-])/g)) {
      const parent = m[1];
      if (parent && !/^-?NONE-?$/i.test(parent)) out.add(parent.replace(/[-_\s]/g, ''));
    }
  }
  return out;
}

export function scorecard(question: string, cand: Trace, ref: Trace | null, id: string, run: number, attachments = ''): Scorecard {
  const candCalls = cand.tool_calls ?? [];
  const refCalls = ref?.tool_calls ?? [];
  const candInfo = traceEvidence(cand);
  const refInfo = ref ? traceEvidence(ref) : { text: '', cut: false, unrecorded: false, calls: [] };
  const returnedIn = (calls: readonly { text: string; truncated: boolean }[]) => new Set(calls.flatMap((c) => [...returnedIdTokens(c.text, c.truncated)]));
  const evIds = returnedIn(candInfo.calls);
  const candParents = parentIdvTokens(candInfo.calls);
  const refCited = new Set(ref ? recordIds(ref.answer ?? '') : []);
  // Companies (UEI/DUNS/CAGE) and fiscal periods are not records, here as in idFates and missForensics.
  const notRecords = entityIds(`${cand.answer ?? ''}\n${candInfo.text}\n${ref?.answer ?? ''}\n${refInfo.text}`);
  const ownFinds = recordIds(cand.answer ?? '').filter((x) => (evIds.has(x) || candParents.has(x)) && !refCited.has(x) && !notRecords.has(x) && !DATE_LIKE.test(x));

  const customerIds = idTokens(`${question}\n${attachments}`);
  const refEv = ref ? new Set([...customerIds, ...returnedIn(refInfo.calls)]) : new Set<string>();
  const refParents = ref ? parentIdvTokens(refInfo.calls) : new Set<string>();
  const fates = ref
    ? idFates(ref.answer ?? '', cand.answer ?? '', [{ text: `${question}\n${attachments}`, truncated: false }, ...candInfo.calls], candInfo.cut, refInfo.text)
    : [];
  const missed: MissedId[] = [];
  const refTruncated: string[] = [];
  const refUnknownIds: string[] = [];
  const refUnsupported: string[] = [];

  for (const f of fates) {
    const supported = refEv.has(f.id);
    if (supported) {
      if (f.fate === 'in_both_answers') continue;
      const fate: MissFate = f.fate === 'never_retrieved' && !candInfo.cut && candInfo.unrecorded ? 'unknown_unrecorded' : f.fate;
      missed.push({ id: f.id, fate });
    } else if (refParents.has(f.id)) {
      // Parent IDV referenced inside a returned CONT_AWD key: grounded in reference evidence (not fabricated),
      // while never promoted into candidate `missed` (honoring #3547 returnedIdTokens semantics).
      continue;
    } else if (refInfo.cut) {
      refTruncated.push(f.id);
    } else if (refInfo.unrecorded) {
      refUnknownIds.push(f.id);
    } else {
      refUnsupported.push(f.id);
    }
  }

  const audit = auditOf(question, attachments, cand);
  const causes: Partial<Record<FailureCause, number>> = {};
  const add = (c: FailureCause | null, n = 1) => { if (c && n > 0) causes[c] = (causes[c] ?? 0) + n; };
  for (const f of missed) add(mechanicalCause(f.fate as 'never_retrieved' | 'retrieved_not_written' | 'unknown_truncated' | 'unknown_unrecorded'));
  for (const r of audit) {
    if (r.status !== 'fail') continue;
    add(mechanicalCause(r.row), r.findings.filter((f) => f.severity === 'hard').length);
  }
  return {
    id, run,
    candidate: { audit, ownFinds, calls: candCalls.length },
    reference: ref ? { audit: auditOf(question, attachments, ref), calls: refCalls.length } : null,
    missed, refTruncated, refUnknown: refUnknownIds, refUnsupported, causes,
  };
}

export interface PromptEntry { id: string; prompt?: string; question?: string; turns?: string[]; follow_up_of?: string; attachments?: string[] }

/**
 * Resolve multi-turn customer messages via canonical caseTurns() and load fixture attachments separately.
 * Earlier customer turns count as both evidence and status source; attachments count as evidence ONLY (never status).
 */
export function loadPromptInput(
  p: PromptEntry,
  byId: ReadonlyMap<string, TurnCase> = new Map(),
  fixturesDir = FIXTURES_DIR,
): { question: string; attachments: string } {
  const turnCase: TurnCase = { id: p.id, prompt: p.prompt ?? p.question ?? '', turns: p.turns, follow_up_of: p.follow_up_of };
  const question = caseTurns(turnCase, byId).join('\n\n');
  const attachments = (p.attachments ?? []).map((f) => readFileSync(join(fixturesDir, f), 'utf8')).join('\n\n');
  return { question, attachments };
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

const byStatus = (a: AuditResult[], st: AuditStatus) => a.filter((r) => r.status === st).map((r) => r.row);
const STATUS_TAG: Record<Exclude<AuditStatus, 'pass'>, string> = { fail: 'WRONG', needs_review: 'REVIEW', truncated: 'TRUNCATED', unknown: 'UNKNOWN' };

function main(argv: string[]): number {
  const parsed = parseAuditArgs(argv);
  if ('error' in parsed) { console.error(parsed.error); return 2; }
  const { runDir, candidate, reference, promptsFile, runs, only, json } = parsed;
  const file = JSON.parse(readFileSync(resolve(promptsFile), 'utf8'));
  const rawPrompts: PromptEntry[] = Array.isArray(file) ? file : (file.held_out_questions ?? file.prompts ?? file.questions ?? []);
  const byId = new Map<string, TurnCase>(
    rawPrompts.map((p) => [p.id, { id: p.id, prompt: p.prompt ?? p.question ?? '', turns: p.turns, follow_up_of: p.follow_up_of }]),
  );
  const prompts = rawPrompts.filter((p) => !only.size || only.has(p.id));
  const cards: Scorecard[] = [];
  const skipped: string[] = [];
  const globalParts: Parameters<typeof acrossQuestions>[0] = [];
  for (const p of prompts) {
    const { question, attachments } = loadPromptInput(p, byId);
    const qRuns: ForensicRun[] = [];
    let qReference = '';
    let qRefEvidence = '';
    for (const run of runs) {
      const c = load(runDir, candidate, p.id, run), r = load(runDir, reference, p.id, run);
      qRuns.push(loadEvidenceRun(runDir, candidate, p.id, run));
      if (typeof r !== 'string') {
        qReference += `\n${r.answer ?? ''}`;
        qRefEvidence += `\n${(r.tool_calls ?? []).filter((x) => !x.tool_error).map((x) => x.result_excerpt ?? '').join('\n')}`;
      }
      if (typeof c === 'string') { skipped.push(`${p.id}.r${run}: ${c}`); continue; }
      if (typeof r === 'string') skipped.push(`${p.id}.r${run}: reference ${r} (candidate audited alone)`);
      cards.push(scorecard(question, c as Trace, typeof r === 'string' ? null : (r as Trace), p.id, run, attachments));
    }
    if (qRuns.length) globalParts.push({ id: p.id, referenceAnswer: qReference, referenceEvidence: qRefEvidence, runs: qRuns });
  }
  const distinctOwnFinds = new Set(cards.flatMap((s) => s.candidate.ownFinds));
  const distinctMisses = runs.length > 1 && globalParts.length ? acrossQuestions(globalParts) : null;
  if (json) {
    const distinct = runs.length > 1 ? { ownFinds: [...distinctOwnFinds], referenceRecords: distinctMisses?.records ?? [] } : undefined;
    console.log(JSON.stringify({ candidate, reference, skipped, ...(distinct ? { distinct } : {}), cards }, null, 1));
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
      const revF = r.findings.filter((f) => f.severity === 'review');
      const mainF = r.findings.filter((f) => f.severity !== 'review');
      if (r.status === 'needs_review') {
        console.log(`  ${STATUS_TAG.needs_review} ${r.row}: ${r.findings.map((f) => f.text).join(' | ')}`);
        continue;
      }
      // A row has one status, so a review finding beside a fail / truncated / unknown one is printed under its own tag.
      if (mainF.length) console.log(`  ${r.status === 'fail' ? 'WRONG' : STATUS_TAG[r.status as Exclude<AuditStatus, 'pass'>]} ${r.row}: ${mainF.map((f) => f.text).join(' | ')}`);
      if (revF.length) console.log(`  ${STATUS_TAG.needs_review} ${r.row}: ${revF.map((f) => f.text).join(' | ')}`);
    }
    if (s.reference) {
      const refNotes = [
        byStatus(s.reference.audit, 'needs_review').length ? `review: ${byStatus(s.reference.audit, 'needs_review').join(', ')}` : '',
        byStatus(s.reference.audit, 'truncated').length ? `truncated: ${byStatus(s.reference.audit, 'truncated').join(', ')}` : '',
        byStatus(s.reference.audit, 'unknown').length ? `unknown: ${byStatus(s.reference.audit, 'unknown').join(', ')}` : '',
      ].filter(Boolean).join('; ');
      console.log(`  reference, same audit: ${failingClaimCount(s.reference.audit)} failing claims${refNotes ? `; ${refNotes}` : ''}`);
    }
    console.log(`  causes (code-assigned, objective fails only): ${Object.entries(s.causes).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}; review items / weak advice / presentation: needs expert review`);
    for (const [k, n] of Object.entries(s.causes)) totals[k as FailureCause] = (totals[k as FailureCause] ?? 0) + (n ?? 0);
  }
  const sum = (f: (s: Scorecard) => number) => cards.reduce((n, s) => n + f(s), 0);
  console.log(`\n${cards.length} of ${prompts.length * runs.length} questions read${skipped.length ? ` (skipped: ${skipped.join('; ')})` : ''}.`);
  const multi = runs.length > 1;
  if (multi) console.log(`Totals below are summed over ${cards.length} question-runs (${runs.length} runs per question): one record can count once per run, so they are per-run-pair totals, not distinct-record counts.`);
  console.log(`Candidate${multi ? ` (summed over ${cards.length} question-runs)` : ''}: ${sum((s) => s.candidate.ownFinds.length)} records found on its own; ${sum((s) => failingClaimCount(s.candidate.audit))} failing claims; ${sum((s) => byStatus(s.candidate.audit, 'needs_review').length)} review rows; ${sum((s) => byStatus(s.candidate.audit, 'truncated').length)} truncated rows; ${sum((s) => byStatus(s.candidate.audit, 'unknown').length)} unknown rows; ${sum((s) => reviewFindingsBehindOtherStatus(s.candidate.audit))} more review findings inside fail / truncated / unknown rows.`);
  console.log(`Reference${multi ? ` (summed over ${cards.length} question-runs)` : ''}: ${sum((s) => (s.reference ? failingClaimCount(s.reference.audit) : 0))} failing claims under the same audit.`);
  if (multi) {
    const d = distinctMisses?.counts;
    console.log(`Distinct records across all questions and runs: ${distinctOwnFinds.size} found on its own by the candidate (unique ids)${d ? `; reference records: used ${d.used}, retrieved but never used ${d.retrieved_not_used}, never retrieved in ANY run ${d.never_retrieved}, unknown (cut) ${d.unknown_truncated}` : ''}.`);
  }
  console.log(`Causes (code-assigned, candidate${multi ? `, summed over ${cards.length} question-runs` : ''}): ${Object.entries(totals).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}.`);
  console.log('Exploratory offline audit only. Not decided by code: heuristic checks, ambiguous language, eligibility interpretation, weak advice, poor presentation, and whether advice helps the customer (expert review).');
  return cards.length ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
