/**
 * Model suite: compliance-matrix extraction quality per model (docs/agents/evals-first.md, planned suite "extraction";
 * GPT-4o retires 2027-01-14). It folds scripts/extraction-eval into the harness: the same production pipeline
 * (runGoldCase: package windows → model → truth gate → merge), scored against the reviewed gold anchors.
 *
 *   cases    — one per gold file in scripts/extraction-eval/gold/ (public SAM text only; see gold.ts).
 *   --config — the model id, from scripts/extraction-eval/models.json (or --models <file>).
 *   pass     — recall ≥ --min-recall (default 0.8), invented share ≤ --max-invented (default 0.25), every window ok.
 *   score    — recall × 100.
 *
 * Ungraded (never a pass or a fail), with the reason: no --config, unknown model, its key unset, the package snapshot
 * missing (scripts/extraction-eval/out/snapshots, git-ignored; step 2 of the README), the gold not matching it, or a
 * DRAFT gold (reviewed_by unset) unless --draft. Spend: every model call checks the budget BEFORE it is sent and
 * reports its measured cost after; a call without a price or token count is unmeasured, which stops a budgeted run.
 * It calls model providers directly, never a Mindy deployment, so it writes nothing.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { EXTRACTION_PROMPTS, PACKAGE_DEADLINE_MS, type ExtractionModelCall } from '@/lib/proposal/compliance-matrix';
import type { GoldFile, PackageSnapshot } from '../extraction/gold';
import { openAiCompatibleCaller, validateModelSpec, type ModelSpec } from '../extraction/model-client';
import { EXTRACTION_PIPELINE_FILES, extractionPipelineVersion, runFingerprint, runGoldCase } from '../extraction/run';
import type { CaseOutcome, EvalCase, Suite, SuiteContext } from '../types';

export interface ExtractionCase extends EvalCase { notice_id: string; reviewed: boolean }

export const EXTRACTION_DEFAULTS = { minRecall: 0.8, maxInvented: 0.25 } as const;
const GOLD_DIR = 'scripts/extraction-eval/gold';
const SNAP_DIR = 'scripts/extraction-eval/out/snapshots';
const MODELS_FILE = 'scripts/extraction-eval/models.json';

const on = (v: string | undefined) => v != null && v !== 'false';
const num = (v: string | undefined, d: number) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
export const extractionThresholds = (args: SuiteContext['args']) => ({
  minRecall: num(args['min-recall'], EXTRACTION_DEFAULTS.minRecall),
  maxInvented: num(args['max-invented'], EXTRACTION_DEFAULTS.maxInvented),
});

/** Bind a model caller to the run's budget: refuse a call once over budget; charge each stat entry exactly once. */
export function budgetedCall(inner: ExtractionModelCall, stats: Array<{ cost_usd: number | null; ok: boolean }>, ctx: Pick<SuiteContext, 'overBudget' | 'addSpend'>): ExtractionModelCall {
  let charged = stats.length;
  return async (req) => {
    if (ctx.overBudget()) throw new Error('budget reached: call not sent');
    try {
      return await inner(req);
    } finally {
      // Drain newly pushed entries exactly once across concurrent windows. A failed/timed-out request
      // may still have been processed and billed by the provider, so report unknown (null) instead of $0.
      while (charged < stats.length) {
        const s = stats[charged++];
        ctx.addSpend(s.ok ? s.cost_usd : null);
      }
    }
  };
}

export interface ExtractionDeps {
  root?: string;
  env?: Record<string, string | undefined>;
  /** Injected for tests: build the model caller (default: openAiCompatibleCaller). */
  caller?: (m: ModelSpec, env: Record<string, string | undefined>) => ReturnType<typeof openAiCompatibleCaller>;
}

