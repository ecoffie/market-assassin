/**
 * Build benchmark reference transcripts (baseline/<id>.json shape) from one arm's saved traces, so the judge can grade
 * missed decision-critical facts against that arm (src/lib/chat/eval/bench-baseline.ts).
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/bench-baseline-from-traces.mts --from <eval --out dir> --config fable-5.2-medium --out <dir outside the repo>
 *
 * Then run the other arms with ASK_MINDY_BENCHMARK_BASELINE_DIR=<that dir> and --judge. --out must lie outside the
 * repository and must not exist yet. Prints which run each question used and which questions have no usable run.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { baselinesFromTraces } from '../../src/lib/chat/eval/bench-baseline';
import { loadBenchmarkPrompts } from '../../src/lib/chat/eval/benchmark-run';
import { assertOutsideRepo } from '../../src/lib/evals/outside-repo';
import type { CaseTrace } from '../../src/lib/evals/case-trace';

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const from = arg('from'), config = arg('config'), out = arg('out');
if (!from || !config || !out) { console.error('usage: --from <eval out dir> --config <arm> --out <dir outside the repo>'); process.exit(2); }
const outDir = resolve(out);
assertOutsideRepo(outDir, resolve(fileURLToPath(new URL('../..', import.meta.url))), '--out');
if (existsSync(outDir)) { console.error(`${outDir} already exists: refusing to mix reference sets`); process.exit(2); }
const dir = join(from, 'traces', config);
if (!existsSync(dir)) { console.error(`no traces at ${dir}`); process.exit(2); }
const traces = readdirSync(dir).filter((f) => f.startsWith('bench_') && f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as CaseTrace);
const { baselines, missing } = baselinesFromTraces(traces, { promptSetVersion: loadBenchmarkPrompts().version, config });
mkdirSync(outDir, { recursive: true });
for (const b of baselines) {
  writeFileSync(join(outDir, `${b.id}.json`), JSON.stringify(b, null, 2));
  console.log(`${b.id}: ${config} run ${b.source.run} (${b.claude_model ?? 'model unknown'})`);
}
for (const id of missing) console.log(`${id}: NO reference (no ${config} run passed its deterministic gates); missed_facts stays ungraded`);
console.log(`wrote ${baselines.length} reference transcripts to ${outDir}`);
