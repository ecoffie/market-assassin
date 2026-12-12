/**
 * Loop 2, one Hillclimb iteration (poteto-mode Hillclimb playbook; docs/agents/harness-improvement-loop.md).
 *
 * One hypothesis, one change, one measurement, keep or revert. This script is the lever: it measures the frozen suite
 * on the base and on the candidate, runs the regression gate, decides with the keep-or-drop gate
 * (src/lib/evals/patch-gate.ts) and appends one row to the decision log. It never commits, pushes or reverts: the
 * operator keeps the candidate commit on KEEP and drops it on DROP.
 *
 * Deterministic suite (no spend), measured in two temporary worktrees:
 *   npx tsx --tsconfig tsconfig.json scripts/eval/hillclimb.mts --suite ask-mindy-routing \
 *     --hypothesis "a trade plus 'where do I start' is a current find" [--base origin/main] [--candidate HEAD]
 *
 * Model suite (spends money; run each side on its own preview first, as in patch-gate.mts):
 *   ... --suite ask-mindy --before <before>/run-<config>.json --after <after>/run-<config>.json --hypothesis "..."
 *
 * The log defaults to ~/.cache/mindy-hillclimb/decision.tsv (outside the tree; --log to change). Exit 0 = KEEP,
 * 1 = DROP, 2 = usage error.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { decidePatch } from '../../src/lib/evals/patch-gate';
import type { SuiteRun } from '../../src/lib/evals/types';

const argv = process.argv.slice(2);
const arg = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const die = (m: string): never => { console.error(m); process.exit(2); };
const git = (...a: string[]) => execFileSync('git', a, { encoding: 'utf8' }).trim();

const suite = arg('suite') ?? die('--suite is required');
const hypothesis = arg('hypothesis') ?? die('--hypothesis "<one mechanism, one change>" is required');
const base = arg('base', 'origin/main')!;
const candidate = arg('candidate', 'HEAD')!;
const logPath = resolve(arg('log', join(homedir(), '.cache', 'mindy-hillclimb', 'decision.tsv'))!);
const repo = git('rev-parse', '--show-toplevel');
const baseSha = git('rev-parse', base), candSha = git('rev-parse', candidate);
const changedPaths = git('diff', '--name-only', `${baseSha}...${candSha}`).split('\n').filter(Boolean);

/** Check out one commit in a throwaway worktree (node_modules linked from this checkout); always removed after. */
function withWorktree<T>(sha: string, label: string, fn: (wt: string) => T): T {
  const wt = mkdtempSync(join(tmpdir(), `hillclimb-${label}-`));
  rmSync(wt, { recursive: true, force: true });
  git('worktree', 'add', '--quiet', '--detach', wt, sha);
  try {
    if (!existsSync(join(wt, 'node_modules'))) symlinkSync(join(repo, 'node_modules'), join(wt, 'node_modules'));
    return fn(wt);
  } finally {
    git('worktree', 'remove', '--force', wt);
  }
}

/** Run the suite in a worktree. Throws (never exits) so the worktree is always cleaned up. */
function suiteRun(wt: string, label: string): SuiteRun {
  const out = join(wt, '.hillclimb-out');
  const r = spawnSync('npx', ['tsx', '--tsconfig', 'tsconfig.json', 'scripts/eval/run.mts', '--suite', suite, '--no-history', '--out', out], { cwd: wt, encoding: 'utf8' });
  const runFile = join(out, 'run-default.json');
  if (!existsSync(runFile)) throw new Error(`${label}: suite run wrote no ${runFile}\n${r.stdout}\n${r.stderr}`);
  return JSON.parse(readFileSync(runFile, 'utf8')) as SuiteRun;
}

/** The regression gate: every eval and chat unit test (golden freeze, graders, gate) on the candidate. */
function regressionGate(wt: string): { ok: boolean; note: string } {
  const g = spawnSync('npx', ['vitest', 'run', 'src/lib/evals', 'src/lib/chat'], { cwd: wt, encoding: 'utf8' });
  return { ok: g.status === 0, note: (g.stdout.match(/Tests\s+[^\n]+/) ?? ['tests: no summary'])[0].trim() };
}

function measureAll(): { before: SuiteRun; after: SuiteRun; gateOk: boolean; gateNote: string } {
  if (arg('before') || arg('after')) {
    // Supplied runs skip measurement, never the regression gate: it still runs on the candidate.
    const before = JSON.parse(readFileSync(arg('before') ?? die('--before and --after go together'), 'utf8')) as SuiteRun;
    const after = JSON.parse(readFileSync(arg('after') ?? die('--before and --after go together'), 'utf8')) as SuiteRun;
    const g = withWorktree(candSha, 'candidate', regressionGate);
    return { before, after, gateOk: g.ok, gateNote: g.note };
  }
  if (!changedPaths.length) die(`no change between ${base} and ${candidate}`);
  const before = withWorktree(baseSha, 'base', (wt) => suiteRun(wt, 'base'));
  return withWorktree(candSha, 'candidate', (wt) => {
    const after = suiteRun(wt, 'candidate');
    const g = regressionGate(wt);
    return { before, after, gateOk: g.ok, gateNote: g.note };
  });
}

let measured: ReturnType<typeof measureAll>;
try { measured = measureAll(); } catch (e) { die(e instanceof Error ? e.message : String(e)); }
const { before, after, gateOk, gateNote } = measured!;

const d = decidePatch({ before, after, changedPaths });
const keep = d.keep && gateOk;
const reasons = [...d.reasons, ...(gateOk ? [] : [`regression gate failed: ${gateNote}`])];
const passCount = (r: SuiteRun) => `${r.results.filter((x) => x.pass === true).length}/${r.results.length}`;
const heldOut = (r: SuiteRun) => { const h = r.results.filter((x) => x.held_out); return `${h.filter((x) => x.pass === true).length}/${h.length}`; };
const delta = after.results.filter((x) => x.pass === true).length - before.results.filter((x) => x.pass === true).length;

mkdirSync(dirname(logPath), { recursive: true });
if (!existsSync(logPath)) appendFileSync(logPath, ['id', 'at', 'suite', 'hypothesis', 'change', 'base', 'candidate', 'before', 'after', 'delta', 'held_out_after', 'tests', 'verdict', 'note'].join('\t') + '\n');
const clean = (s: string) => s.replace(/[\t\n]+/g, ' ');
const id = readFileSync(logPath, 'utf8').trim().split('\n').length; // header is row 0
appendFileSync(logPath, [id, new Date().toISOString(), suite, hypothesis, changedPaths.join(','), baseSha.slice(0, 8), candSha.slice(0, 8),
  passCount(before), passCount(after), delta >= 0 ? `+${delta}` : String(delta), heldOut(after), gateNote, keep ? 'kept' : 'reverted',
  keep ? `improved: ${d.improved.join(',')}` : reasons.join('; ')].map((x) => clean(String(x))).join('\t') + '\n');

console.log(`hypothesis: ${hypothesis}`);
console.log(`change: ${changedPaths.join(', ') || '(none)'}`);
console.log(`${suite}: ${passCount(before)} → ${passCount(after)} (held-out after: ${heldOut(after)}); improved ${d.improved.join(', ') || 'none'}; regressed ${d.regressed.join(', ') || 'none'}`);
console.log(`regression gate: ${gateOk ? 'green' : 'RED'} (${gateNote})`);
console.log(keep ? 'KEEP: keep the commit; it goes in the stacked PR' : `DROP (revert the commit):\n  - ${reasons.join('\n  - ')}`);
console.log(`decision log: ${logPath} (row ${id})`);
process.exit(keep ? 0 : 1);
