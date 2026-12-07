/**
 * Incumbent retention test (T4), step 3: each model predicts whether the incumbent keeps the work; scored against
 * the hand labels.
 *
 *   NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected npx tsx scripts/incumbent-eval/run-eval.mts [--variant facts|id_only] [--only <id>] [--limit N] [--out-dir out/x] [--labels labels-x.json]
 *
 * Cases = every KEPT/LOST label in labels.json, with facts from out/parents.json and out/pilot/parents.json.
 * Systems: --models (default ../extraction-eval/models-openrouter.json, the T1 model set) plus a no-model baseline,
 * "record numbers only": leave-one-out logistic regression on offers, set-aside, competition type, value and length.
 * Writes out/runs/<variant>/<system>.json and out/compare-<variant>.{json,md}. Costs real money (one call per case per
 * model per variant).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openAiCompatibleCaller, validateModelSpec, type ModelSpec } from '../../src/lib/evals/extraction/model-client';
import { parseAnswer, PROMPT_VERSION, promptFor, summarize, VARIANTS, type RetentionCase, type RetentionRow, type RetentionSummary, type Variant } from '../../src/lib/evals/incumbent/retention';
import { arg, LABELS_PATH, OUT_DIR, ROOT, writeJson } from './common.mjs';

const labels: Record<string, any> = JSON.parse(readFileSync(LABELS_PATH, 'utf8')).labels;
const parents = new Map<string, any>();
for (const f of [join(OUT_DIR, 'pilot', 'parents.json'), join(OUT_DIR, 'parents.json')]) {
  if (existsSync(f)) for (const p of JSON.parse(readFileSync(f, 'utf8')).parents) parents.set(p.piid, p);
}
const num = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const allCases: RetentionCase[] = Object.entries(labels)
  .filter(([, l]) => l.outcome === 'KEPT' || l.outcome === 'LOST')
  .map(([piid, l]) => {
    const p = parents.get(piid);
    if (!p) throw new Error(`label ${piid} has no parent record`);
    return {
      id: piid, kept: l.outcome === 'KEPT',
      facts: {
        agency: p.agency ?? null, sub_agency: p.sub_agency, office: p.office, description: String(p.full_description || p.description).slice(0, 500),
        psc: p.psc, naics: p.naics, start: p.start, end: p.end, potential_value_usd: num(p.base_and_all_options),
        set_aside: p.set_aside, extent_competed: p.extent_competed, offers: num(p.offers), incumbent: p.recipient,
        incumbent_parent: p.parent_name, place_state: p.pop_state,
      },
    };
  })
  .sort((a, b) => a.id.localeCompare(b.id));
const limit = arg('limit') ? Number(arg('limit')) : undefined;
const cases = allCases.slice(0, limit);
const variants: Variant[] = arg('variant') ? [arg('variant') as Variant] : [...VARIANTS];
const concurrency = Number(arg('concurrency') ?? 6);
const RETRYABLE = /HTTP (?:429|5\d\d)\b|fetch failed|terminated|ECONNRESET|socket hang up/i;
const slug = (id: string) => id.replace(/[^a-zA-Z0-9._-]+/g, '_');
console.log(`${cases.length} scored cases (${cases.filter((c) => c.kept).length} kept)`);

const models = (JSON.parse(readFileSync(arg('models') ?? join(ROOT, '..', 'extraction-eval', 'models-openrouter.json'), 'utf8')) as { models: ModelSpec[] }).models
  .filter((m) => !arg('only') || m.id === arg('only'));
const specErrors = models.flatMap(validateModelSpec);
if (specErrors.length) throw new Error(specErrors.join('\n'));

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
}

/** No-model baseline: leave-one-out logistic regression on the record's numbers. */
function features(c: RetentionCase): number[] {
  const f = c.facts;
  const years = f.start && f.end ? (Date.parse(f.end) - Date.parse(f.start)) / 3.156e10 : 3;
  return [1, Math.log1p(f.offers ?? 2), /SET.ASIDE|8A|HUBZONE|SDVOSB|WOMEN|BUY INDIAN/i.test(f.set_aside ?? '') && !/NO SET ASIDE/i.test(f.set_aside ?? '') ? 1 : 0,
    /EXCLUSION|SAP/i.test(f.extent_competed ?? '') ? 1 : 0, Math.log10(Math.max(1e5, f.potential_value_usd ?? 1e7)) - 7, years / 5];
}
function fitPredict(train: RetentionCase[], x: number[]): number {
  let w = new Array(x.length).fill(0);
  for (let it = 0; it < 500; it++) {
    const g = new Array(x.length).fill(0);
    for (const c of train) { const xi = features(c); const p = 1 / (1 + Math.exp(-xi.reduce((s, v, j) => s + v * w[j], 0))); xi.forEach((v, j) => (g[j] += (p - (c.kept ? 1 : 0)) * v)); }
    w = w.map((v, j) => v - (0.5 * (g[j] / train.length + 0.01 * v)));
  }
  return 1 / (1 + Math.exp(-x.reduce((s, v, j) => s + v * w[j], 0)));
}