export function extractionSuite(deps: ExtractionDeps = {}): Suite<ExtractionCase> {
  const root = deps.root ?? process.cwd();
  const env = deps.env ?? process.env;
  const makeCaller = deps.caller ?? ((m, e) => openAiCompatibleCaller(m, e));
  const goldDir = join(root, GOLD_DIR);
  const readJson = <T>(p: string) => JSON.parse(readFileSync(p, 'utf8')) as T;
  const golds = (): GoldFile[] => (existsSync(goldDir) ? readdirSync(goldDir).filter((f) => f.endsWith('.json')).sort().map((f) => readJson<GoldFile>(join(goldDir, f))) : []);
  const snapshot = (id: string): PackageSnapshot | null => { const p = join(root, SNAP_DIR, `${id}.json`); return existsSync(p) ? readJson<PackageSnapshot>(p) : null; };
  const readModels = (ctx: SuiteContext): { ok: true; models: ModelSpec[] } | { ok: false; error: string } => {
    const rel = ctx.args.models ?? MODELS_FILE;
    const p = resolve(root, rel);
    if (!existsSync(p)) return { ok: false, error: `models file missing: ${rel}` };
    try {
      const raw = readJson<unknown>(p);
      if (Array.isArray(raw)) return { ok: true, models: raw as ModelSpec[] };
      if (raw && typeof raw === 'object' && Array.isArray((raw as { models?: unknown }).models)) {
        return { ok: true, models: (raw as { models: ModelSpec[] }).models };
      }
      return { ok: false, error: `invalid models file ${rel}: expected { models: [...] } or an array` };
    } catch (err) {
      return { ok: false, error: `unreadable models file ${rel}: ${(err as Error).message}` };
    }
  };
  const readPipelineVersion = (): string => {
    const sources: Record<string, string> = {};
    for (const file of EXTRACTION_PIPELINE_FILES) {
      const candidate = existsSync(join(root, file)) ? join(root, file) : join(process.cwd(), file);
      if (!existsSync(candidate)) throw new Error(`extraction pipeline file missing: ${file}`);
      sources[file] = readFileSync(candidate, 'utf8');
    }
    return extractionPipelineVersion(sources);
  };
  const ungraded = (id: string, error: string): CaseOutcome => ({ id, pass: null, failures: [], error, cost_usd: null });

  return {
    name: 'extraction',
    kind: 'model',
    description: 'Compliance-matrix extraction per model (--config <model id> from scripts/extraction-eval/models.json) over the reviewed gold anchors: recall, invented rows, windows ok.',
    // One run per case: a package is up to 40 paid windows. Pass --runs for k-of-n.
    defaultRuns: 1,
    // Non-streaming JSON extraction has wall-clock latency, not streaming TTFT.
    configLatencyBudget: 'none',
    cases: () => golds().map((g) => ({ id: g.notice_id, notice_id: g.notice_id, reviewed: !!g.reviewed_by, ...(g.reviewed_by ? {} : { tags: ['draft-gold'] }) })),
    async runCase(c, ctx) {
      const gold = golds().find((g) => g.notice_id === c.notice_id);
      if (!gold) return ungraded(c.id, 'gold file missing');
      if (!gold.reviewed_by && !on(ctx.args.draft)) return ungraded(c.id, 'DRAFT gold (reviewed_by unset): pass --draft to score it as a draft');
      if (!ctx.config) return ungraded(c.id, `no model: pass --config <id> from ${ctx.args.models ?? MODELS_FILE}`);
      const loadedModels = readModels(ctx);
      if (!loadedModels.ok) return ungraded(c.id, loadedModels.error);
      const spec = loadedModels.models.find((m) => m.id === ctx.config);
      if (!spec) return ungraded(c.id, `unknown model ${ctx.config} in ${ctx.args.models ?? MODELS_FILE}`);
      const bad = validateModelSpec(spec);
      if (bad.length) return ungraded(c.id, bad.join('; '));
      if (spec.api_key_env && !env[spec.api_key_env]) return ungraded(c.id, `${spec.api_key_env} is not set`);
      const snap = snapshot(c.notice_id);
      if (!snap) return ungraded(c.id, `package snapshot missing (${SNAP_DIR}/${c.notice_id}.json; README step 2)`);
      if (ctx.overBudget()) return ungraded(c.id, ctx.budgetStopReason?.() ?? 'budget reached');

      const caller = makeCaller(spec, env);
      const call = budgetedCall(caller.call, caller.stats, ctx);
      const r = await runGoldCase(gold, snap, call, caller.stats, { deadlineMs: on(ctx.args['no-deadline']) ? 30 * 60_000 : PACKAGE_DEADLINE_MS, settle: caller.settle });
      if (!r.score) return ungraded(c.id, `gold does not match the snapshot: ${r.errors.join('; ')}`);
      const s = r.score;
      const t = extractionThresholds(ctx.args);
      const axes = {
        recall: s.recall >= t.minRecall,
        invented: s.invented_share !== null && s.invented_share <= t.maxInvented,
        windows: s.windows_planned > 0 && s.windows_ok === s.windows_planned,
      };
      const failures: string[] = [];
      if (!axes.recall) failures.push(`recall: ${s.anchors_found}/${s.anchors_total} = ${s.recall.toFixed(2)} < ${t.minRecall}`);
      if (!axes.invented) failures.push(`invented: ${s.invented_share === null ? 'unknown (no rows)' : `${s.invented_share.toFixed(2)} > ${t.maxInvented}`} (${s.rows_withheld} withheld)`);
      if (!axes.windows) failures.push(`windows: ${s.windows_ok}/${s.windows_planned} ok`);
      return {
        id: c.id,
        pass: Object.values(axes).every(Boolean),
        score: Math.round(s.recall * 100),
        max: 100,
        axes,
        failures,
        // Never report $0 or a partial sum when any provider call failed/timed out (unknown is never zero).
        cost_usd: s.calls_failed > 0 ? null : s.cost_usd,
        latency_ms: s.wall_ms,
      };
    },
    fingerprintInputs: (ctx) => {
      const g = golds();
      const pipelineVersion = readPipelineVersion();
      const loaded = readModels(ctx);
      const spec = loaded.ok && ctx.config ? loaded.models.find((m) => m.id === ctx.config) ?? null : null;
      return {
        prompts: { ...EXTRACTION_PROMPTS },
        tools: null,
        // Only publish resolved, validated model IDs (never raw unvalidated --config strings into public history).
        models: spec ? [spec.id] : null,
        settings: {
          ...extractionThresholds(ctx.args),
          draft: on(ctx.args.draft),
          model_spec: spec ? {
            id: spec.id,
            base_url: spec.base_url,
            model: spec.model,
            json_mode: spec.json_mode ?? true,
            timeout_ms: spec.timeout_ms ?? null,
            extra_body: spec.extra_body ?? null,
            // Only when set, so every fingerprint recorded before per-model limits existed stays the same.
            ...(spec.max_tokens !== undefined ? { max_tokens: spec.max_tokens } : {}),
          } : null,
          extraction_pipeline_version: pipelineVersion,
          gold_and_snapshots: runFingerprint({
            pipelineVersion,
            gold: g,
            snapshots: g.map((x) => snapshot(x.notice_id)),
            limit: null,
            deadline: on(ctx.args['no-deadline']) ? 'none' : 'production',
          }),
        },
      };
    },
  };
}
