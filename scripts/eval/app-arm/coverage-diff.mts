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
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { continuationV2, requirementsForV2, statusV2, type ToolCallEvidence } from '../../../src/lib/ask-mindy/harness/requirements';

interface Call { tool: string; args?: Record<string, unknown>; tool_error?: boolean; result_excerpt?: string; truncated?: boolean }
interface Trace { answer?: string; tool_calls?: Call[]; error?: string | null }

/**
 * Record ids: a letter-and-digit token of 8 to 40 characters with at least 3 digits and 2 letters (80KSC024FA110,
 * 70RTAC26R00000007, PANMCC-27-P-0000061064, 80KSC027VABHB3_RFI). Dollar figures, dates and NAICS codes have no
 * letters. Reports, Federal Register entries and standards (GAO-26-107850, FR-2025-08-27, NIST-800-171) are not
 * records. A 12-character UEI can still match: it is reported like a record id (Neon review of #3527).
 */
const ID = /(?<![A-Za-z0-9_-])(?=[A-Z0-9_-]*\d[A-Z0-9_-]*\d[A-Z0-9_-]*\d)(?=[A-Z0-9_-]*[A-Z][A-Z0-9_-]*[A-Z])[A-Z0-9][A-Z0-9_-]{6,38}[A-Z0-9](?![A-Za-z0-9_-])/g;
const NOT_RECORD = /^(?:GAO|FR|NIST|ISO|IEC|FAR|DFARS|MIL|FIPS|SP|NFPA|ASTM|ANSI|IEEE|UFC|OSHA|PL|HR|EO|OMB)-/;
const norm = (s: string) => s.replace(/[-_]/g, '').toUpperCase();

/**
 * USAspending's long award key (CONT_IDV_W9115123D0003_9700, CONT_AWD_<order>_<agency>_<vehicle>_<agency>) is the same
 * contract as its own number: counted once, as that number (step 13: 80KSC022DA002 was named in the answer but its
 * CONT_IDV form counted as not used).
 */
export const contractOfKey = (text: string) => text.replace(/CONT_(?:AWD|IDV)_([A-Z0-9-]+?)_[0-9A-Z]{4}(?:_[A-Z0-9-]+?_[0-9A-Z]{4})?(?![A-Z0-9])/g, '$1');

export function recordIds(text: string): string[] {
  return [...new Set((contractOfKey(text).match(ID) ?? []).filter((x) => !NOT_RECORD.test(x)).map(norm))];
}

// branch-tests-ok: idFates()/idTokens() are covered in src/lib/ask-mindy/harness/coverage-diff.unit.test.ts (whole-token record ids).
/** Whole record-id tokens in `text` (case-insensitive): `W1AB1226F0101` never matches inside `W1AB1226F01010`. */
export const idTokens = (text: string): Set<string> => new Set(recordIds(text.toUpperCase()));

export type IdFate = { id: string; fate: 'in_both_answers' | 'retrieved_not_written' | 'never_retrieved' | 'unknown_truncated' };

/**
 * Why each id the reference answer cites is (or is not) in the candidate's answer. `evidenceCut`: a successful
 * candidate result was cut at the trace limit, so an id missing from the saved excerpt may still have been retrieved:
 * it is `unknown_truncated`, never counted as never retrieved (Codex review of #3527).
 */
export function idFates(referenceAnswer: string, candidateAnswer: string, candidateEvidence: string, evidenceCut = false): IdFate[] {
  const candAnswer = new Set(recordIds(candidateAnswer));
  const ev = idTokens(candidateEvidence);
  return recordIds(referenceAnswer).map((id) => ({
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

function main(argv: string[]): number {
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
  for (const p of prompts) {
    if (only.size && !only.has(p.id)) continue;
    const reqs = requirementsForV2(p.prompt);
    for (const run of runs) {
      const c = load(runDir, candidate, p.id, run), r = load(runDir, reference, p.id, run);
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
      const evidence = cCalls.filter((x) => !x.tool_error).map((x) => x.result_excerpt ?? '').join('\n');
      const fates = idFates(r.answer ?? '', c.answer ?? '', evidence, cCalls.some((x) => !x.tool_error && x.truncated));
      for (const f of fates) totals[f.fate]++;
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
      for (const f of miss) console.log(`  id ${f.id}: ${f.fate === 'never_retrieved' ? 'NEVER RETRIEVED by ' + candidate : f.fate === 'unknown_truncated' ? 'not in the saved evidence, but a result was cut in the trace (unknown)' : 'retrieved by ' + candidate + ' but not in its answer'}`);
      console.log(`  current harness on ${candidate}'s calls: ${cont ? `continues (core not investigated: ${gaps.join(', ') || 'partial/unavailable with untried tools'})` : 'no continuation'}`);
    }
  }
  if (argv.includes('--json')) { console.log(JSON.stringify({ candidate, reference, totals, skipped, rows }, null, 1)); return 0; }
  console.log(`\n${totals.pairs} pairs. Reference-cited ids: never retrieved by ${candidate} ${totals.never_retrieved}, retrieved but not written ${totals.retrieved_not_written}, in both answers ${totals.in_both_answers}, unknown (evidence cut in the trace) ${totals.unknown_truncated}.`);
  if (skipped.length) console.log(`Skipped ${skipped.length} pair(s), not counted: ${skipped.join('; ')}`);
  console.log(`Current harness would send a continuation on ${totals.continued}/${totals.pairs} of ${candidate}'s saved runs.`);
  return 0;
}

// pathToFileURL: a relative path or a folder name with a space ("Market Assasin") must still run (Neon review of #3527).
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
