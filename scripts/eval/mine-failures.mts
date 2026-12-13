/**
 * Loop 2: draft failure cases from an eval run's traces (src/lib/evals/trace-mine.ts).
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/mine-failures.mts --from <eval --out dir> [--out drafts.json]
 *
 * Reads <from>/traces/<config>/*.json, drafts one case per (case, failure class) and writes them to --out (default
 * <from>/failure-drafts.json). Writes nothing in the repo. A person reviews each draft and promotes the good ones into
 * evals/cases/ask-mindy-failures.json (then `npx tsx --tsconfig tsconfig.json scripts/eval/golden.mts --refreeze` in the same reviewed PR).
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/mine-failures.mts --from-labels <labels-export.json> --out <path outside the repo>
 *
 * Drafts cases from human-confirmed production `fail` labels (src/lib/evals/label-mine.ts). --out is required and must
 * lie outside the repository (it is public; drafts become cases only through a reviewed PR). Exit 2 on a bad export or
 * an in-repo --out.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mineFailures } from '../../src/lib/evals/trace-mine';
import { mineLabels, validateLabelExport } from '../../src/lib/evals/label-mine';
import { askMindySuite } from '../../src/lib/evals/suites/ask-mindy';
import type { CaseTrace } from '../../src/lib/evals/case-trace';

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };

function fail(msg: string): never { console.error(msg); process.exit(2); }

const fromLabels = arg('from-labels');
if (fromLabels !== undefined) {
  const out = arg('out') ?? fail('--from-labels needs --out <path outside the repo>');
  // This checkout, plus the main checkout when this one is a worktree nested inside it.
  const repo = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
  const roots = [repo];
  try { roots.push(dirname(execFileSync('git', ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim())); } catch { /* not a git checkout */ }
  const outDir = resolve(dirname(out));
  const real = existsSync(outDir) ? realpathSync(outDir) : outDir;
  const inside = (root: string) => { const rel = relative(root, real); return !rel.startsWith('..') && !isAbsolute(rel); };
  if (roots.some(inside)) fail(`refusing --out ${out}: it is inside the repository (public). Write drafts outside it.`);
  let data: unknown;
  try { data = JSON.parse(readFileSync(fromLabels, 'utf8')); } catch (e) { fail(`cannot read ${fromLabels}: ${(e as Error).message}`); }
  const v = validateLabelExport(data);
  if (!v.ok) fail(`invalid labels export ${fromLabels}:\n  ${v.errors.slice(0, 20).join('\n  ')}`);
  const r = mineLabels(v.rows);
  writeFileSync(out, JSON.stringify({ from_labels: fromLabels, ...r }, null, 2));
  console.log(`${r.rows} label row(s): ${r.drafted} draft case(s) (${r.drafted - r.synthetic_drafted} organic/packet, ${r.synthetic_drafted} synthetic_internal, reported apart); skipped ${JSON.stringify(r.skipped)}\n→ ${out} (review before promoting; nothing in the repo changed)`);
  process.exit(0);
}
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
