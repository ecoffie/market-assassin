/**
 * T4 helper: rescore saved model runs against a changed label set, with no new model calls. Use when labels change
 * after a run (e.g. a verifier pass moves cases to EXCLUDED).
 *
 *   npx tsx scripts/incumbent-eval/rescore.mts --from out/postcutoff-all --out-dir out/postcutoff-v3 --labels labels-postcutoff-all.json
 *
 * Reads <from>/runs/facts/*.json and <from>/find/*.json, keeps only rows whose case is KEPT/LOST in --labels (the
 * outcome must not have changed: a case whose class flipped would need a new answer key, so it fails loudly),
 * recomputes each summary with the same functions run-eval / run-find use, and writes the same file layout under
 * --out-dir (runs/facts/<system>.json, find/<system>.json, compare-facts.md, find/compare.md). The no-model baseline is
 * not filtered (it is fit leave-one-out on the case set); refit it with run-eval.mts --models <empty list> --out-dir.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, isAbsolute, resolve } from 'node:path';
import { summarize, type RetentionRow } from '../../src/lib/evals/incumbent/retention';
import { summarizeFind, type FindRow } from '../../src/lib/evals/incumbent/followon-find';
import { arg, LABELS_PATH, OUT_DIR, ROOT, writeJson } from './common.mjs';

const fromArg = arg('from');
if (!fromArg) throw new Error('usage: --from <old out-dir> --out-dir <new out-dir> --labels <labels file>');
const FROM = isAbsolute(fromArg) ? fromArg : resolve(ROOT, fromArg);
const labels: Record<string, any> = JSON.parse(readFileSync(LABELS_PATH, 'utf8')).labels;
const scored = new Map(Object.entries(labels).filter(([, l]) => l.outcome === 'KEPT' || l.outcome === 'LOST').map(([k, l]) => [k, l.outcome === 'KEPT']));
const keep = <T extends { id: string; kept: boolean }>(rows: T[], who: string): T[] => {
  const out = rows.filter((r) => scored.has(r.id));
  for (const r of out) if (scored.get(r.id) !== r.kept) throw new Error(`${who}: ${r.id} changed class; rerun the model instead of rescoring`);
  const missing = [...scored.keys()].filter((id) => !rows.some((r) => r.id === id));
  if (missing.length) throw new Error(`${who}: ${missing.length} scored cases have no saved answer (${missing.slice(0, 3)}); rerun the model`);
  return out;
};
const f2 = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(2));
const pct = (v: number) => `${(v * 100).toFixed(0)}%`;

const factsDir = join(FROM, 'runs', 'facts');
const facts: any[] = [];
for (const f of existsSync(factsDir) ? readdirSync(factsDir) : []) {
  if (!f.endsWith('.json') || f === 'baseline.json') continue;
  const j = JSON.parse(readFileSync(join(factsDir, f), 'utf8'));
  const rows = keep(j.rows as RetentionRow[], j.summary.system);
  const s = { ...summarize(j.summary.system, 'facts', rows), fingerprint: `rescored:${j.fingerprint ?? ''}` };
  facts.push(s);
  writeJson(join(OUT_DIR, 'runs', 'facts', f), { ...j, summary: s, rows, rescored_from: join(fromArg, 'runs', 'facts', f), rescored_at: new Date().toISOString() });
}
const findDir = join(FROM, 'find');
const finds: any[] = [];
for (const f of existsSync(findDir) ? readdirSync(findDir) : []) {
  if (!f.endsWith('.json') || f === 'compare.json') continue;
  const j = JSON.parse(readFileSync(join(findDir, f), 'utf8'));
  const rows = keep(j.rows as FindRow[], j.summary.system);
  const s = summarizeFind(j.summary.system, rows);
  finds.push(s);
  writeJson(join(OUT_DIR, 'find', f), { ...j, summary: s, rows, rescored_from: join(fromArg, 'find', f), rescored_at: new Date().toISOString() });
}
facts.sort((a, b) => (b.auc ?? 0) - (a.auc ?? 0));
finds.sort((a, b) => b.keep_call - a.keep_call);
const n = scored.size, lost = [...scored.values()].filter((k) => !k).length;
writeFileSync(join(OUT_DIR, 'rescored-facts.md'), [`## Rescored facts arm (${n} cases, ${lost} lost; baseline not included — refit separately)`, '',
  '| System | AUC | 95% range | Brier skill | Accuracy | Answered |', '|---|---|---|---|---|---|',
  ...facts.map((r) => `| ${r.system} | ${f2(r.auc)} | ${f2(r.auc_lo)}–${f2(r.auc_hi)} | ${f2(r.brier_skill)} | ${pct(r.accuracy)} | ${r.answered}/${r.cases} |`)].join('\n') + '\n');
writeFileSync(join(OUT_DIR, 'rescored-find.md'), [`## Rescored web arm (${n} cases, ${lost} lost)`, '',
  '| System | Keep call right | On lost | Winner right | Award number exact | Said found | Answered |', '|---|---|---|---|---|---|---|',
  ...finds.map((r) => `| ${r.system} | ${pct(r.keep_call)} | ${pct(r.keep_call_lost)} | ${pct(r.winner)} | ${pct(r.piid)} | ${pct(r.found_rate)} | ${r.answered}/${r.cases} |`)].join('\n') + '\n');
console.log(readFileSync(join(OUT_DIR, 'rescored-facts.md'), 'utf8'));
console.log(readFileSync(join(OUT_DIR, 'rescored-find.md'), 'utf8'));
