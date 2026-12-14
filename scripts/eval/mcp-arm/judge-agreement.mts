/**
 * Cheaper-judge check (Eric, 2026-12-13: Gemini 4 Neon as the benchmark judge was 60% of a week's OpenRouter spend).
 * Re-grades the 12-11 harness pilot (B3, B4, B6, run 1; 9 setups) with candidate judges and compares each with the
 * Neon grades already committed. Read-only on the repo: it grades copies under a scratch folder.
 *
 *   npx tsx --env-file=.env.local scripts/eval/mcp-arm/judge-agreement.mts [--judges google/gemini-4-hydrogen,google/gemini-3.8-flash] [--out /tmp/judge-check]
 *
 * Pass rule for replacing Neon (decided before the run):
 *   - Spearman rank correlation of the 9 setups by decision-critical facts covered (summed over the 3 prompts) >= 0.9;
 *   - the same top setup on at least 2 of the 3 prompts;
 *   - and invented-entity / unsupported-claim totals within 20% of Neon's.
 * A judge that errors or returns no grades fails. The cost of each judge's grading is printed beside its result.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const arg = (n: string, d: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const judges = arg('judges', 'google/gemini-4-hydrogen,google/gemini-3.8-flash').split(',').filter(Boolean);
const out = resolve(arg('out', '/tmp/judge-check'));
const RUNS = 'docs/benchmarks/runs/2026-12-11';
const PILOT = join(RUNS, 'harness-pilot');
const NATURAL = join(RUNS, 'ask-mindy-mcp-arm');
const SETUPS = ['haiku-5.5-medium', 'luna-6-medium', 'opus-5.5-high'];
const PROMPTS = ['B3', 'B4', 'B6'];

type Sys = { covered_critical: number; covered: number; claimed_unsupported: number; invented?: string[] | number | null };
type Grades = { judge: string; judge_cost_usd: number; results: Array<{ prompt: string; run: string; systems: Record<string, Sys> }> };

/** The 9-setup folder the Neon grades were made from: 6 pilot arms + the 3 natural arms (run 1, B3/B4/B6 only). */
function assemble(dir: string) {
  mkdirSync(dir, { recursive: true });
  for (const s of SETUPS) {
    for (const arm of ['+depth', '+harness']) cpSync(join(PILOT, s + arm), join(dir, s + arm), { recursive: true });
    mkdirSync(join(dir, s), { recursive: true });
    for (const p of PROMPTS) cpSync(join(NATURAL, s, `${p}.r1.json`), join(dir, s, `${p}.r1.json`));
  }
}

function totals(g: Grades) {
  const crit = new Map<string, number>(), unsup = new Map<string, number>();
  const topByPrompt = new Map<string, string>();
  for (const r of g.results) {
    const entries = Object.entries(r.systems ?? {});
    if (!entries.length) continue;
    let best = '', bestV = -1;
    for (const [s, v] of entries) {
      crit.set(s, (crit.get(s) ?? 0) + v.covered_critical);
      unsup.set(s, (unsup.get(s) ?? 0) + (v.claimed_unsupported ?? 0) + (Array.isArray(v.invented) ? v.invented.length : (v.invented ?? 0)));
      if (v.covered_critical > bestV) { bestV = v.covered_critical; best = s; }
    }
    topByPrompt.set(r.prompt, best);
  }
  return { crit, unsup, topByPrompt };
}

function ranks(values: number[]) {
  const idx = values.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]);
  const r = new Array(values.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return r as number[];
}
export function spearman(a: number[], b: number[]) {
  const ra = ranks(a), rb = ranks(b), n = a.length;
  const ma = ra.reduce((x, y) => x + y, 0) / n, mb = rb.reduce((x, y) => x + y, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (ra[i] - ma) * (rb[i] - mb); da += (ra[i] - ma) ** 2; db += (rb[i] - mb) ** 2; }
  return da && db ? num / Math.sqrt(da * db) : NaN;
}

const neon: Grades = JSON.parse(readFileSync(join(PILOT, 'grades-pooled.json'), 'utf8'));
const ref = totals(neon);
const setups = [...ref.crit.keys()].sort();
const report: Record<string, unknown>[] = [{ judge: neon.judge, cost_usd: neon.judge_cost_usd, reference: true, critical_by_setup: Object.fromEntries(ref.crit) }];

for (const judge of judges) {
  const dir = join(out, judge.replace(/[^a-z0-9.-]/gi, '_'));
  if (!existsSync(join(dir, 'grades-pooled.json'))) {
    assemble(dir);
    try {
      execFileSync('npx', ['tsx', 'scripts/eval/mcp-arm/grade-pooled.mts', dir, '--runs', '1', '--judge', judge], { stdio: 'inherit', env: process.env });
    } catch (e) {
      report.push({ judge, pass: false, error: `grading failed: ${(e as Error).message}` });
      continue;
    }
  }
  const g: Grades = JSON.parse(readFileSync(join(dir, 'grades-pooled.json'), 'utf8'));
  const t = totals(g);
  const rho = spearman(setups.map((s) => ref.crit.get(s) ?? 0), setups.map((s) => t.crit.get(s) ?? 0));
  const sameTop = PROMPTS.filter((p) => ref.topByPrompt.get(p) && ref.topByPrompt.get(p) === t.topByPrompt.get(p)).length;
  const refU = [...ref.unsup.values()].reduce((a, b) => a + b, 0), candU = [...t.unsup.values()].reduce((a, b) => a + b, 0);
  const unsupWithin = refU === 0 ? candU === 0 : Math.abs(candU - refU) / refU <= 0.2;
  const pass = Number.isFinite(rho) && rho >= 0.9 && sameTop >= 2 && unsupWithin;
  report.push({ judge, cost_usd: g.judge_cost_usd, spearman_critical: Number(rho.toFixed(3)), same_top_prompts: `${sameTop}/3`, unsupported_total: candU, neon_unsupported_total: refU, pass, critical_by_setup: Object.fromEntries(t.crit) });
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'judge-agreement.json'), JSON.stringify(report, null, 1) + '\n');
for (const r of report) console.log(JSON.stringify({ judge: r.judge, cost_usd: r.cost_usd, spearman: r.spearman_critical, same_top: r.same_top_prompts, unsupported: r.unsupported_total, pass: r.pass ?? 'reference' }));
console.log(`full report: ${join(out, 'judge-agreement.json')}`);
