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
import { runGoldCase, EXTRACTION_PIPELINE_FILES } from '../../src/lib/evals/extraction/run';
import { buildFingerprint, stableJson, type RunFingerprint } from '../../src/lib/evals/fingerprint';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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

// Run fingerprint (Q13/Q9): git SHA + dirty, the model, a hash of each gold case, and the pipeline's prompt + code files.
const git = (cmd: string): string | null => { try { return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return null; } };
const gitSha = git('git rev-parse HEAD');
const dirtyOut = git('git status --porcelain --untracked-files=no');
const repoRoot = git('git rev-parse --show-toplevel') ?? process.cwd();
const fingerprintFor = (m: ModelSpec): RunFingerprint => buildFingerprint({
  suite: 'extraction', kind: 'model', config: m.id,
  cases: gold.map((g) => ({ id: g.notice_id })),
  parts: {
    models: [m.model],
    // Public spec only: endpoint, model name, prices. api_key_env is a variable NAME, never a key.
    configDefinition: { id: m.id, base_url: m.base_url, model: m.model, price_in_per_m: m.price_in_per_m },
    prompts: Object.fromEntries(gold.map((g) => [g.notice_id, stableJson(g)])),
    pipelineFiles: [...EXTRACTION_PIPELINE_FILES],
  },
  git: { sha: gitSha, dirty: dirtyOut === null ? null : dirtyOut.length > 0 },
  readFile: (f) => { try { return readFileSync(join(repoRoot, f), 'utf8'); } catch { return null; } },
});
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
  const fingerprint = fingerprintFor(m);
  const summary = { ...summarizeRun(m.id, scores, caller.stats), fingerprint_id: fingerprint.id, git_sha: gitSha, pipeline_hash: fingerprint.pipeline?.hash ?? null };
  summaries.push(summary);
  const dir = join(RUNS_DIR, slug(m.id));
  writeJson(join(dir, 'scores.json'), { model: m, summary, fingerprint, scores, ran_at: new Date().toISOString() });
  console.log(`  fingerprint ${fingerprint.id} · sha ${gitSha?.slice(0, 8) ?? 'unknown'}${fingerprint.git.dirty ? '+dirty' : ''} · pipeline ${fingerprint.pipeline?.hash.slice(0, 8)}`);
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
