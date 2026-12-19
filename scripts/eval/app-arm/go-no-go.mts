/* eslint-disable @typescript-eslint/no-explicit-any -- untyped report.mts JSON */
/**
 * One verdict for turning the Ask Mindy harness on in production, from the two runs Eric makes himself:
 *   --gate <dir>   output of `npm run eval -- --suite ask-mindy --configs <baseline>,<candidate> --runs 3 --only <blockers + B1-B7>`
 *   <dir> ...      run dirs of scripts/eval/app-arm/run.mts after grade-pooled.mts (+ thoroughness.mts), e.g. the V and B dirs
 * Prints the gate result, the five metrics per arm (decision-critical facts, invented names, recommendations with
 * evidence, cost per answer, seconds per answer), the five A1 pass marks, and one GO / NO-GO line. Writes nothing in the
 * repo (one temporary report.json under the OS temp dir).
 * A GO is advice only: the production flag (ASK_MINDY_HARNESS) changes only with Eric's explicit OK, then
 * docs/runbooks/ask-mindy-harness-rollout.md (#3359) watches it.
 *
 * Usage (repo root):
 *   npx tsx --tsconfig tsconfig.json scripts/eval/app-arm/go-no-go.mts --gate <gateDir> <vDir> <bDir> \
 *     [--baseline research-opus-5.5] [--candidate research-haiku-5.5-harness] [--runs 3] [--prompts V1,...,V8,B1,...,B7]
 * Completeness is checked: every frozen ask-mindy blocker (evals/golden/manifest.json group A) in both gate arms with
 * --runs runs, and every judged prompt x run cell graded for both arms. Anything missing is NO-GO.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateVerdict, goNoGo, judgedCoverage, unequalAnswers, type MarksVerdict } from '../../../src/lib/evals/go-no-go';
import type { SuiteRun } from '../../../src/lib/evals/types';

const argv = process.argv.slice(2);
const opt = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const taken = new Set(['--gate', '--baseline', '--candidate', '--runs', '--prompts'].flatMap((f) => { const i = argv.indexOf(f); return i >= 0 ? [i, i + 1] : []; }));
const runDirs = argv.filter((a, i) => !taken.has(i) && !a.startsWith('--'));
const baseline = opt('baseline', 'research-opus-5.5')!;
const candidate = opt('candidate', 'research-haiku-5.5-harness')!;
const gateDir = opt('gate');
const runs = Number(opt('runs', '3'));
if (!Number.isInteger(runs) || runs < 1) { console.error(`--runs must be a positive integer, got ${opt('runs')}`); process.exit(2); }
// Judged prompts: V1-V8 (frozen-v2) + B1-B7 unless --prompts says otherwise. Gate: every frozen ask-mindy blocker.
const prompts = (opt('prompts') ?? [...Array.from({ length: 8 }, (_, i) => `V${i + 1}`), ...Array.from({ length: 7 }, (_, i) => `B${i + 1}`)].join(',')).split(',');
const manifest = JSON.parse(readFileSync(join(process.cwd(), 'evals', 'golden', 'manifest.json'), 'utf8'));
const requiredBlockers: string[] = (manifest.groups.A.blockers as string[]).filter((id) => id.startsWith('ask-mindy/')).map((id) => id.slice('ask-mindy/'.length));
if (!gateDir && !runDirs.length) { console.error('usage: go-no-go.mts --gate <gateDir> <runDir> [<runDir> ...] [--baseline cfg] [--candidate cfg]'); process.exit(2); }

// 1. Gate run (blockers + B1-B7, harness vs Opus).
let base: SuiteRun | null = null, cand: SuiteRun | null = null;
if (gateDir && existsSync(gateDir)) {
  for (const f of readdirSync(gateDir).filter((f) => /^run-.*\.json$/.test(f))) {
    const r = JSON.parse(readFileSync(join(gateDir, f), 'utf8')) as SuiteRun;
    if ((r.config === baseline && base) || (r.config === candidate && cand)) { console.error(`two run files for ${r.config} in ${gateDir}: keep one`); process.exit(2); }
    if (r.config === baseline) base = r;
    if (r.config === candidate) cand = r;
  }
}
const gate = gateVerdict(base, cand, { required: requiredBlockers, runs });
console.log(`## Gate run${gateDir ? ` (${gateDir})` : ' (not given)'}`);
console.log(`blockers passed: ${baseline} ${gate.blockers.baseline} · ${candidate} ${gate.blockers.candidate}`);
for (const l of gate.lines) console.log(`  ${l}`);
console.log(`gate: ${gate.ok ? 'CLEAN' : 'NOT CLEAN'}`);

// 2. Judged comparison (V1-V8 + B1-B7) through report.mts, so the marks are computed in one place.
let marks: MarksVerdict | null = null;
const extra: string[] = [];
if (runDirs.length) {
  const out = join(mkdtempSync(join(tmpdir(), 'go-no-go-')), 'report.json');
  const here = new URL('.', import.meta.url).pathname;
  const r = spawnSync(process.execPath, [...process.execArgv, join(here, 'report.mts'), ...runDirs, '--baseline', baseline, '--candidate', candidate, '--json', out], { encoding: 'utf8' });
  console.log(`\n## Judged comparison (${runDirs.join(', ')})`);
  if (r.status !== 0 || !existsSync(out)) console.log(`not graded: ${(r.stderr || r.stdout).trim().split('\n').pop()}`);
  else {
    const rep = JSON.parse(readFileSync(out, 'utf8'));
    const f = (n: number | null | undefined, d = 1) => (n == null ? 'n/a' : n.toFixed(d));
    console.log('arm                           critical facts  invented  recs with evidence  $/answer   s/answer (median)');
    for (const row of rep.rows.filter((x: any) => x.system === baseline || x.system === candidate)) {
      console.log(`${row.system.padEnd(29)} ${String(row.decision_critical).padStart(14)}  ${String(row.invented).padStart(8)}  ${`${row.recommendations_supported}/${row.recommendations}`.padStart(18)}  ${f(row.cost_per_answer, 4).padStart(8)}  ${f(row.seconds_median).padStart(17)}${row.errors ? `  (${row.errors} errored)` : ''}${row.unpriced_answers ? `  (${row.unpriced_answers} unpriced)` : ''}`);
    }
    const ans = (s: string) => rep.rows.find((x: any) => x.system === s)?.answers ?? 0;
    extra.push(...unequalAnswers(ans(baseline), ans(candidate)));
    const graded = runDirs.flatMap((d) => (existsSync(join(d, 'grades-pooled.json')) ? JSON.parse(readFileSync(join(d, 'grades-pooled.json'), 'utf8')).results : []));
    extra.push(...judgedCoverage(graded, [baseline, candidate], prompts, runs));
    if (rep.verdict) {
      marks = { all_pass: rep.verdict.all_pass, marks: rep.verdict.marks };
      console.log('\nA1 pass marks:');
      for (const [k, v] of Object.entries(marks.marks)) console.log(`  ${v.pass ? 'PASS' : 'FAIL'}  ${k}: ${v.detail}`);
    } else console.log(`no pass-mark verdict: need both ${baseline} and ${candidate}`);
  }
}

// 3. One line.
const v = goNoGo(gate, marks, extra);
console.log(`\n${v.go ? 'GO' : 'NO-GO'} for production: ${v.go ? 'gate clean and all five marks pass. Flag flip still needs Eric\'s OK; then run the rollout check (docs/runbooks/ask-mindy-harness-rollout.md).' : v.reasons.join(' | ')}`);
process.exit(v.go ? 0 : 1);
