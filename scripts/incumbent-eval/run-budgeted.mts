/**
 * T4 helper: run run-eval.mts (facts arm) or run-find.mts (web arm) one model at a time under a hard OpenRouter
 * budget. The key's usage is read before and after every model; the next model starts only while spend since the
 * start is under --budget. Unknown cost stays unknown: the key delta is the spend of record.
 *
 *   NODE_USE_ENV_PROXY=1 OPENROUTER_API_KEY=proxy-injected npx tsx scripts/incumbent-eval/run-budgeted.mts \
 *     --arm facts|web --models <file.json> --budget 15 --out-dir out/x --labels labels-x.json [--concurrency 2] [--only "<id>"]
 *
 * facts: runs the no-model baseline first (empty model list), then each model with --variant facts.
 * web:   --models must hold web-plugin ModelSpecs (e.g. built from scripts/recompete-eval/systems.json "+ web" rows).
 * Writes <out-dir>/spend-<arm>.json: {start_usage, end_usage, spent, per_model: [{id, before, after, delta}], stopped}.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { arg, OUT_DIR, ROOT } from './common.mjs';

const arm = arg('arm');
const modelsFile = arg('models');
const budget = Number(arg('budget'));
if ((arm !== 'facts' && arm !== 'web') || !modelsFile || !(budget > 0)) {
  throw new Error('usage: --arm facts|web --models <file> --budget <USD> [--out-dir ..] [--labels ..] [--concurrency N] [--only id]');
}
const pass = ['--out-dir', arg('out-dir'), '--labels', arg('labels'), '--concurrency', arg('concurrency')]
  .reduce<string[]>((acc, v, i, a) => (i % 2 === 0 && a[i + 1] ? [...acc, v as string, a[i + 1] as string] : acc), []);

async function usage(): Promise<number> {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch('https://openrouter.ai/api/v1/key', { headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY ?? ''}` } });
      if (r.ok) return Number((await r.json()).data.usage);
    } catch { /* retry */ }
    await new Promise((s) => setTimeout(s, 2000));
  }
  throw new Error('cannot read OpenRouter key usage; refusing to run without a spend check');
}
function run(script: string, extra: string[]): number {
  const r = spawnSync('npx', ['tsx', join(ROOT, script), ...pass, ...extra], { stdio: 'inherit', env: process.env });
  return r.status ?? 1;
}

const ids: string[] = (JSON.parse(readFileSync(modelsFile, 'utf8')).models as Array<{ id: string }>).map((m) => m.id)
  .filter((id) => !arg('only') || id === arg('only'));
const start = await usage();
const log: { start_usage: number; end_usage?: number; spent?: number; budget: number; per_model: any[]; stopped: string | null } = { start_usage: start, budget, per_model: [], stopped: null };
console.log(`OpenRouter usage at start: $${start.toFixed(4)}; budget $${budget}`);

if (arm === 'facts' && !arg('only')) {
  const empty = join(tmpdir(), `models-none-${process.pid}.json`);
  writeFileSync(empty, JSON.stringify({ models: [] }));
  run('run-eval.mts', ['--variant', 'facts', '--models', empty]);
}
for (const id of ids) {
  const before = await usage();
  if (before - start >= budget) { log.stopped = `budget reached before ${id}`; console.log(`STOP: ${log.stopped}`); break; }
  console.log(`\n### ${id} (spent so far $${(before - start).toFixed(4)})`);
  const status = arm === 'facts'
    ? run('run-eval.mts', ['--variant', 'facts', '--models', modelsFile, '--only', id])
    : run('run-find.mts', ['--models', modelsFile, '--only', id]);
  const after = await usage();
  log.per_model.push({ id, before, after, delta: after - before, exit: status });
  console.log(`### ${id}: key delta $${(after - before).toFixed(4)} (key usage can lag a few seconds)`);
}
log.end_usage = await usage();
log.spent = log.end_usage - start;
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, `spend-${arm}.json`), JSON.stringify(log, null, 2) + '\n');
console.log(`\nDONE: spent $${log.spent.toFixed(4)} of $${budget}${log.stopped ? ` (${log.stopped})` : ''}`);
