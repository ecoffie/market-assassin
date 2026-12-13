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

// Plain arms ask the way a typical user would: no "say UNKNOWN", no source request, no answer format.
const PLAIN = (piid: string) => `Who won DoD contract ${piid} and for how much?`;
const EXTRACTOR = 'anthropic/claude-haiku-5.5';
const EXTRACT = (answer: string) =>
  'Below is an answer to the question "who won this DoD contract and for how much". Copy what it says, do not add facts or judge it.\n' +
  'Reply with exactly one line: contractor name it gives or UNKNOWN | amount in USD it gives or UNKNOWN | date it gives YYYY-MM-DD or UNKNOWN | source URL it gives or NONE\n' +
  'If the answer says it does not know, or names no contractor, the contractor is UNKNOWN.\n--- ANSWER ---\n' + answer;
const isPlain = (arm: string) => arm.startsWith('plain-');
const usesWeb = (arm: string) => arm === 'web' || arm === 'plain-web';

async function complete(model: string, content: string, web: boolean) {
  const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages: [{ role: 'user', content }], max_tokens: 4000, usage: { include: true }, ...(web ? { plugins: [{ id: 'web', max_results: 5 }] } : {}) }),
    signal: AbortSignal.timeout(180_000),
  });
  const j: any = await r.json().catch(() => ({}));
  return { status: r.status, ok: r.ok && !!j.choices?.[0], j };
}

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
        const first = await complete(m.model, isPlain(arm) ? PLAIN(q.piid) : PROMPT(q.piid), usesWeb(arm));
        if (first.status === 402) {
          // Out of OpenRouter credits: stop now, write nothing for this question, so a rerun after a top-up resumes here.
          console.log(`STOPPED: OpenRouter HTTP 402 (credits) at ${m.id}.${arm} ${q.id}; spent $${spent.toFixed(2)}. Add credits, then rerun the same command.`);
          process.exit(3);
        }
        if (!first.ok) throw new Error(`HTTP ${first.status}: ${JSON.stringify(first.j).slice(0, 300)}`);
        const j: any = first.j;
        let cost = typeof j.usage?.cost === 'number' ? j.usage.cost : null;
        const answer = j.choices[0].message?.content ?? '';
        let extracted: string | null = null;
        if (isPlain(arm)) {
          // A free-text answer is copied into the one-line format by a separate model call (recorded), never by the panel model.
          const x = await complete(EXTRACTOR, EXTRACT(answer), false);
          if (x.status === 402) { console.log(`STOPPED: OpenRouter HTTP 402 (credits) at ${m.id}.${arm} ${q.id}.`); process.exit(3); }
          if (!x.ok) throw new Error(`extractor HTTP ${x.status}: ${JSON.stringify(x.j).slice(0, 300)}`);
          extracted = x.j.choices[0].message?.content ?? '';
          const xc = typeof x.j.usage?.cost === 'number' ? x.j.usage.cost : null;
          cost = cost === null || xc === null ? null : cost + xc;
        }
        if (cost !== null) spent += cost;
        rec = { id: q.id, piid: q.piid, model: m.model, served_model: j.model ?? null, arm, answer, extracted, extractor: isPlain(arm) ? EXTRACTOR : null, cost_usd: cost, seconds: (Date.now() - t0) / 1000, error: null };
      } catch (e: any) {
        rec = { id: q.id, piid: q.piid, model: m.model, arm, answer: null, cost_usd: null, seconds: (Date.now() - t0) / 1000, error: String(e?.message ?? e) };
      }
      writeFileSync(file, JSON.stringify(rec, null, 1));
      console.log(`${m.id}.${arm} ${q.id} ${rec.error ? 'ERROR' : 'ok'} spent $${spent.toFixed(2)}`);
    }
  }
}
console.log(`done; spent $${spent.toFixed(2)}`);
