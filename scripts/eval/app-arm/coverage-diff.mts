/**
 * Offline coverage diff between two arms of an app-arm run (no model calls, no network, no cost).
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/app-arm/coverage-diff.mts <runDir> \
 *     [--candidate research-haiku-5.5-harness] [--reference research-fable-5.2] \
 *     [--prompts docs/benchmarks/action-plan/prompts.json] [--runs 1,2,3] [--only AP3,AP7] [--json]
 *
 * Reads <runDir>/<system>/<id>.r<run>.json (scripts/eval/app-arm/run.mts traces) and, per question and run, prints:
 *   - the tools (with their main arguments) the reference called that the candidate never called;
 *   - every record id (notice, solicitation, contract or order number) the reference answer cites, sorted by why the
 *     candidate lacks it: never retrieved (search coverage) or retrieved but left out of the answer (writing);
 *   - what the CURRENT harness asks for on that question (requirementsForV2) and the continuation it would send on the
 *     candidate's saved calls (statusV2 + continuationV2). A continuation the saved run never got is a gap the current
 *     code now closes; "none" on a question the candidate lost means the cause is elsewhere.
 * Built for the action-plan benchmark of 2026-12-19 (Haiku + harness lost to Fable 4-2-21 on coverage).
 */
// branch-tests-ok: its tests live in src/lib/ask-mindy/harness/coverage-diff.unit.test.ts (idFates, load, recordIds, callLabel)
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { continuationV2, requirementsForV2, statusV2, type ToolCallEvidence } from '../../../src/lib/ask-mindy/harness/requirements';
import { acrossQuestions, DATE_LIKE, entityIds, returnedIdTokens, missForensics, recordIds as libRecordIds, type ForensicRun, type MissForensics } from '../../../src/lib/evals/miss-forensics';

interface Call { tool: string; args?: Record<string, unknown>; tool_error?: boolean; result_excerpt?: string; truncated?: boolean }
interface Trace { answer?: string; tool_calls?: Call[]; error?: string | null }

/** Record ids: one rule, shared with the cross-run forensics (src/lib/evals/miss-forensics.ts). */
export const recordIds = libRecordIds;

export type IdFate = { id: string; fate: 'in_both_answers' | 'retrieved_not_written' | 'never_retrieved' | 'unknown_truncated' };

/**
 * Why each id the reference answer cites is (or is not) in the candidate's answer. `evidenceCut`: a successful
 * candidate result was cut at the trace limit, so an id missing from the saved excerpt may still have been retrieved:
 * it is `unknown_truncated`, never counted as never retrieved (Codex review of #3527).
 */
export function idFates(referenceAnswer: string, candidateAnswer: string, candidateEvidence: string | { text: string; truncated: boolean }[], evidenceCut = false, referenceEvidence = ''): IdFate[] {
  const candAnswer = new Set(recordIds(candidateAnswer));
  // Per call, so a cut excerpt's open echo is dropped from that call only (Neon on #3547).
  const calls = typeof candidateEvidence === 'string' ? [{ text: candidateEvidence, truncated: evidenceCut }] : candidateEvidence;
  const ev = new Set(calls.flatMap((c) => [...returnedIdTokens(c.text, c.truncated)])); // whole ids only (W912DY24C0001 is not inside W912DY24C00010), query echoes left out (Codex on #3547)
  // Company ids (UEI/DUNS/CAGE) and dates are not records, here as in missForensics, which also reads the reference's
  // own tool output (Neon on #3547: a UEI only there was excluded cross-run but counted per run).
  const entities = entityIds(`${referenceAnswer}\n${calls.map((c) => c.text).join('\n')}\n${referenceEvidence}`);
  return recordIds(referenceAnswer).filter((id) => !entities.has(id) && !DATE_LIKE.test(id)).map((id) => ({
    id,
    fate: candAnswer.has(id) ? 'in_both_answers' : ev.has(id) ? 'retrieved_not_written' : evidenceCut ? 'unknown_truncated' : 'never_retrieved',
  }));
}

/** "find_opportunities(agency=DHS, query=IT services)": the arguments that steer a search, short. */
export function callLabel(c: Call): string {
  const a = c.args ?? {};
  const keys = ['query', 'keywords', 'keyword', 'agency', 'agency_name', 'office', 'naics', 'naics_code', 'psc', 'state', 'location', 'set_aside', 'recipient', 'contractor', 'name', 'uei', 'solicitation', 'notice_id', 'piid'];
  const parts = keys.filter((k) => a[k] !== undefined && a[k] !== '' && a[k] !== null).map((k) => `${k}=${JSON.stringify(a[k]).slice(0, 60)}`);
  return `${c.tool}(${parts.join(', ')})${c.tool_error ? ' [error]' : ''}`;
}

