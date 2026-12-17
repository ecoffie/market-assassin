/* eslint-disable @typescript-eslint/no-explicit-any -- untyped grade and transcript JSON */
/**
 * Report for a research-coverage run (docs/benchmarks/research-coverage): reads <runDir>/grades-pooled.json
 * (scripts/eval/mcp-arm/grade-pooled.mts) and the transcripts, and prints markdown:
 *  - per arm: pass / fail / ungraded answers (src/lib/evals/pooled-grading.ts answerVerdict), answer cost (unpriced
 *    answers counted apart, never as $0) and errored answers;
 *  - for the candidate: per-job pass^k and per-answer pass rate, and the demand-weighted rate (jobs it did not measure
 *    are listed, never counted as zero);
 *  - candidate vs each reference, only on cells both answered and the pool was built (same question, same run);
 *  - every failing candidate answer with what failed.
 * Writes nothing unless --out is given. No network.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/research-coverage-report.mts <runDir> \
 *     [--candidate research-haiku-5.5-harness] [--references research-fable-5.2,opus-5.5-medium] [--out report.md]
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { alreadySpent, answerVerdict, headToHead, summarizeArms, weightedForArm, type CellResult } from '../../src/lib/evals/pooled-grading';
import { demandWeights, type Job } from '../../src/lib/evals/research-coverage';

const argv = process.argv.slice(2);
const opt = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const runDir = argv[0];
if (!runDir || runDir.startsWith('--')) { console.error('usage: research-coverage-report.mts <runDir> [--candidate cfg] [--references a,b] [--out report.md]'); process.exit(2); }
const candidate = opt('candidate', 'research-haiku-5.5-harness')!;
const references = opt('references', 'research-fable-5.2,opus-5.5-medium')!.split(',').filter(Boolean);

const grades = JSON.parse(readFileSync(join(runDir, 'grades-pooled.json'), 'utf8'));
const results: CellResult[] = grades.results;
const jobs: Job[] = JSON.parse(readFileSync('docs/benchmarks/research-coverage/jobs.json', 'utf8')).jobs;
const cases: any[] = JSON.parse(readFileSync('docs/benchmarks/research-coverage/candidates.json', 'utf8')).prompts;
const jobOf = Object.fromEntries(cases.map((c) => [c.id, c.job]));
const runs: string[] = grades.runs;
const out: string[] = [];
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');

out.push(`# Research coverage run: ${runDir}`, '', `Judge ${grades.judge}, judge cost ~$${Number(grades.judge_cost_usd_all_passes ?? grades.judge_cost_usd ?? 0).toFixed(2)} over all grading passes` +
  ((grades.judge_unpriced_calls_all_passes ?? grades.judge_unpriced_calls) ? `, ${grades.judge_unpriced_calls_all_passes ?? grades.judge_unpriced_calls} judge call(s) with no price reported` : '') + '.');
if (grades.stopped) out.push('', `**Grading stopped at its budget: ${grades.cells_left.length} cell(s) not graded.** Numbers below cover graded cells only.`);
if (grades.unscored_rubric?.length) out.push('', `Rubric cases answered but not scored (no rubric grader yet): ${grades.unscored_rubric.length}.`);

// Answer cost and errors, from the transcripts.
out.push('', '## Arms', '', `Answers in graded runs (${runs.join(', ')}). Not yet graded = answered but no grade (grading stopped, or not run); it is never a pass or a fail.`, '',
  '| arm | answers | pass | fail | ungraded | not yet graded | rubric (unscored) | answer cost (all attempts) | unpriced attempts | errors |', '|---|---|---|---|---|---|---|---|---|---|');
const summary = summarizeArms(results, jobOf, runs);
const armDirs = readdirSync(runDir).filter((d) => statSync(join(runDir, d)).isDirectory());
const errors: string[] = [];
const gradedCells = new Set(results.flatMap((c) => Object.keys(c.systems).map((a) => `${a}|${c.prompt}|${c.run}`)));
const rubric = new Set(cases.filter((c) => c.grader === 'rubric').map((c) => c.id));
for (const a of armDirs) {
  let usd = 0, unpriced = 0, n = 0, err = 0, notGraded = 0, unscoredRubric = 0;
  for (const f of readdirSync(join(runDir, a)).filter((f) => /\.r\d+\.json$/.test(f))) {
    const [, id, run] = f.match(/^(.+)\.r(\d+)\.json$/)!;
    if (!runs.includes(run)) continue; // same runs as the verdict columns
    let t: any;
    try { t = JSON.parse(readFileSync(join(runDir, a, f), 'utf8')); } catch { t = { cost_usd: null, error: 'transcript unreadable' }; }
    n++;
    if (rubric.has(id)) unscoredRubric++; else if (!gradedCells.has(`${a}|${id}|${run}`)) notGraded++;
    const c = alreadySpent([t]); // the answer plus any earlier attempts a retry carried forward
    usd += c.usd; unpriced += c.unpriced;
    if (t.error || !t.answer) { err++; errors.push(`${a} ${f.replace('.json', '')}: ${String(t.error || 'no answer').split('\n')[0].slice(0, 160)}`); }
  }
  const s = summary[a] ?? { pass: 0, fail: 0, ungraded: 0 };
  out.push(`| ${a} | ${n} | ${s.pass} | ${s.fail} | ${s.ungraded} | ${notGraded} | ${unscoredRubric} | $${usd.toFixed(2)} | ${unpriced} | ${err} |`);
}

// Candidate per job.
const cand = summary[candidate];
if (cand) {
  out.push('', `## ${candidate} by job`, '', `pass^${runs.length} = cases where every run was graded and passed.`, '',
    '| job | pass^k | per-answer pass | ungraded answers |', '|---|---|---|---|');
  for (const j of jobs) {
    const r = cand.jobs[j.id];
    if (!r) continue;
    out.push(`| ${j.id} | ${r.passAll}/${r.cases} | ${r.passes}/${r.answers} (${pct(r.passes, r.answers)}) | ${r.ungraded} |`);
  }
  const w = weightedForArm(cand, demandWeights(jobs));
  out.push('', `Demand-weighted per-answer pass rate: ${w.rate === null ? 'not measurable' : `${(100 * w.rate).toFixed(1)}%`} over ${(100 * w.measured_share).toFixed(0)}% of real demand.` +
    (w.unmeasured.length ? ` Not measured: ${w.unmeasured.join(', ')}.` : ''));
  const uw = Object.entries(w.unweighted);
  if (uw.length) out.push('', `Jobs with no recorded demand (reported on their own, not in the weighted rate): ${uw.map(([j, r]) => `${j} ${(100 * r).toFixed(0)}%`).join(', ')}.`);
}

// Head to head.
for (const ref of references) {
  const h = headToHead(results, [candidate, ref]);
  out.push('', `## ${candidate} vs ${ref}`, '', `Cells both answered and graded, pooled: ${h.cells}.` + (h.skipped_ungraded ? ` Left out because one arm is ungraded: ${h.skipped_ungraded}.` : ''));
  if (!h.cells) continue;
  out.push('', '| arm | pass | fail | ungraded | pooled facts covered | decision-critical covered |', '|---|---|---|---|---|---|');
  for (const a of [candidate, ref]) {
    const b = h.byArm[a];
    out.push(`| ${a} | ${b.pass} | ${b.fail} | ${b.ungraded} | ${b.covered}/${b.pool} (${pct(b.covered, b.pool)}) | ${b.covered_critical}/${b.pool_critical} (${pct(b.covered_critical, b.pool_critical)}) |`);
  }
}

// Failing candidate answers.
const fails = results.flatMap((c) => {
  const r = c.systems[candidate];
  return r && answerVerdict(r) === 'fail' ? [`- ${c.prompt} r${c.run} (${jobOf[c.prompt] ?? '?'}): ` + [
    r.ungrounded?.length ? `ungrounded: ${r.ungrounded.slice(0, 3).join('; ')}` : '',
    r.invented?.length ? `invented: ${r.invented.slice(0, 5).join(', ')}` : '',
  ].filter(Boolean).join(' · ')] : [];
});
out.push('', `## Failing ${candidate} answers (${fails.length})`, '', ...(fails.length ? fails : ['none']));
out.push('', `## Errored answers (${errors.length})`, '', ...(errors.length ? errors.map((e) => `- ${e}`) : ['none']));

const md = out.join('\n');
console.log(md);
const o = opt('out');
if (o) writeFileSync(o, md + '\n');
