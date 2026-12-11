/**
 * T5 (what do incumbents lose GAO protests over?) STEP 2: ask each model for GAO's ruling and main issue, and score it.
 *
 *   NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected npx tsx scripts/gao-incumbent-eval/run-eval.mts --only <model id> [--limit N]
 *
 * Options: --models (default ../extraction-eval/models-openrouter.json), --only <model id>, --limit N, --concurrency N (6),
 *   --memory (memory check: case name, file number and date only; writes out/runs-memory/ and out/compare-memory.json).
 * Writes out/runs/<model>.json (every answer) and out/compare.json. Costs real money: one call per case per model.
 * Scoring: src/lib/evals/gao-incumbent/score.ts. The bar is baselineIssue (always naming the commonest issue).
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAiCompatibleCaller, validateModelSpec, type ModelSpec } from '../../src/lib/evals/extraction/model-client';
import { baselineIssue, gradeRow, memoryPromptFor, parseAnswer, promptFor, summarize, PROMPT_VERSION, type IncumbentCase, type IncumbentLabel, type IncumbentRow, type IncumbentSummary } from '../../src/lib/evals/gao-incumbent/score';
import { arg, writeJson } from '../gao-protest-eval/common.mjs';

const MEMORY = process.argv.includes('--memory');

const ROOT = dirname(fileURLToPath(import.meta.url));
const OUT = join(ROOT, 'out');
if (!existsSync(join(OUT, 'cases.json'))) throw new Error('no out/cases.json: run build-cases.mts first');
const { cases: all } = JSON.parse(readFileSync(join(OUT, 'cases.json'), 'utf8')) as { cases: IncumbentCase[] };
const { labels } = JSON.parse(readFileSync(join(ROOT, 'labels.json'), 'utf8')) as { labels: Record<string, IncumbentLabel> };
const cases = all.slice(0, arg('limit') ? Number(arg('limit')) : undefined);
const concurrency = Number(arg('concurrency') ?? 6);
const RETRYABLE = /HTTP (?:429|5\d\d)\b|fetch failed|terminated|ECONNRESET|socket hang up/i;

const models = (JSON.parse(readFileSync(arg('models') ?? join(ROOT, '..', 'extraction-eval', 'models-openrouter.json'), 'utf8')) as { models: ModelSpec[] }).models;
const selected = models.filter((m) => !arg('only') || m.id === arg('only'));
if (!selected.length) throw new Error('no models');
const specErrors = selected.flatMap(validateModelSpec);
if (specErrors.length) throw new Error(specErrors.join('\n'));
const slug = (id: string) => id.replace(/[^a-zA-Z0-9._-]+/g, '_');

const base = baselineIssue(cases.map((c) => labels[c.id]));
console.log(`baseline: always ${base.issue} = ${(base.score * 100).toFixed(1)}% issue score`);

const summaries: IncumbentSummary[] = [];
for (const m of selected) {
  process.stdout.write(`\n=== ${m.id} (${cases.length} cases) `);
  const rows: Array<IncumbentRow & { raw?: string; error?: string }> = new Array(cases.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, async () => {
    while (next < cases.length) {
      const i = next++;
      const c = cases[i];
      const { system, user } = MEMORY ? memoryPromptFor({ ...c, b_number: labels[c.id].b_number }) : promptFor(c);
      let caller = openAiCompatibleCaller(m);
      try {
        let r;
        for (let attempt = 0; ; attempt++) {
          try { r = await caller.call({ system, user, maxTokens: 16000, temperature: 0 }); break; } catch (err) {
            if (attempt >= 5 || !RETRYABLE.test((err as Error).message)) throw err;
            await new Promise((ok) => setTimeout(ok, Math.min(60_000, 2_000 * 2 ** attempt) * (0.5 + Math.random())));
            caller = openAiCompatibleCaller(m);
          }
        }
        const s = caller.stats[0];
        const answer = parseAnswer(r.text);
        process.stdout.write(answer ? '.' : 'x');
        rows[i] = { ...gradeRow(c.id, labels[c.id], answer, { ok: true, cost_usd: s.cost_usd, ms: s.ms }), raw: answer ? undefined : r.text.slice(0, 500) };
      } catch (err) {
        process.stdout.write('!');
        rows[i] = { ...gradeRow(c.id, labels[c.id], null, { ok: false, cost_usd: null, ms: 0 }), error: (err as Error).message.slice(0, 300) };
      }
    }
  }));
  const s = summarize(m.id, rows);
  summaries.push(s);
  writeJson(join(OUT, MEMORY ? 'runs-memory' : 'runs', `${slug(m.id)}.json`), { model: m, prompt_version: PROMPT_VERSION, mode: MEMORY ? 'memory' : 'facts', baseline: base, summary: s, rows, ran_at: new Date().toISOString() });
  const pct = (v: number | null) => (v == null ? 'n/a' : `${(v * 100).toFixed(1)}%`);
  console.log(`\n  issue ${pct(s.issue_score)} (exact ${pct(s.issue_exact)})  outcome ${pct(s.outcome_accuracy)}  sustained found ${pct(s.sustained_found)}  answered ${s.answered}/${s.cases}  cost ${s.cost_usd_total == null ? 'unknown' : '$' + s.cost_usd_total.toFixed(3)}`);
}
const COMPARE = join(OUT, MEMORY ? 'compare-memory.json' : 'compare.json');
const prev: IncumbentSummary[] = existsSync(COMPARE) ? JSON.parse(readFileSync(COMPARE, 'utf8')).runs : [];
writeJson(COMPARE, { prompt_version: PROMPT_VERSION, mode: MEMORY ? 'memory' : 'facts', baseline: base, runs: [...prev.filter((p) => !summaries.some((s) => s.model === p.model)), ...summaries], updated_at: new Date().toISOString() });