/** A trace, or why it cannot be compared: missing, unreadable, errored or empty answers never enter the totals. */
export function load(runDir: string, sys: string, id: string, run: number): Trace | string {
  const f = join(runDir, sys, `${id}.r${run}.json`);
  if (!existsSync(f)) return `${sys} missing`;
  let t: Trace;
  try { t = JSON.parse(readFileSync(f, 'utf8')) as Trace; } catch { return `${sys} unreadable`; }
  if (t.error) return `${sys} errored`;
  if (!String(t.answer ?? '').trim()) return `${sys} empty answer`;
  return t;
}

/**
 * A candidate trace for the cross-run retrieval check: any trace file that parses, even when its pair partner is
 * missing or it errored or answered nothing. Its successful tool results were still retrieved (Codex on #3547).
 */
export function loadEvidenceRun(runDir: string, sys: string, id: string, run: number): ForensicRun {
  const f = join(runDir, sys, `${id}.r${run}.json`);
  // A requested run with no file, or an unreadable one, is a run we cannot see: what it might have retrieved is
  // unknown, never "never retrieved in ANY run" (break-it pass on #3547; CLAUDE.md rule 5).
  const unseen: ForensicRun = { run: `r${run}`, answer: '', calls: [], incomplete: true };
  if (!existsSync(f)) return unseen;
  let t: Trace;
  try { t = JSON.parse(readFileSync(f, 'utf8')) as Trace; } catch { return unseen; } // trap-ok: returned as an incomplete run, so its records are unknown
  return {
    run: `r${run}`,
    answer: t.answer ?? '',
    calls: (t.tool_calls ?? []).map((x) => ({ tool: x.tool, evidence: x.result_excerpt ?? '', truncated: !!x.truncated, error: !!x.tool_error })),
    // A crashed or empty run may have stopped before retrieving: what it lacks is unknown, not "never retrieved".
    incomplete: !!t.error || !String(t.answer ?? '').trim(),
  };
}

