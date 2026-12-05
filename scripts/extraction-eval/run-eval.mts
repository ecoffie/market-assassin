/**
 * Extraction eval STEP 5: run models on the gold set and compare them.
 *
 * Each model runs every gold case through the production compliance-matrix pipeline
 * (same prompts, windows, truth gate and merge as the hosted tool); only the model
 * changes. Writes per-model results and one comparison table.
 *
 *   npx tsx --env-file=.env.local scripts/extraction-eval/run-eval.mts                   # every model in models.json
 *   npx tsx --env-file=.env.local scripts/extraction-eval/run-eval.mts --only groq/llama-3.1-8b-instant
 *   npx tsx --env-file=.env.local scripts/extraction-eval/run-eval.mts --no-deadline     # let slow (e.g. local) models finish every window
 *   npx tsx --env-file=.env.local scripts/extraction-eval/run-eval.mts --limit 3         # first 3 cases, for a smoke run
 *   npx tsx --env-file=.env.local scripts/extraction-eval/run-eval.mts --models my-models.json  # another candidate list
 *
 * Output: out/runs/<model>/scores.json + cases.md, and out/compare.md (+ compare.json).
 * Costs real money on paid endpoints: a 30-case run is roughly 30-300 calls per model.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openAiCompatibleCaller, validateModelSpec, type ModelSpec } from '../../src/lib/evals/extraction/model-client';
import { runGoldCase } from '../../src/lib/evals/extraction/run';
import { caseMarkdown, compareMarkdown, summarizeRun, type CaseScore, type RunSummary } from '../../src/lib/evals/extraction/score';
import { ROOT, RUNS_DIR, arg, flag, listGold, loadSnapshot, readJson, writeJson } from './common.mjs';

const models = readJson<{ models: ModelSpec[] }>(arg('models') ?? join(ROOT, 'models.json')).models;
const only = arg('only');
const limit = arg('limit') ? parseInt(arg('limit')!, 10) : undefined;
const selected = models.filter((m) => !only || m.id === only);
if (!selected.length) throw new Error(only ? `no model "${only}" in models.json` : 'models.json lists no models');
const specErrors = selected.flatMap(validateModelSpec);
if (specErrors.length) throw new Error(specErrors.join('\n'));

const gold = listGold().slice(0, limit);
if (!gold.length) throw new Error('no gold files; run snapshot.ts and draft-gold.ts first');
const draft = gold.filter((g) => !g.reviewed_by).length;
if (draft) console.log(`⚠  ${draft} of ${gold.length} gold files are DRAFT (not reviewed). Reports will say so.\n`);

const slug = (id: string) => id.replace(/[^a-zA-Z0-9._-]+/g, '_');
const summaries: RunSummary[] = [];

for (const m of selected) {
  let caller;
  try {
    caller = openAiCompatibleCaller(m);
  } catch (err) {
    console.log(`SKIP ${m.id}: ${(err as Error).message}`);
    continue;
  }
  console.log(`\n=== ${m.id} ===`);
  const scores: CaseScore[] = [];
  for (const g of gold) {
    const snap = loadSnapshot(g.notice_id);
    if (!snap) { console.log(`  SKIP ${g.notice_id}: no snapshot (run snapshot.ts)`); continue; }
    const r = await runGoldCase(g, snap, caller.call, caller.stats, flag('no-deadline') ? { deadlineMs: 30 * 60_000 } : {});
    if (!r.score) { console.log(`  SKIP ${g.notice_id}: ${r.errors.join('; ')}`); continue; }
    const s = r.score;
    scores.push(s);
    console.log(`  ${s.anchors_found}/${s.anchors_total} found  ${s.rows_withheld} withheld  windows ${s.windows_ok}/${s.windows_planned}  ${(s.wall_ms / 1000).toFixed(1)}s  ${g.label.slice(0, 60)}`);
  }
  const summary = summarizeRun(m.id, scores, caller.stats);
  summaries.push(summary);
  const dir = join(RUNS_DIR, slug(m.id));
  writeJson(join(dir, 'scores.json'), { model: m, summary, scores, ran_at: new Date().toISOString() });
  writeFileSync(join(dir, 'cases.md'), caseMarkdown(m.id, scores));
}

// Merge with earlier runs of models not re-run now, so compare.md covers everyone.
const comparePath = join(ROOT, 'out', 'compare.json');
const earlier: RunSummary[] = existsSync(comparePath) ? readJson<{ runs: RunSummary[] }>(comparePath).runs : [];
const runs = [...earlier.filter((e) => !summaries.some((s) => s.model === e.model)), ...summaries];
writeJson(comparePath, { runs, gold_cases: gold.length, updated_at: new Date().toISOString() });
const table = compareMarkdown(runs);
writeFileSync(join(ROOT, 'out', 'compare.md'), table + '\n');
console.log('\n' + table);
