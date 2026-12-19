/**
 * Score the DoD awards panel against DoD's own announcements (rules in src/lib/evals/dod-awards-panel.ts).
 *   npx tsx scripts/eval/dod-awards-panel/score.mts
 * Writes docs/benchmarks/runs/2026-12-13/dod-awards-panel/score.json and prints a table. Includes Mindy's run
 * (mindy.jsonl, get_award_detail on production) and the earlier Gemini 4 Neon High CLI run for reference.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contaminated, parseAnswer, score, tally, type KeyRow, type Verdict } from '../../../src/lib/evals/dod-awards-panel';

const DIR = 'docs/benchmarks/runs/2026-12-13/dod-awards-panel';
const key: KeyRow[] = JSON.parse(readFileSync(join(DIR, 'key.json'), 'utf8')).key;
const byId = new Map(key.map((k) => [k.id, k]));
type Row = { system: string; n: number; cost_usd: number | null; contaminated: number } & Record<Verdict, number>;
const rows: Row[] = [];

const mindy = readFileSync(join(DIR, 'mindy.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
rows.push({
  system: 'Mindy (get_award_detail, production)',
  n: mindy.length,
  cost_usd: null,
  contaminated: 0,
  ...tally(mindy.map((x) => score(x.source === 'error' ? null : { contractor: x.contractor, amount: x.amount, date: x.date, source: null }, byId.get(x.id)!))),
});

const g = JSON.parse(readFileSync(join(DIR, 'gemini-neon-high-cli.json'), 'utf8'));
rows.push({
  system: 'Gemini 4 Neon High + web (CLI, all 60 in one prompt)',
  n: g.answers.length,
  cost_usd: null,
  contaminated: 0,
  ...tally(g.answers.map((a: { id: string; answer: string }) => score(parseAnswer(a.answer), byId.get(a.id)!))),
});

const panel = JSON.parse(readFileSync('scripts/eval/dod-awards-panel/panel.json', 'utf8'));
const tierOf = new Map<string, string>(panel.models.map((m: { id: string; tier: string }) => [m.id, m.tier]));
const ans = join(DIR, 'answers');
if (existsSync(ans)) {
  for (const sys of readdirSync(ans).sort()) {
    const tier = tierOf.get(sys.replace(/\.(memory|web|plain-memory|plain-web)$/, ''));
    if (!tier) continue; // a model dropped from the panel (e.g. Gemma 4, Mistral Large 4) is not reported
    const recs = readdirSync(join(ans, sys)).map((f) => JSON.parse(readFileSync(join(ans, sys, f), 'utf8')));
    const parsed = recs.map((r) => (r.error ? null : parseAnswer(r.extracted ?? r.answer)));
    const costs = recs.map((r) => r.cost_usd);
    rows.push({
      system: `${sys} (${tier} tier)`,
      n: recs.length,
      cost_usd: costs.every((c) => typeof c === 'number') ? Number(costs.reduce((a, b) => a + b, 0).toFixed(4)) : null,
      contaminated: parsed.filter(contaminated).length,
      ...tally(recs.map((r, i) => score(parsed[i], byId.get(r.id)!))),
    });
  }
}
writeFileSync(join(DIR, 'score.json'), JSON.stringify(rows, null, 1) + '\n');
console.log('system | n | right | contractor only | unknown | WRONG | error | contaminated | cost');
for (const r of rows) console.log(`${r.system} | ${r.n} | ${r.RIGHT} | ${r.CONTRACTOR_ONLY} | ${r.UNKNOWN} | ${r.WRONG} | ${r.ERROR} | ${r.contaminated} | ${r.cost_usd ?? 'unknown'}`);
