/**
 * Held-out record-error sample, step 1b: an independent flagger for the pool (so positives are not only the ones
 * Mindy's own checks find). Runs the T3 prompt (score.ts promptFor) with one model over out/heldout-pool.json and
 * writes out/heldout-model-flags.json ({id: true} for every record the model flags). Costs real money (~$0.30 for
 * 1,500 records with haiku-5.5 (no web)).
 *
 *   NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected npx tsx scripts/record-errors-eval/heldout-model-flags.mts [--system "haiku-5.5 (no web)"]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openAiCompatibleCaller, type ModelSpec } from '../../src/lib/evals/extraction/model-client';
import { parseAnswer, promptFor } from '../../src/lib/evals/record-errors/score';
import { arg, OUT_DIR, ROOT, writeJson } from './common.mjs';

const systemId = arg('system') ?? 'haiku-5.5 (no web)';
const sys = (JSON.parse(readFileSync(join(ROOT, '..', 'recompete-eval', 'systems.json'), 'utf8')) as { systems: Array<{ id: string; model: ModelSpec }> }).systems.find((s) => s.id === systemId);
if (!sys) throw new Error(`no system ${systemId}`);
const { records } = JSON.parse(readFileSync(join(OUT_DIR, 'heldout-pool.json'), 'utf8')) as { records: any[] };
const RETRYABLE = /HTTP (?:429|5\d\d)\b|fetch failed|terminated|ECONNRESET|socket hang up|aborted/i;

const flags: Record<string, boolean> = {};
let next = 0, failed = 0, cost = 0;
await Promise.all(Array.from({ length: 8 }, async () => {
  while (next < records.length) {
    const r = records[next++];
    const { system, user } = promptFor({ id: r.id, errors: [], record: r });
    for (let attempt = 0; ; attempt++) {
      const caller = openAiCompatibleCaller(sys.model);
      try {
        const res = await caller.call({ system, user, maxTokens: 4000, temperature: 0 });
        cost += caller.stats[0]?.cost_usd ?? 0;
        const a = parseAnswer(res.text);
        if (!a) failed++;
        else if (a.errors.length) flags[r.id] = true;
        break;
      } catch (err) {
        if (attempt >= 4 || !RETRYABLE.test((err as Error).message)) { failed++; break; }
        await new Promise((ok) => setTimeout(ok, 2000 * 2 ** attempt));
      }
    }
  }
}));
writeJson(join(OUT_DIR, 'heldout-model-flags.json'), flags);
console.log(`${systemId}: ${Object.keys(flags).length} of ${records.length} flagged · ${failed} unanswered · $${cost.toFixed(3)}`);
