/**
 * GEPA's evaluator for Suite B: score ONE candidate extraction instruction on some gold cases, through the production
 * compliance-matrix pipeline (src/lib/evals/extraction/run.ts), with only the instruction changed
 * (src/lib/evals/extraction/gepa.ts). Called by scripts/extraction-eval/gepa/optimize.py once per evaluation batch.
 *
 *   echo '{"instruction":"...","notice_ids":["..."]}' | npx tsx --tsconfig tsconfig.json scripts/extraction-eval/gepa-eval.mts \
 *     --model "anthropic/claude-haiku-5.5 (medium)" [--models scripts/extraction-eval/models-openrouter.json] [--draft] \
 *     [--gold-dir <dir>] [--snap-dir <dir>] [--budget-usd 2]
 *
 * stdout: one JSON object {cases:[{notice_id, score, feedback, reviewed, cost_usd, error?}], cost_usd, draft_cases}.
 * A case that cannot be scored (no snapshot, gold does not match it, DRAFT gold without --draft) gets score 0 and an
 * error, never a silent skip. The budget is checked before every model call; once over it, calls are refused and the
 * remaining windows fail, so the case scores lower rather than spending more.
 * It calls model providers directly, never a Mindy deployment, so it writes nothing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { GoldFile, PackageSnapshot } from '../../src/lib/evals/extraction/gold';
import { caseFeedback, caseMetric, modelErrors, withInstruction } from '../../src/lib/evals/extraction/gepa';
import { openAiCompatibleCaller, validateModelSpec, type ModelSpec } from '../../src/lib/evals/extraction/model-client';
import { runGoldCase } from '../../src/lib/evals/extraction/run';
import { GOLD_DIR, ROOT, SNAP_DIR, arg, flag, readJson } from './common.mjs';

const die = (m: string): never => { console.error(m); process.exit(2); };
const input = JSON.parse(readFileSync(0, 'utf8')) as { instruction: string; notice_ids: string[] };
if (!input.instruction?.trim() || !Array.isArray(input.notice_ids)) die('stdin must be {"instruction": "...", "notice_ids": [...]}');

const modelId = arg('model') ?? die('--model <id from the models file> is required');
const models = readJson<{ models: ModelSpec[] }>(resolve(arg('models') ?? join(ROOT, 'models-openrouter.json'))).models;
const spec = models.find((m) => m.id === modelId) ?? die(`no model "${modelId}" in the models file`);
const errs = [...validateModelSpec(spec), ...modelErrors('student', spec.model)];
if (errs.length) die(errs.join('\n'));
const goldDir = resolve(arg('gold-dir') ?? GOLD_DIR);
const snapDir = resolve(arg('snap-dir') ?? SNAP_DIR);
const draft = flag('draft');
const budget = arg('budget-usd') != null ? Number(arg('budget-usd')) : null;

const caller = openAiCompatibleCaller(spec);
let spent = 0;
let unmeasured = false;
const callModel = withInstruction(async (req) => {
  if (unmeasured && budget != null) throw new Error('budget: a call had no measured cost, refusing more');
  if (budget != null && spent >= budget) throw new Error('budget reached: call not sent');
  const before = caller.stats.length;
  try {
    return await caller.call(req);
  } finally {
    for (const s of caller.stats.slice(before)) {
      if (s.ok && s.cost_usd != null) spent += s.cost_usd;
      else if (s.ok) unmeasured = true;
    }
  }
}, input.instruction);

const cases = [];
let draftCases = 0;
for (const id of input.notice_ids) {
  const gp = join(goldDir, `${id}.json`), sp = join(snapDir, `${id}.json`);
  if (!existsSync(gp)) { cases.push({ notice_id: id, score: 0, feedback: '', reviewed: false, cost_usd: 0, error: 'no gold file' }); continue; }
  const gold = readJson<GoldFile>(gp);
  if (!gold.reviewed_by) draftCases++;
  if (!gold.reviewed_by && !draft) { cases.push({ notice_id: id, score: 0, feedback: '', reviewed: false, cost_usd: 0, error: 'DRAFT gold (reviewed_by unset): pass --draft' }); continue; }
  if (!existsSync(sp)) { cases.push({ notice_id: id, score: 0, feedback: '', reviewed: !!gold.reviewed_by, cost_usd: 0, error: 'no snapshot (README step 2)' }); continue; }
  const snap = readJson<PackageSnapshot>(sp);
  const spentBefore = spent;
  const r = await runGoldCase(gold, snap, callModel, caller.stats, { settle: caller.settle });
  if (!r.score) { cases.push({ notice_id: id, score: 0, feedback: '', reviewed: !!gold.reviewed_by, cost_usd: 0, error: r.errors.join('; ') }); continue; }
  cases.push({ notice_id: id, score: caseMetric(r.score), feedback: caseFeedback(r.score, gold), reviewed: !!gold.reviewed_by, cost_usd: spent - spentBefore, recall: r.score.recall, invented_share: r.score.invented_share });
}
process.stdout.write(JSON.stringify({ cases, cost_usd: unmeasured ? null : spent, draft_cases: draftCases }) + '\n');
