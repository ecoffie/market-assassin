/* eslint-disable @typescript-eslint/no-explicit-any -- untyped run transcripts */
/**
 * Grade "model + Mindy MCP" arm transcripts on the R10 Ask Mindy regression scenarios with the same deterministic
 * grader the in-app suite uses (src/lib/chat/eval/grade.ts), so the harness arm and the in-app arm share one bar.
 * A tool result the runner cut at its RESULT_CHARS cap is marked truncated (unverifiable, never a false fail).
 * Usage (repo root): npx tsx scripts/eval/mcp-arm/grade-r10.mts <runDir> [--runs 1,2,3] [--cap 24000]
 */
import { readFileSync, readdirSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { grade, type Scenario, type ToolEvidence } from '../../../src/lib/chat/eval/grade';

const runDir = process.argv[2];
const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const runs = arg('runs', '1,2,3').split(',');
const cap = Number(arg('cap', '24000'));
const scenarios: Scenario[] = JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/ask-mindy-regression.json'), 'utf8')).scenarios;
const systems = readdirSync(runDir).filter((d) => statSync(join(runDir, d)).isDirectory());
const out: any = {};
for (const sys of systems) {
  out[sys] = {};
  for (const s of scenarios) {
    const per: any[] = [];
    for (const r of runs) {
      const f = join(runDir, sys, `${s.id}.r${r}.json`);
      if (!existsSync(f)) { per.push(null); continue; }
      const t = JSON.parse(readFileSync(f, 'utf8'));
      if (t.error || !t.answer) { per.push({ verdict: 'error', failures: [String(t.error ?? 'no answer')], partials: [] }); continue; }
      const ev: ToolEvidence[] = (t.tool_calls ?? []).map((c: any) => ({ tool: c.tool, status: c.tool_error ? 'error' : 'success', args: c.args, result_excerpt: c.result_excerpt, truncated: (c.result_excerpt ?? '').length >= cap }));
      const g = grade(s, t.answer, ev, new Date(t.run_date ?? Date.now()));
      per.push({ verdict: g.verdict, failures: g.failures, partials: g.partials, cost: t.cost_usd, seconds: t.seconds });
    }
    out[sys][s.id] = per;
  }
}
const summary: any = {};
for (const [sys, cases] of Object.entries<any>(out)) {
  const ids = Object.keys(cases);
  const all3 = (id: string, ok: (x: any) => boolean) => cases[id].every((x: any) => x && ok(x));
  const art = (x: any) => x.verdict === 'pass' || (x.verdict === 'partial' && x.partials.every((p: string) => p.startsWith('unverifiable_')));
  const runsDone = ids.flatMap((id) => cases[id]).filter(Boolean);
  summary[sys] = {
    cases_pass_all3: ids.filter((id) => all3(id, (x) => x.verdict === 'pass')).length,
    cases_pass_all3_if_unverifiable_ok: ids.filter((id) => all3(id, art)).length,
    runs: runsDone.length, runs_pass: runsDone.filter((x: any) => x.verdict === 'pass').length,
    runs_hard_fail: runsDone.filter((x: any) => x.verdict === 'fail').length,
    cost_usd: Number(runsDone.reduce((a: number, x: any) => a + (x.cost ?? 0), 0).toFixed(3)),
    median_seconds: (() => { const v = runsDone.map((x: any) => x.seconds).filter((n: any) => typeof n === 'number').sort((a: number, b: number) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; })(),
  };
}
writeFileSync(join(runDir, 'r10-grades.json'), JSON.stringify({ summary, cases: out }, null, 1));
console.log(JSON.stringify(summary, null, 1));
