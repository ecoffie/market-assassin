/* eslint-disable @typescript-eslint/no-explicit-any -- untyped grade and transcript JSON */
/**
 * Report for the in-app harness comparison (Eric 2026-12-12: Haiku + harness vs Opus research mode, V1-V8 + B1-B7, 3 runs).
 * Reads, for each run dir given (e.g. the V dir and the B dir written by scripts/eval/app-arm/run.mts):
 *   <dir>/grades-pooled.json  (scripts/eval/mcp-arm/grade-pooled.mts, judge Gemini 4 Neon)
 *   <dir>/thoroughness.json   (scripts/eval/mcp-arm/thoroughness.mts; optional, gives recommendations with evidence)
 *   <dir>/<config>/<id>.r<N>.json transcripts (cost, seconds, time to first token, errors)
 * and prints per arm: decision-critical facts, all pooled facts, invented entities (listed), ungrounded figures/contacts,
 * recommendations supported by evidence, cost and seconds per answer, errors; then the five A1 pass marks for the
 * candidate against the baseline. Unpriced answers are counted separately, never as $0. Writes nothing.
 *
 * Usage (repo root):
 *   npx tsx --tsconfig tsconfig.json scripts/eval/app-arm/report.mts <dir> [<dir> ...] \
 *     [--baseline research-opus-5.5] [--candidate research-haiku-5.5-harness] [--json out.json]
 */
import { readFileSync, readdirSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const opt = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const flagged = new Set(['--baseline', '--candidate', '--json'].flatMap((f) => { const i = argv.indexOf(f); return i >= 0 ? [i, i + 1] : []; }));
const dirs = argv.filter((_, i) => !flagged.has(i) && !argv[i].startsWith('--'));
const baseline = opt('baseline', 'research-opus-5.5')!;
const candidate = opt('candidate', 'research-haiku-5.5-harness')!;
if (!dirs.length) { console.error('usage: report.mts <runDir> [<runDir> ...] [--baseline cfg] [--candidate cfg] [--json out.json]'); process.exit(2); }

type Arm = {
  answers: number; errors: string[]; critical: number; facts: number; ungrounded: number; invented: string[];
  recs: number; recsSupported: number; costs: number[]; unpriced: number; seconds: number[]; ttft: number[];
  perCell: Map<string, number>; // prompt|run -> decision-critical facts covered
};
const arms = new Map<string, Arm>();
const arm = (s: string): Arm => {
  if (!arms.has(s)) arms.set(s, { answers: 0, errors: [], critical: 0, facts: 0, ungrounded: 0, invented: [], recs: 0, recsSupported: 0, costs: [], unpriced: 0, seconds: [], ttft: [], perCell: new Map() });
  return arms.get(s)!;
};
let judgeCost = 0;
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

for (const dir of dirs) {
  const gp = join(dir, 'grades-pooled.json');
  if (!existsSync(gp)) { console.error(`missing ${gp}: run grade-pooled.mts on ${dir} first`); process.exit(2); }
  const g = read(gp);
  judgeCost += g.judge_cost_usd ?? 0;
  for (const r of g.results) for (const [s, x] of Object.entries<any>(r.systems)) {
    const a = arm(s);
    if (x.failed || x.judge_error) { a.errors.push(`${r.prompt} r${r.run}: ${x.failed ?? `judge: ${x.judge_error}`}`); continue; }
    a.critical += x.covered_critical ?? 0;
    a.facts += x.covered ?? 0;
    a.ungrounded += (x.ungrounded ?? []).length;
    for (const e of x.invented ?? []) a.invented.push(`${r.prompt} r${r.run}: ${typeof e === 'string' ? e : JSON.stringify(e)}`);
    a.perCell.set(`${r.prompt}|${r.run}`, x.covered_critical ?? 0);
  }
  const tp = join(dir, 'thoroughness.json');
  if (existsSync(tp)) {
    const t = read(tp);
    judgeCost += t.judge_cost_usd ?? 0;
    for (const x of t.rows) { const a = arm(x.system); a.recs += x.recommendations ?? 0; a.recsSupported += x.recommendations_supported ?? 0; }
  }
  for (const s of readdirSync(dir).filter((d) => statSync(join(dir, d)).isDirectory() && arms.has(d))) {
    for (const f of readdirSync(join(dir, s)).filter((f) => /\.r[1-9]\d*\.json$/.test(f))) {
      const t = read(join(dir, s, f));
      const a = arm(s);
      a.answers++;
      if (t.cost_usd == null) a.unpriced++; else a.costs.push(t.cost_usd);
      if (t.seconds != null) a.seconds.push(t.seconds);
      if (t.ttft_ms != null) a.ttft.push(t.ttft_ms / 1000);
    }
  }
}

const q = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]; };
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const f = (n: number | null, d = 1) => (n == null ? 'n/a' : n.toFixed(d));

