/**
 * DoD awards panel runner (Eric, 2026-12-13). One question per call, every model in panel.json, two arms:
 *   memory = the model alone; web = OpenRouter's web plugin (how the consumer apps answer).
 *
 *   npx tsx --env-file=.env.local scripts/eval/dod-awards-panel/run.mts [--budget 40] [--only haiku-5.5] [--arm web]
 *
 * Writes docs/benchmarks/runs/2026-12-13/dod-awards-panel/answers/<model>.<arm>/<id>.json and stops at the budget.
 * Resumable: an answer file that exists is skipped. A failed call is recorded with its error, never as UNKNOWN.
 * The answer key is never sent; questions carry the contract number only.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { refusalReason } from '../../../src/lib/llm/model-makers';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const DIR = 'docs/benchmarks/runs/2026-12-13/dod-awards-panel';
const budget = Number(arg('budget') ?? 40);
const only = arg('only');
const onlyArm = arg('arm');
const panel = JSON.parse(readFileSync('scripts/eval/dod-awards-panel/panel.json', 'utf8'));
const { questions } = JSON.parse(readFileSync(join(DIR, 'questions.json'), 'utf8'));
const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) throw new Error('OPENROUTER_API_KEY is not set');

const PROMPT = (piid: string) =>
  `Who won U.S. Department of Defense contract number ${piid}, and for how much? Use what you know, and web search if you have it. If you are not sure, answer UNKNOWN; do not guess.\n` +
  'Reply with exactly one line and nothing else:\ncontractor name or UNKNOWN | amount in USD or UNKNOWN | announcement date YYYY-MM-DD or UNKNOWN | source URL or NONE';

let spent = 0;
for (const m of panel.models) {
  if (only && m.id !== only) continue;
  const refused = refusalReason(m.model);
  if (refused) {
    console.log(`skip ${m.id}: ${refused}`);
    continue;
  }
  for (const arm of panel.arms as string[]) {
    if (onlyArm && arm !== onlyArm) continue;
    const out = join(DIR, 'answers', `${m.id}.${arm}`);
    mkdirSync(out, { recursive: true });
    for (const q of questions) {
      const file = join(out, `${q.id}.json`);
      // Resume: keep answered calls; a recorded failure is retried, never counted as an answer.
      if (existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).error === null) continue;
      if (spent >= budget) {
        console.log(`budget $${budget} reached; stopping`);
        process.exit(0);
      }
      const t0 = Date.now();
      let rec: Record<string, unknown>;
      try {
        const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model: m.model,
            messages: [{ role: 'user', content: PROMPT(q.piid) }],
            max_tokens: 4000,
            usage: { include: true },
            ...(arm === 'web' ? { plugins: [{ id: 'web', max_results: 5 }] } : {}),
          }),
          signal: AbortSignal.timeout(180_000),
        });
        const j: any = await r.json().catch(() => ({}));
        if (r.status === 402) {
          // Out of OpenRouter credits: stop now, write nothing for this question, so a rerun after a top-up resumes here.
          console.log(`STOPPED: OpenRouter HTTP 402 (credits) at ${m.id}.${arm} ${q.id}; spent $${spent.toFixed(2)}. Add credits, then rerun the same command.`);
          process.exit(3);
        }
        if (!r.ok || !j.choices?.[0]) throw new Error(`HTTP ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
        const cost = typeof j.usage?.cost === 'number' ? j.usage.cost : null;
        if (cost !== null) spent += cost;
        rec = { id: q.id, piid: q.piid, model: m.model, served_model: j.model ?? null, arm, answer: j.choices[0].message?.content ?? '', cost_usd: cost, seconds: (Date.now() - t0) / 1000, error: null };
      } catch (e: any) {
        rec = { id: q.id, piid: q.piid, model: m.model, arm, answer: null, cost_usd: null, seconds: (Date.now() - t0) / 1000, error: String(e?.message ?? e) };
      }
      writeFileSync(file, JSON.stringify(rec, null, 1));
      console.log(`${m.id}.${arm} ${q.id} ${rec.error ? 'ERROR' : 'ok'} spent $${spent.toFixed(2)}`);
    }
  }
}
console.log(`done; spent $${spent.toFixed(2)}`);
