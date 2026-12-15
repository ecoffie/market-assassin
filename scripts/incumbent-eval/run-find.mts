/**
 * Incumbent retention test (T4), web arm: each web-enabled model tries to FIND the follow-on award and its winner.
 *
 *   NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected npx tsx scripts/incumbent-eval/run-find.mts [--only <id>] [--limit N] [--out-dir out/x] [--labels labels-x.json]
 *
 * Cases = every KEPT/LOST label in labels.json (facts from out/parents.json + out/pilot/parents.json).
 * Systems = the "+ web" systems of scripts/recompete-eval/systems.json (same models, effort, web plugin and prices
 * as T2), or --models <file> with a {models: ModelSpec[]} list. Writes out/find/<system>.json and
 * out/find/compare.{json,md}. Costs real money, including OpenRouter web-plugin fees not counted in cost_usd.
 */
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openAiCompatibleCaller, validateModelSpec, type ModelSpec } from '../../src/lib/evals/extraction/model-client';
import { FIND_PROMPT_VERSION, findPrompt, gradeFind, parseFindAnswer, summarizeFind, type FindCase, type FindRow, type FindSummary } from '../../src/lib/evals/incumbent/followon-find';
import { arg, LABELS_PATH, OUT_DIR, ROOT, writeJson } from './common.mjs';

const labels: Record<string, any> = JSON.parse(readFileSync(LABELS_PATH, 'utf8')).labels;
const parents = new Map<string, any>();
for (const f of [join(OUT_DIR, 'pilot', 'parents.json'), join(OUT_DIR, 'parents.json')]) {
  if (existsSync(f)) for (const p of JSON.parse(readFileSync(f, 'utf8')).parents) parents.set(p.piid, p);
}
const allCases: FindCase[] = Object.entries(labels)
  .filter(([, l]) => l.outcome === 'KEPT' || l.outcome === 'LOST')
  .map(([piid, l]) => {
    const p = parents.get(piid);
    if (!p) throw new Error(`label ${piid} has no parent record`);
    return {
      id: piid, kept: l.outcome === 'KEPT', label_followon: l.followon ?? null, label_winner: l.winner ?? null,
      facts: {
        buyer: [p.agency, p.sub_agency, p.office].filter(Boolean).join(' / '), description: String(p.full_description || p.description).slice(0, 500),
        psc: p.psc, naics: p.naics, start: p.start, end: p.end, incumbent: p.recipient, place_state: p.pop_state,
      },
    };
  })
  .sort((a, b) => a.id.localeCompare(b.id));
const cases = allCases.slice(0, arg('limit') ? Number(arg('limit')) : undefined);

const models: ModelSpec[] = arg('models')
  ? JSON.parse(readFileSync(arg('models')!, 'utf8')).models
  : ((j: any) => (Array.isArray(j) ? j : j.systems) as Array<{ id: string; kind: string; model?: ModelSpec }>)(JSON.parse(readFileSync(join(ROOT, '..', 'recompete-eval', 'systems.json'), 'utf8')))
      .filter((s) => s.kind === 'raw' && / \+ web$/.test(s.id) && s.model).map((s) => s.model!);
const run = models.filter((m) => !arg('only') || m.id === arg('only'));
const specErrors = run.flatMap(validateModelSpec);
if (specErrors.length) throw new Error(specErrors.join('\n'));
console.log(`${cases.length} cases (${cases.filter((c) => !c.kept).length} lost) · ${run.map((m) => m.id).join(', ')}`);

const concurrency = Number(arg('concurrency') ?? 4);
const RETRYABLE = /HTTP (?:429|5\d\d)\b|fetch failed|terminated|ECONNRESET|socket hang up/i;
const slug = (id: string) => id.replace(/[^a-zA-Z0-9._-]+/g, '_');
async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
}

const dir = join(OUT_DIR, 'find');
const fingerprint = createHash('sha256').update(`${JSON.stringify(cases)}|${FIND_PROMPT_VERSION}`).digest('hex').slice(0, 16);
const summaries: FindSummary[] = [];
for (const m of run) {
  process.stdout.write(`\n=== ${m.id} `);
  const rows = await pool(cases, concurrency, async (c): Promise<FindRow & { answer?: unknown; raw?: string; error?: string }> => {
    const { system, user } = findPrompt(c);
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
      const a = parseFindAnswer(r.text);
      const g = gradeFind(c, a);
      process.stdout.write(!a ? 'x' : g.keep_call ? '.' : 'o');
      const s = caller.stats[0];
      return { id: c.id, kept: c.kept, ...g, ok: !!a, ms: s.ms, cost_usd: s.cost_usd, answer: a ?? undefined, raw: a ? undefined : r.text.slice(0, 300) };
    } catch (err) {
      process.stdout.write('!');
      return { id: c.id, kept: c.kept, ...gradeFind(c, null), ok: false, ms: 0, cost_usd: null, error: (err as Error).message.slice(0, 300) };
    }
  });
  const s = summarizeFind(m.id, rows);
  summaries.push(s);
  writeJson(join(dir, `${slug(m.id)}.json`), { model: m, prompt_version: FIND_PROMPT_VERSION, fingerprint, summary: s, rows, ran_at: new Date().toISOString() });
  console.log(`\n  keep call ${(s.keep_call * 100).toFixed(0)}% (lost ${(s.keep_call_lost * 100).toFixed(0)}%)  winner ${(s.winner * 100).toFixed(0)}%  award no. ${(s.piid * 100).toFixed(0)}%  answered ${s.answered}/${s.cases}  cost ${s.cost_usd == null ? '?' : '$' + s.cost_usd.toFixed(2)}`);
}

const comparePath = join(dir, 'compare.json');
// A saved score is comparable only when it ran on the same cases, labels (incl. follow-on and winner) and prompt.
// Earlier rows without this fingerprint, or with a different one, are dropped rather than mixed in.
const earlier: Array<FindSummary & { fingerprint?: string }> = existsSync(comparePath) ? JSON.parse(readFileSync(comparePath, 'utf8')).runs : [];
const stale = earlier.filter((e) => e.fingerprint !== fingerprint);
if (stale.length) console.log(`dropping ${stale.length} saved score(s) from a different case set, labels or prompt: ${stale.map((e) => e.system).join(', ')}`);
const runs = [...earlier.filter((e) => e.fingerprint === fingerprint && !summaries.some((s) => s.system === e.system)), ...summaries.map((s) => ({ ...s, fingerprint }))].sort((a, b) => b.keep_call - a.keep_call);
writeJson(comparePath, { runs, fingerprint, prompt_version: FIND_PROMPT_VERSION, cases: cases.length, updated_at: new Date().toISOString() });
const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
const md = [`## Follow-on finding with web (${cases.length} cases, ${cases.filter((c) => !c.kept).length} lost)`, '',
  '| System | Keep call right | On lost cases | Winner right | Award number exact | Said found | Answered | Cost (excl. web fees) |', '|---|---|---|---|---|---|---|---|',
  ...runs.map((r) => `| ${r.system} | ${pct(r.keep_call)} | ${pct(r.keep_call_lost)} | ${pct(r.winner)} | ${pct(r.piid)} | ${pct(r.found_rate)} | ${r.answered}/${r.cases} | ${r.cost_usd == null ? '—' : '$' + r.cost_usd.toFixed(2)} |`)].join('\n');
writeFileSync(join(dir, 'compare.md'), md + '\n');
console.log('\n' + md);