const rows = [...arms.entries()].map(([s, a]) => ({
  system: s, answers: a.answers, errors: a.errors.length, decision_critical: a.critical, pooled_facts: a.facts,
  invented: a.invented.length, ungrounded: a.ungrounded, recommendations: a.recs, recommendations_supported: a.recsSupported,
  cost_per_answer: mean(a.costs), unpriced_answers: a.unpriced, seconds_median: q(a.seconds, 0.5), seconds_p90: q(a.seconds, 0.9),
  ttft_median: q(a.ttft, 0.5),
}));
console.log('system                        ans err crit facts inv ungr  recs(sup)   $/answer unpriced  s med  s p90  ttft med');
for (const r of rows) console.log(`${r.system.padEnd(29)} ${String(r.answers).padStart(3)} ${String(r.errors).padStart(3)} ${String(r.decision_critical).padStart(4)} ${String(r.pooled_facts).padStart(5)} ${String(r.invented).padStart(3)} ${String(r.ungrounded).padStart(4)}  ${`${r.recommendations_supported}/${r.recommendations}`.padStart(9)}  ${f(r.cost_per_answer, 4).padStart(9)} ${String(r.unpriced_answers).padStart(8)} ${f(r.seconds_median).padStart(6)} ${f(r.seconds_p90).padStart(6)} ${f(r.ttft_median).padStart(9)}`);
for (const [s, a] of arms) {
  if (a.invented.length) console.log(`\ninvented (${s}):\n  ` + a.invented.join('\n  '));
  if (a.errors.length) console.log(`\nerrors (${s}):\n  ` + a.errors.join('\n  '));
}

const B = arms.get(baseline), C = arms.get(candidate);
let verdict: any = null;
if (B && C) {
  // Mark 1: no scenario worse = no prompt where the candidate's decision-critical facts, summed over runs, fall below the baseline's.
  const byPrompt = (a: Arm) => { const m = new Map<string, number>(); for (const [k, v] of a.perCell) { const p = k.split('|')[0]; m.set(p, (m.get(p) ?? 0) + v); } return m; };
  const bp = byPrompt(B), cp = byPrompt(C);
  const worse = [...bp.keys()].filter((p) => (cp.get(p) ?? 0) < (bp.get(p) ?? 0));
  const bCost = mean(B.costs), cCost = mean(C.costs);
  const bT = q(B.ttft, 0.5) ?? q(B.seconds, 0.5), cT = q(C.ttft, 0.5) ?? q(C.seconds, 0.5);
  const marks = {
    'no scenario worse (per-prompt decision-critical facts)': { pass: worse.length === 0, detail: worse.length ? `worse on ${worse.join(', ')}` : 'none worse' },
    'no more invented entities': { pass: C.invented.length <= B.invented.length, detail: `${C.invented.length} vs ${B.invented.length}` },
    'decision-critical facts >= baseline': { pass: C.critical >= B.critical, detail: `${C.critical} vs ${B.critical}` },
    'median time to first token within 1.5 s': { pass: bT != null && cT != null && cT <= bT + 1.5, detail: `${f(cT)} s vs ${f(bT)} s${C.ttft.length ? '' : ' (seconds per answer; no TTFT recorded)'}` },
    'cost <= 1/4 of baseline': { pass: bCost != null && cCost != null && C.unpriced === 0 && cCost <= bCost / 4, detail: `$${f(cCost, 4)} vs $${f(bCost, 4)}${C.unpriced ? `, ${C.unpriced} unpriced` : ''}` },
  };
  const incomplete = C.errors.length > 0 || B.errors.length > 0;
  console.log(`\nPass marks: ${candidate} vs ${baseline}`);
  for (const [k, v] of Object.entries(marks)) console.log(`  ${v.pass ? 'PASS' : 'FAIL'}  ${k}: ${v.detail}`);
  const all = Object.values(marks).every((m) => m.pass);
  console.log(`  => ${all ? (incomplete ? 'ALL MARKS PASS, but some answers errored (unknown is never a pass): re-run them' : 'ALL FIVE MARKS PASS') : 'NOT PASSED'}`);
  verdict = { baseline, candidate, marks, all_pass: all && !incomplete };
} else console.log(`\n(no pass-mark verdict: need both ${baseline} and ${candidate})`);
console.log(`\njudge cost ~$${judgeCost.toFixed(2)}`);
const out = opt('json');
if (out) writeFileSync(out, JSON.stringify({ rows, invented: Object.fromEntries([...arms].map(([s, a]) => [s, a.invented])), verdict, judge_cost_usd: judgeCost }, null, 1));
