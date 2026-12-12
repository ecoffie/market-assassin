/**
 * Loop 2 golden set CLI (#2970 LLMOps, step 2). Read-only: it never writes under evals/golden or evals/baselines.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/golden.mts rejudge --traces <eval --out dir> [--set ask-mindy]
 *       Grade the frozen golden set against saved traces (no answer call). Exit 1 if a BLOCKER golden case fails,
 *       2 if the golden set is not intact (manifest mismatch), else 0. Ungraded cases (no trace) are listed.
 *   npx tsx --tsconfig tsconfig.json scripts/eval/golden.mts draft --trace <traces/.../case.run1.json> --kind first_tool|missed_fact|invented_fact
 *       Print a DRAFT golden case from a failed trace to stdout. A human writes `expect`, adds it to evals/golden/<set>.json,
 *       and updates MANIFEST.json in the same reviewed commit.
 *   npx tsx --tsconfig tsconfig.json scripts/eval/golden.mts manifest
 *       Print the manifest the current files hash to (for that human commit). Prints only; never writes.
 */
import { readFileSync } from 'node:fs';
import { readCaseTraces } from '../../src/lib/evals/traces';
import { buildGoldenManifest, draftFromTrace, loadGolden, rejudgeGolden, verifyGoldenManifest, type GoldenKind } from '../../src/lib/evals/golden';
import type { CaseTraceFile } from '../../src/lib/evals/types';

const argv = process.argv.slice(2);
const cmd = argv[0];
const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };

if (cmd === 'rejudge') {
  const errs = verifyGoldenManifest();
  if (errs.length) { console.error(`golden set not intact:\n${errs.join('\n')}`); process.exit(2); }
  const dir = arg('traces');
  if (!dir) { console.error('--traces <eval --out dir> is required'); process.exit(2); }
  const set = loadGolden(arg('set') ?? 'ask-mindy');
  const rows = rejudgeGolden(set, readCaseTraces(dir));
  for (const r of rows) console.log(`${r.pass === null ? 'UNGRADED' : r.pass ? 'pass' : 'FAIL'}\t${r.id}\truns=${r.runs}\t${r.failures.join('; ')}`);
  const blockerFail = rows.filter((r) => r.pass === false && set.cases.find((c) => c.id === r.id)?.blocker);
  console.log(`\n${rows.filter((r) => r.pass).length} pass, ${rows.filter((r) => r.pass === false).length} fail (${blockerFail.length} blocker), ${rows.filter((r) => r.pass === null).length} ungraded`);
  process.exit(blockerFail.length ? 1 : 0);
} else if (cmd === 'draft') {
  const file = arg('trace');
  const kind = arg('kind') as GoldenKind | undefined;
  if (!file || !kind || !['first_tool', 'missed_fact', 'invented_fact'].includes(kind)) { console.error('--trace <file> --kind first_tool|missed_fact|invented_fact'); process.exit(2); }
  console.log(JSON.stringify(draftFromTrace(JSON.parse(readFileSync(file, 'utf8')) as CaseTraceFile, kind), null, 2));
} else if (cmd === 'manifest') {
  console.log(JSON.stringify({ files: buildGoldenManifest() }, null, 2));
} else {
  console.error('usage: golden.mts rejudge --traces <dir> [--set ask-mindy] | draft --trace <file> --kind <kind> | manifest');
  process.exit(2);
}
