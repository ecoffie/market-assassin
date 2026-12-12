/**
 * Loop 2: keep or drop ONE candidate harness patch (src/lib/evals/patch-gate.ts, docs/agents/harness-improvement-loop.md).
 *
 *   npm run eval -- --suite ask-mindy --host <preview of main>  --configs luna-low --out /tmp/before ...
 *   npm run eval -- --suite ask-mindy --host <preview of patch> --configs luna-low --out /tmp/after  ...
 *   npx tsx --tsconfig tsconfig.json scripts/eval/patch-gate.mts --before /tmp/before/run-luna-low.json --after /tmp/after/run-luna-low.json [--base origin/main]
 *
 * The changed files are read from `git diff --name-only <base>...HEAD` on the patch branch (or --paths a,b).
 * Exit 0 = KEEP (open a draft PR; a person still merges), 1 = DROP, 2 = usage error. Writes nothing.
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { decidePatch } from '../../src/lib/evals/patch-gate';
import type { SuiteRun } from '../../src/lib/evals/types';

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const die = (m: string): never => { console.error(m); process.exit(2); };
const read = (p: string | undefined, what: string) => JSON.parse(readFileSync(p ?? die(`--${what} <run-*.json> is required`), 'utf8')) as SuiteRun;

const before = read(arg('before'), 'before');
const after = read(arg('after'), 'after');
const changedPaths = arg('paths')
  ? arg('paths')!.split(',').map((s) => s.trim()).filter(Boolean)
  : execFileSync('git', ['diff', '--name-only', `${arg('base') ?? 'origin/main'}...HEAD`], { encoding: 'utf8' }).split('\n').map((s) => s.trim()).filter(Boolean);
const d = decidePatch({ before, after, changedPaths, costTolerance: arg('cost-tolerance') ? Number(arg('cost-tolerance')) : 0 });

console.log(`changed files: ${changedPaths.join(', ') || '(none)'}`);
console.log(`improved: ${d.improved.join(', ') || '(none)'}`);
console.log(`regressed: ${d.regressed.join(', ') || '(none)'}${d.blockerRegressed.length ? ` (blockers: ${d.blockerRegressed.join(', ')})` : ''}`);
console.log(`cost per case: ${d.cost.before ?? 'unmeasured'} → ${d.cost.after ?? 'unmeasured'}`);
console.log(d.keep ? 'KEEP: open a draft PR with both runs in its Proof section' : `DROP:\n  - ${d.reasons.join('\n  - ')}`);
process.exit(d.keep ? 0 : 1);
