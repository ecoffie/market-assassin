/**
 * Shared eval harness CLI (#2970, docs/agents/evals-first.md).
 *
 *   npm run eval -- --list
 *   npm run eval -- --suite ask-mindy-routing --compare            # vs evals/baselines/ask-mindy-routing.json
 *   npm run eval -- --suite ask-mindy-routing --record-baseline    # on main only: writes the baseline (date + SHA)
 *   npm run eval -- --suite ask-mindy --host <preview> --email <TEST account> --token <MI token> \
 *       --configs current,terra-low,luna-low,luna-medium [--runs 3] [--only r10:R1,comp:C3] [--budget-usd 10] [--judge]
 *   npm run eval -- --suite mcp-find-replay --snapshot old.json [--classification cls.json]   # db suites need .env.local
 *   npm run eval -- --suite verify-oracles | recompete-parity
 *
 * --compare exits 1 on a BLOCKER regression (--strict: on any regression). With --configs, every config after the
 * first is compared with the first in strict mode (#2970: no regression on any scenario), plus the latency budget
 * (median time to first token <= the first config's + 1.5 s). --budget-usd stops before the next paid call once the
 * estimated spend reaches it. Per-case artifacts go to --out (default a temp dir), never into the repo.
 * Every run appends one public-only line to evals/history/<suite>.jsonl (history.ts); --no-history skips it.
 *   npm run eval -- --explain <suite>:<case> [--config <name>] [--isolate]   # why did this case start failing? (explain.mts)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execSync } from 'node:child_process';
import { suiteRegistry } from '../../src/lib/evals/registry';
import { runSuite, summarize, summaryMarkdown, toBaseline, compareToBaseline, compareExitCode, compareConfigs, spendTracker } from '../../src/lib/evals/harness';
import { buildFingerprint, withObservedModels, type RunFingerprint } from '../../src/lib/evals/fingerprint';
import { appendHistory, historyEntry, historyPath } from '../../src/lib/evals/history';
import type { Baseline, SuiteContext, SuiteRun } from '../../src/lib/evals/types';

const argv = process.argv.slice(2);
const arg = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const flag = (k: string) => argv.includes(`--${k}`);
const die = (m: string, code = 2): never => { console.error(m); process.exit(code); };

// Q15: `--explain <suite>:<case>` reads the run history; it needs no --suite.
if (argv.includes('--explain')) {
  const { explain } = await import('./explain.mjs');
  process.exit(await explain(argv));
}

const registry = suiteRegistry();
if (flag('list')) {
  for (const [n, make] of Object.entries(registry)) { const s = make(); console.log(`${n.padEnd(22)} ${s.kind.padEnd(13)} ${s.cases().filter((c) => !c.retired).length} cases  ${s.description}`); }
  process.exit(0);
}
const name = arg('suite') ?? die('Required: --suite <name> (or --list)');
const make = registry[name] ?? die(`unknown suite ${name} (known: ${Object.keys(registry).join(', ')})`);
const suite = make();
const only = arg('only') ? new Set(arg('only')!.split(',').map((s) => s.trim()).filter(Boolean)) : null;
const budget = Number(arg('budget-usd', suite.kind === 'model' ? '10' : '0'));
const configs = (arg('configs') ?? arg('config') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const runs = arg('runs') ? Number(arg('runs')) : undefined;
let sha: string | null = null;
try { sha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { sha = null; }
const outDir = arg('out', join(tmpdir(), `eval-${name}-${new Date().toISOString().replace(/[:.]/g, '-')}`))!;
mkdirSync(outDir, { recursive: true });
if (suite.kind === 'model' && !(budget > 0)) die('a model suite needs --budget-usd > 0');

// Every --key value (or bare --flag = 'true') reaches the suite: --host/--email/--token for model suites,
// --snapshot/--classification for mcp-find-replay, --judge for the Ask Mindy benchmark judge.
const suiteArgs: Record<string, string | undefined> = {};
argv.forEach((a, i) => { if (a.startsWith('--')) suiteArgs[a.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : 'true'; });
suiteArgs.token ??= process.env.MI_AUTH_TOKEN;
suiteArgs.bypass ??= process.env.VERCEL_PROTECTION_BYPASS;

const spend = spendTracker(suite.kind, budget);
const ctxFor = (config: string | null): SuiteContext => ({
  config, outDir, ...spend,
  args: suiteArgs,
});

// Run fingerprint per config (Q13): git SHA + dirty flag, declared models, a hash of each prompt, the tool list,
// the config definition and the pipeline files. Built before any case runs, so the manifest is frozen with it.
let dirty: boolean | null = null;
try { dirty = execSync('git status --porcelain --untracked-files=no', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().length > 0; } catch { dirty = null; }
const runCases = suite.cases().filter((c) => !c.retired && (!only || only.has(c.id)));
const readRepoFile = (f: string): string | null => { try { return readFileSync(f, 'utf8'); } catch { return null; } };
const fingerprints = new Map<string | null, RunFingerprint>();
for (const config of configs.length ? configs : [null]) {
  fingerprints.set(config, buildFingerprint({
    suite: name, kind: suite.kind, config, cases: runCases,
    parts: suite.fingerprint ? await suite.fingerprint(config) : undefined,
    git: { sha, dirty }, readFile: readRepoFile,
  }));
}

// Frozen manifest before any case runs.
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({ suite: name, kind: suite.kind, sha, dirty, at: new Date().toISOString(), configs, runs: runs ?? null, budget_usd: budget, cases: runCases.map((c) => c.id), fingerprints: Object.fromEntries([...fingerprints].map(([k, v]) => [k ?? 'default', v])) }, null, 2));

const results: SuiteRun[] = [];
for (const config of configs.length ? configs : [null]) {
  const ran = await runSuite(suite, ctxFor(config), { runs, only, sha });
  const run = { ...ran, fingerprint: withObservedModels(fingerprints.get(config)!, ran.results) };
  results.push(run);
  writeFileSync(join(outDir, `run-${config ?? 'default'}.json`), JSON.stringify(run, null, 2));
  // Run history (Q14): one public-only line per run in evals/history/<suite>.jsonl, committed with the PR.
  if (!flag('no-history')) {
    const hp = historyPath(process.cwd(), name);
    appendHistory(hp, historyEntry(run, { partial: !!only }));
    console.log(`history: appended to ${hp}`);
  }
  console.log(summaryMarkdown(summarize(run)) + '\n');
  if (run.stopped) { console.warn(`STOPPED: ${run.stopped}`); break; }
}
if (suite.kind === 'model') console.log(`estimated spend $${spend.spentUsd().toFixed(4)}`);

const baselinePath = join('evals', 'baselines', `${name}.json`);
let exit = results.some((r) => r.stopped) ? 3 : 0;

if (flag('record-baseline')) {
  if (results.length !== 1) die('--record-baseline takes one config');
  if (only) die('--record-baseline records the whole suite: drop --only');
  // A baseline is the reference for everyone: it should come from a clean checkout of origin/main.
  try {
    const dirty = execSync('git status --porcelain --untracked-files=no', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const mainSha = execSync('git rev-parse origin/main', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    if (dirty) console.warn('WARNING: the working tree has uncommitted changes; this baseline does not match any commit.');
    if (sha && sha !== mainSha) console.warn(`WARNING: HEAD ${sha.slice(0, 8)} is not origin/main ${mainSha.slice(0, 8)}; record baselines on main unless this PR changes the gold set.`);
  } catch { console.warn('WARNING: could not check the tree against origin/main.'); }
  mkdirSync(join('evals', 'baselines'), { recursive: true });
  writeFileSync(baselinePath, JSON.stringify(toBaseline(results[0]), null, 2) + '\n');
  console.log(`Baseline written: ${baselinePath} (sha ${sha ?? 'unknown'})`);
}

if (flag('compare')) {
  if (!existsSync(baselinePath)) die(`no baseline at ${baselinePath}: record one on main first (--record-baseline)`, 2);
  const base = JSON.parse(readFileSync(baselinePath, 'utf8')) as Baseline;
  const c = compareToBaseline(base, results[0], { only });
  console.log(`vs baseline ${base.sha?.slice(0, 8) ?? '?'} (${base.recorded_at})\n${c.table}\n`);
  console.log(`${c.regressions.length} regression(s) (${c.blockerRegressions} blocker), ${c.improvements.length} improved, ${c.added.length} new`);
  exit = Math.max(exit, compareExitCode(c, flag('strict')));
}

if (results.length > 1) {
  // Model-config comparison: every later config vs the first, strict, plus the latency budget.
  const cc = compareConfigs(results, { only });
  for (const v of cc.verdicts) console.log(`\n### ${v.config} vs ${results[0].config}: ${v.pass ? 'PASS' : 'fail'}${v.ttftOver ? ' (median TTFT over budget or unknown)' : ''}${v.stopped ? ' (run stopped)' : ''}\n${v.table}`);
  exit = Math.max(exit, cc.exit);
}

console.log(`\nOutput: ${outDir}`);
process.exit(exit);
