/**
 * GAO protest outcome test STEP 2: ask each model to predict GAO's ruling, and score it.
 *
 *   npx tsx --env-file=.env.local scripts/gao-protest-eval/run-eval.mts --limit 10        # smoke run
 *   npx tsx --env-file=.env.local scripts/gao-protest-eval/run-eval.mts                   # every model, both variants
 *   npx tsx --env-file=.env.local scripts/gao-protest-eval/run-eval.mts --only xiaomi/mimo-v2.6-flash --variant facts
 *
 * Options: --models (default ../extraction-eval/models-openrouter.json), --only <model id>, --variant facts|name_only
 * (default both), --limit N (first N cases), --concurrency N (default 6).
 * In a Claude Code cloud session prefix NODE_USE_ENV_PROXY=1 (and OPENROUTER_API_KEY=proxy-injected where the proxy
 * holds the key).
 *
 * Writes out/runs/<variant>/<model>.json (every answer) and out/compare-<variant>.md. compare-<variant>.json keeps
 * earlier models' rows only when they were scored on the same cases, prompt version and limit (fingerprint).
 * Costs real money on paid endpoints: one call per case per variant per model.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openAiCompatibleCaller, validateModelSpec, type ModelSpec } from '../../src/lib/evals/extraction/model-client';
import { PROMPT_VERSION, promptFor, VARIANTS, type ProtestCase, type Variant } from '../../src/lib/evals/gao-protest/cases';
import { compareMarkdown, parseAnswer, summarize, type CaseResult, type Summary } from '../../src/lib/evals/gao-protest/score';
import { OUT_DIR, ROOT, arg, writeJson } from './common.mjs';

const casesPath = join(OUT_DIR, 'cases.json');
if (!existsSync(casesPath)) throw new Error('no out/cases.json: run build-cases.mts first');
const { meta, cases: allCases } = JSON.parse(readFileSync(casesPath, 'utf8')) as { meta: { source: { commit: string } }; cases: ProtestCase[] };
const limit = arg('limit') ? Number(arg('limit')) : undefined;
const cases = allCases.slice(0, limit);
const variants: Variant[] = arg('variant') ? [arg('variant') as Variant] : [...VARIANTS];
if (variants.some((v) => !VARIANTS.includes(v))) throw new Error(`--variant must be one of ${VARIANTS.join(', ')}`);
const concurrency = Number(arg('concurrency') ?? 6);
const retries = Number(arg('retries') ?? 5);
const RETRYABLE = /HTTP (?:429|5\d\d)\b|fetch failed|terminated|ECONNRESET|socket hang up/i;

const models = (JSON.parse(readFileSync(arg('models') ?? join(ROOT, '..', 'extraction-eval', 'models-openrouter.json'), 'utf8')) as { models: ModelSpec[] }).models;
const only = arg('only');
const selected = models.filter((m) => !only || m.id === only);
if (!selected.length) throw new Error(only ? `no model "${only}"` : 'no models');
const specErrors = selected.flatMap(validateModelSpec);
if (specErrors.length) throw new Error(specErrors.join('\n'));

const slug = (id: string) => id.replace(/[^a-zA-Z0-9._-]+/g, '_');
const caseHash = createHash('sha256').update(JSON.stringify(cases.map((c) => [c.id, c.outcome, c.facts]))).digest('hex');

async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

for (const variant of variants) {
  const fingerprint = createHash('sha256').update(`${caseHash}|${variant}|${PROMPT_VERSION}|${limit ?? 'all'}`).digest('hex').slice(0, 16);
  const summaries: Array<Summary & { fingerprint: string }> = [];
  for (const m of selected) {
    process.stdout.write(`\n=== ${variant} · ${m.id} (${cases.length} cases) `);
    const rows = await pool(cases, concurrency, async (c): Promise<CaseResult & { raw?: string; error?: string }> => {
      let caller;
      try { caller = openAiCompatibleCaller(m); } catch (err) { return { id: c.id, truth: c.outcome, period: c.published_date.slice(0, 4), answer: null, ms: 0, cost_usd: null, ok: false, error: (err as Error).message }; }
      const { system, user } = promptFor(c, variant);
      try {
        // Rate limits (429), provider errors (5xx) and dropped connections are retried with backoff.
        // A fresh caller per attempt keeps stats[0] about the attempt that answered.
        let r;
        for (let attempt = 0; ; attempt++) {
          try { r = await caller.call({ system, user, maxTokens: 16000, temperature: 0 }); break; } catch (err) {
            const msg = (err as Error).message;
            if (attempt >= retries || !RETRYABLE.test(msg)) throw err;
            await new Promise((ok) => setTimeout(ok, Math.min(60_000, 2_000 * 2 ** attempt) * (0.5 + Math.random())));
            caller = openAiCompatibleCaller(m);
          }
        }
        const s = caller.stats[0];
        const answer = parseAnswer(r.text);
        process.stdout.write(answer ? '.' : 'x');
        return { id: c.id, truth: c.outcome, period: c.published_date.slice(0, 4), answer, ms: s.ms, cost_usd: s.cost_usd, ok: true, raw: answer ? undefined : r.text.slice(0, 500) };
      } catch (err) {
        process.stdout.write('!');
        const s = caller.stats[0];
        return { id: c.id, truth: c.outcome, period: c.published_date.slice(0, 4), answer: null, ms: s?.ms ?? 0, cost_usd: null, ok: false, error: (err as Error).message.slice(0, 300) };
      }
    });
    const summary = { ...summarize(m.id, variant, rows), fingerprint };
    summaries.push(summary);
    writeJson(join(OUT_DIR, 'runs', variant, `${slug(m.id)}.json`), { model: m, variant, prompt_version: PROMPT_VERSION, fingerprint, summary, rows, ran_at: new Date().toISOString() });
    console.log(`\n  AUC ${summary.auc?.toFixed(3) ?? 'n/a'}  skill ${summary.brier_skill?.toFixed(3) ?? 'n/a'}  accuracy ${(summary.accuracy * 100).toFixed(1)}%  answered ${summary.answered}/${summary.cases}  cost ${summary.cost_usd_total === null ? 'unknown' : `$${summary.cost_usd_total.toFixed(3)}`}`);
  }

  const comparePath = join(OUT_DIR, `compare-${variant}.json`);
  const earlier: Array<Summary & { fingerprint: string }> = existsSync(comparePath) ? JSON.parse(readFileSync(comparePath, 'utf8')).runs : [];
  const carried = earlier.filter((e) => !summaries.some((s) => s.model === e.model));
  const stale = carried.filter((e) => e.fingerprint !== fingerprint);
  if (stale.length) console.log(`Dropped ${stale.length} earlier ${variant} run(s) scored on different cases or prompts: ${stale.map((e) => e.model).join(', ')}`);
  const runs = [...carried.filter((e) => e.fingerprint === fingerprint), ...summaries];
  writeJson(comparePath, { runs, fingerprint, updated_at: new Date().toISOString() });
  const note = variant === 'facts'
    ? `Each model reads the filing-time facts and the protester's arguments (GAO's ruling and reasoning removed) and predicts the ruling. Source: ${meta.source.commit.slice(0, 12)} of the public GAO dataset.`
    : 'MEMORY CHECK. Each model sees only the case name, file number and date. A model with no memory of the decision should score near chance (AUC 0.5). A clearly higher score means it remembers published decisions, so its facts score may measure memory, not judgment.';
  writeFileSync(join(OUT_DIR, `compare-${variant}.md`), compareMarkdown(variant, runs, note) + '\n');
  console.log(`\n${compareMarkdown(variant, runs, note)}`);
}
