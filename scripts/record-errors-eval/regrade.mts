/** Re-grade saved answers against the current labels.json (after adjudication), with no new model calls. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { grade, summarize, type LabelledCase } from '../../src/lib/evals/record-errors/score';
import { OUT_DIR, ROOT, writeJson } from './common.mjs';

const cases = (JSON.parse(readFileSync(join(ROOT, 'labels.json'), 'utf8')) as { cases: LabelledCase[] }).cases;
const runs = readdirSync(join(OUT_DIR, 'runs')).map((f) => {
  const path = join(OUT_DIR, 'runs', f);
  const run = JSON.parse(readFileSync(path, 'utf8'));
  const rows = cases.map((c) => { const r = run.rows.find((x: { id: string }) => x.id === c.id); return { ...r, graded: grade(c, r.answer) }; });
  run.rows = rows; run.summary = summarize(run.system.id, cases, rows); run.regraded_at = new Date().toISOString();
  writeJson(path, run);
  return run.summary;
});
const pct = (x: number | null) => (x == null ? 'n/a' : `${(x * 100).toFixed(0)}%`);
const md = [
  `# Record-error test — ${cases.filter((c) => c.errors.length).length} records with a hand-confirmed error, ${cases.filter((c) => !c.errors.length).length} clean (after adjudication)`, '',
  '| System | Errors caught | Named the wrong field | False alarms on clean records | Cost | p50 time |', '|---|---|---|---|---|---|',
  ...runs.map((r) => `| ${r.system} | ${r.caught}/${r.positives} (${pct(r.recall)}) | ${r.right_part} | ${r.false_alarms}/${r.negatives} (${pct(r.false_alarm_rate)}) | ${r.cost_usd_total == null ? 'unknown' : '$' + r.cost_usd_total.toFixed(2)} | ${(r.ms_p50 / 1000).toFixed(1)}s |`),
].join('\n');
writeFileSync(join(OUT_DIR, 'compare.md'), md + '\n');
console.log(md);