export function main(argv: string[]): number {
  const runDir = argv[0];
  const arg = (k: string, d: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? (argv[i + 1] ?? d) : d; };
  if (!runDir || runDir.startsWith('--')) { console.error('usage: coverage-diff.mts <runDir> [--candidate A] [--reference B] [--prompts file] [--runs 1,2,3] [--only ids] [--json]'); return 2; }
  const candidate = arg('candidate', 'research-haiku-5.5-harness');
  const reference = arg('reference', 'research-fable-5.2');
  const runs = arg('runs', '1,2,3').split(',').map(Number);
  const only = new Set(arg('only', '').split(',').filter(Boolean));
  const prompts: Array<{ id: string; prompt: string }> = JSON.parse(readFileSync(resolve(arg('prompts', 'docs/benchmarks/action-plan/prompts.json')), 'utf8')).prompts;
  const rows: unknown[] = [];
  const skipped: string[] = [];
  const totals = { never_retrieved: 0, retrieved_not_written: 0, in_both_answers: 0, unknown_truncated: 0, continued: 0, pairs: 0 };
  // Per question, across runs: a record is "never found" only if NO run retrieved it (T9, known-traps.md).
  const acrossRuns: Array<{ id: string; forensics: MissForensics }> = [];
  // Every question's runs and reference, for the global per-record table (Codex on #3547: judge each record against ALL traces).
  const globalParts: Parameters<typeof acrossQuestions>[0] = [];
  for (const p of prompts) {
    if (only.size && !only.has(p.id)) continue;
    const reqs = requirementsForV2(p.prompt);
    const qRuns: ForensicRun[] = [];
    let qReference = '';
    let qRefEvidence = ''; // the reference's own tool results: its company ids (UEI/DUNS/CAGE) are not records
    for (const run of runs) {
      const c = load(runDir, candidate, p.id, run), r = load(runDir, reference, p.id, run);
      // Cross-run forensics take every valid candidate trace and every valid reference answer on their own: a candidate
      // run whose reference trace is missing, or that errored or answered nothing, still retrieved what it retrieved (Codex on #3547).
      qRuns.push(loadEvidenceRun(runDir, candidate, p.id, run));
      if (typeof r !== 'string') {
        qReference += `\n${r.answer ?? ''}`;
        qRefEvidence += `\n${(r.tool_calls ?? []).filter((x) => !x.tool_error).map((x) => x.result_excerpt ?? '').join('\n')}`;
      }
      if (typeof c === 'string' || typeof r === 'string') {
        const why = `${p.id}.r${run}: ${[c, r].filter((x) => typeof x === 'string').join(' + ')}`;
        skipped.push(why);
        console.error(`skipped ${why}`); // stderr, so --json stdout stays valid JSON
        continue;
      }
      totals.pairs++;
      const cCalls = c.tool_calls ?? [], rCalls = r.tool_calls ?? [];
      const cTools = new Set(cCalls.map((x) => x.tool));
      const refOnly = rCalls.filter((x) => !cTools.has(x.tool)).map(callLabel);
      const evidence = cCalls.filter((x) => !x.tool_error).map((x) => ({ text: x.result_excerpt ?? '', truncated: !!x.truncated }));
      const refEvidence = rCalls.filter((x) => !x.tool_error).map((x) => x.result_excerpt ?? '').join('\n');
      const fates = idFates(r.answer ?? '', c.answer ?? '', evidence, cCalls.some((x) => !x.tool_error && x.truncated), refEvidence);
      for (const f of fates) totals[f.fate]++; // trap-ok: per-run-pair tally, printed as "summed over run pairs"; per-record fates come from missForensics
      const ev: ToolCallEvidence[] = cCalls.map((x) => ({ tool: x.tool, result_excerpt: x.result_excerpt ?? '', is_error: !!x.tool_error }));
      const st = statusV2(reqs.requirements, ev);
      const cont = continuationV2(st, c.answer ?? '');
      if (cont) totals.continued++;
      const gaps = st.filter((s) => s.core && s.status === 'not_investigated').map((s) => s.id);
      rows.push({ id: p.id, run, type: reqs.type, candidate_calls: cCalls.map(callLabel), reference_calls: rCalls.map(callLabel), reference_only_tools: refOnly, ids: fates, core_not_investigated: gaps, harness_would_continue: !!cont });
      if (argv.includes('--json')) continue;
      console.log(`\n=== ${p.id}.r${run}  [${reqs.type}]  ${candidate} ${cCalls.length} calls · ${reference} ${rCalls.length} calls`);
      console.log(`  ${candidate}: ${cCalls.map(callLabel).join(' → ') || '(no calls)'}`);
      console.log(`  ${reference}: ${rCalls.map(callLabel).join(' → ') || '(no calls)'}`);
      if (refOnly.length) console.log(`  only ${reference} called: ${refOnly.join('; ')}`);
      const miss = fates.filter((f) => f.fate !== 'in_both_answers');
      for (const f of miss) console.log(`  id ${f.id}: ${f.fate === 'never_retrieved' ? 'not retrieved in THIS run by ' + candidate : f.fate === 'unknown_truncated' ? 'not in the saved evidence, but a result was cut in the trace (unknown)' : 'retrieved by ' + candidate + ' but not in its answer'}`);
      console.log(`  current harness on ${candidate}'s calls: ${cont ? `continues (core not investigated: ${gaps.join(', ') || 'partial/unavailable with untried tools'})` : 'no continuation'}`);
    }
    if (qRuns.length && qReference.trim()) acrossRuns.push({ id: p.id, forensics: missForensics(qReference, qRuns, { referenceEvidence: qRefEvidence }) });
    if (qRuns.length) globalParts.push({ id: p.id, referenceAnswer: qReference, referenceEvidence: qRefEvidence, runs: qRuns });
  }
  if (argv.includes('--json')) { // report_data: the input scripts/eval/report-lint.mts checks a written summary against (T9).
    const merged = globalParts.length ? acrossQuestions(globalParts) : null;
    const report_data = { records: merged ? merged.records.map((r) => ({ id: r.id, fate: r.fate })) : [] };
    console.log(JSON.stringify({ candidate, reference, totals, across_runs: acrossRuns, report_data, skipped, rows }, null, 1)); return 0; }
  console.log(`\n${totals.pairs} pairs. Per-run labels SUMMED over run pairs (one record can count once per run; not a record count): not retrieved in that run ${totals.never_retrieved}, retrieved but not written ${totals.retrieved_not_written}, in both answers ${totals.in_both_answers}, unknown (evidence cut in the trace) ${totals.unknown_truncated}.`);
  // One record per id across questions AND runs, strongest fate wins (Codex on #3547): these are the numbers to report.
  if (!globalParts.length) console.log('No question had a usable candidate run: no per-record table.');
  else {
    const all = acrossQuestions(globalParts);
    const c = all.counts;
    console.log(`Per distinct record across all questions and runs (the numbers to report): used ${c.used}, retrieved but never used ${c.retrieved_not_used}, never retrieved in ANY run ${c.never_retrieved}, unknown (cut) ${c.unknown_truncated}. Excluded from counts: ${all.excluded.entity.length} company ids (UEI/DUNS/CAGE), ${all.excluded.date.length} dates.`);
    // Share of the retrieved-but-never-used RECORDS each tool returned: one record from two tools counts for both, so
    // shares can add up past 100% (Codex on #3547; the same denominator as missForensics().topTools).
    if (c.retrieved_not_used) console.log(`Retrieved-but-never-used by tool (share of the ${c.retrieved_not_used} records; a record two tools returned counts for both): ${all.topTools.map((t) => `${t.tool} ${t.records} (${Math.round(100 * t.share)}%)`).join(', ')}`);
  }
  if (skipped.length) console.log(`Skipped ${skipped.length} pair(s), not counted: ${skipped.join('; ')}`);
  console.log(`Current harness would send a continuation on ${totals.continued}/${totals.pairs} of ${candidate}'s saved runs.`);
  return 0;
}

// pathToFileURL: a relative path or a folder name with a space ("Market Assasin") must still run (Neon review of #3527).
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
