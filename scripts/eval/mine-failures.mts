/**
 * Loop 2: draft failure cases from an eval run's traces (src/lib/evals/trace-mine.ts).
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/mine-failures.mts --from <eval --out dir> [--out drafts.json]
 *
 * Reads <from>/traces/<config>/*.json, drafts one case per (case, failure class) and writes them to --out (default
 * <from>/failure-drafts.json). Writes nothing in the repo. A person reviews each draft and promotes the good ones into
 * evals/cases/ask-mindy-failures.json (then `npx tsx --tsconfig tsconfig.json scripts/eval/golden.mts --refreeze` in the same reviewed PR).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mineFailures } from '../../src/lib/evals/trace-mine';
import { askMindySuite } from '../../src/lib/evals/suites/ask-mindy';
import type { CaseTrace } from '../../src/lib/evals/case-trace';

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const from = arg('from') ?? (console.error('--from <eval --out dir> is required'), process.exit(2));
const dir = join(from, 'traces');
if (!existsSync(dir)) { console.error(`no traces under ${dir} (was the run made before per-case traces existed?)`); process.exit(2); }
const heldOut = new Set(askMindySuite().cases().filter((c) => c.held_out).map((c) => c.id));
const traces: Array<{ trace: CaseTrace; path: string; heldOut: boolean }> = [];
for (const cfg of readdirSync(dir)) for (const f of readdirSync(join(dir, cfg)).filter((x) => x.endsWith('.json'))) {
  const p = join(dir, cfg, f);
  const trace = JSON.parse(readFileSync(p, 'utf8')) as CaseTrace;
  traces.push({ trace, path: p, heldOut: heldOut.has(trace.case_id) });
}
const drafts = mineFailures(traces);
const out = arg('out') ?? join(from, 'failure-drafts.json');
writeFileSync(out, JSON.stringify({ from, traces: traces.length, failed: traces.filter((t) => t.trace.verdict.pass === false).length, drafts }, null, 2));
const by = drafts.reduce<Record<string, number>>((a, d) => ((a[d.draft.failure_class] = (a[d.draft.failure_class] ?? 0) + 1), a), {});
console.log(`${traces.length} traces, ${drafts.length} draft case(s): ${JSON.stringify(by)}\n→ ${out} (review before promoting; nothing in the repo changed)`);