const caseHash = createHash('sha256').update(JSON.stringify(cases)).digest('hex');
for (const variant of variants) {
  const fingerprint = createHash('sha256').update(`${caseHash}|${variant}|${PROMPT_VERSION}`).digest('hex').slice(0, 16);
  const summaries: Array<RetentionSummary & { fingerprint: string }> = [];
  if (variant === 'facts' && !arg('only')) {
    const rows: RetentionRow[] = cases.map((c) => ({ id: c.id, kept: c.kept, p_keep: fitPredict(cases.filter((o) => o.id !== c.id), features(c)), ms: 0, cost_usd: 0, ok: true }));
    const s = { ...summarize('record numbers only (no model)', variant, rows), p50_s: null, fingerprint };
    summaries.push(s);
    writeJson(join(OUT_DIR, 'runs', variant, 'baseline.json'), { summary: s, rows });
  }
  for (const m of models) {
    process.stdout.write(`\n=== ${variant} · ${m.id} `);
    const rows = await pool(cases, concurrency, async (c): Promise<RetentionRow & { raw?: string; error?: string; reason?: string }> => {
      const { system, user } = promptFor(c, variant);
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
        const a = parseAnswer(r.text);
        process.stdout.write(a ? '.' : 'x');
        const s = caller.stats[0];
        return { id: c.id, kept: c.kept, p_keep: a?.p_keep ?? null, reason: a?.reason, ms: s.ms, cost_usd: s.cost_usd, ok: true, raw: a ? undefined : r.text.slice(0, 300) };
      } catch (err) {
        process.stdout.write('!');
        return { id: c.id, kept: c.kept, p_keep: null, ms: 0, cost_usd: null, ok: false, error: (err as Error).message.slice(0, 300) };
      }
    });
    const s = { ...summarize(m.id, variant, rows), fingerprint };
    summaries.push(s);
    writeJson(join(OUT_DIR, 'runs', variant, `${slug(m.id)}.json`), { model: m, variant, prompt_version: PROMPT_VERSION, fingerprint, summary: s, rows, ran_at: new Date().toISOString() });
    console.log(`\n  AUC ${s.auc?.toFixed(3) ?? 'n/a'} [${s.auc_lo?.toFixed(2)}–${s.auc_hi?.toFixed(2)}]  skill ${s.brier_skill?.toFixed(3)}  answered ${s.answered}/${s.cases}  cost ${s.cost_usd == null ? '?' : '$' + s.cost_usd.toFixed(3)}`);
  }
  const comparePath = join(OUT_DIR, `compare-${variant}.json`);
  const earlier: Array<RetentionSummary & { fingerprint: string }> = existsSync(comparePath) ? JSON.parse(readFileSync(comparePath, 'utf8')).runs : [];
  const runs = [...earlier.filter((e) => e.fingerprint === fingerprint && !summaries.some((s) => s.system === e.system)), ...summaries]
    .sort((a, b) => (b.auc ?? 0) - (a.auc ?? 0));
  writeJson(comparePath, { runs, fingerprint, cases: cases.length, kept: cases.filter((c) => c.kept).length, updated_at: new Date().toISOString() });
  const f2 = (v: number | null) => (v == null ? '—' : v.toFixed(2));
  const md = [`## Incumbent retention — ${variant} (${cases.length} cases, keep rate ${(runs[0]?.keep_rate * 100).toFixed(0)}%)`, '',
    '| System | AUC | 95% range | Brier skill | Accuracy | Answered | Cost |', '|---|---|---|---|---|---|---|',
    ...runs.map((r) => `| ${r.system} | ${f2(r.auc)} | ${f2(r.auc_lo)}–${f2(r.auc_hi)} | ${f2(r.brier_skill)} | ${(r.accuracy * 100).toFixed(0)}% | ${r.answered}/${r.cases} | ${r.cost_usd == null ? '—' : '$' + r.cost_usd.toFixed(2)} |`)].join('\n');
  writeFileSync(join(OUT_DIR, `compare-${variant}.md`), md + '\n');
  console.log('\n' + md);
}
