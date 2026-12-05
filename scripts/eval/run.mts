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
 *   npm run eval -- --suite live-surfaces --base https://getmindy.ai --post-deploy     # after a deploy (gap G1)
 *
 * --post-deploy runs only the suite's declared no-write subset (Suite.postDeploy), compares it with the committed
 * baseline in strict mode and exits 1 on ANY regression. It is the only mode that accepts a production --base; a suite
 * without a post-deploy subset refuses to run in it.
 *
 * --compare exits 1 on a BLOCKER regression (--strict: on any regression). With --configs, every config after the
 * first is compared with the first in strict mode (#2970: no regression on any scenario), plus the latency budget
 * (median time to first token <= the first config's + 1.5 s). --budget-usd stops before the next paid call once the
 * estimated spend reaches it. Per-case artifacts go to --out (default a temp dir), never into the repo.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execSync } from 'node:child_process';
import { suiteRegistry } from '../../src/lib/evals/registry';
import { runSuite, summarize, summaryMarkdown, toBaseline, compareToBaseline, compareExitCode } from '../../src/lib/evals/harness';
import type { Baseline, SuiteContext, SuiteRun } from '../../src/lib/evals/types';

const argv = process.argv.slice(2);
const arg = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const flag = (k: string) => argv.includes(`--${k}`);
const die = (m: string, code = 2): never => { console.error(m); process.exit(code); };

const registry = suiteRegistry();
if (flag('list')) {
  for (const [n, make] of Object.entries(registry)) { const s = make(); console.log(`${n.padEnd(22)} ${s.kind.padEnd(13)} ${s.cases().filter((c) => !c.retired).length} cases  ${s.description}`); }
  process.exit(0);
}
const name = arg('suite') ?? die('Required: --suite <name> (or --list)');
const make = registry[name] ?? die(`unknown suite ${name} (known: ${Object.keys(registry).join(', ')})`);
const suite = make();
let only = arg('only') ? new Set(arg('only')!.split(',').map((s) => s.trim()).filter(Boolean)) : null;
const postDeploy = flag('post-deploy');
if (postDeploy) {
  const pd = suite.postDeploy;
  if (!pd || pd.writes !== false) die(`suite ${name} declares no post-deploy subset (Suite.postDeploy with writes: false), so it never runs against production`);
  if (!arg('base')) die('--post-deploy needs --base <deployment URL>');
  if (flag('configs') || flag('config')) die('--post-deploy runs the suite default only (no --config)');
  const allowed = new Set(pd!.cases);
  only = new Set([...(only ?? allowed)].filter((id) => allowed.has(id)));
  if (!only.size) die('--only selects no case from the post-deploy subset');
}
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

let spent = 0;
const ctxFor = (config: string | null): SuiteContext => ({
  config, outDir,
  spentUsd: () => spent,
  addSpend: (u) => { spent += Number.isFinite(u) ? u : 0; },
  overBudget: () => suite.kind === 'model' && spent >= budget,
  args: suiteArgs,
});

// Frozen manifest before any case runs.
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({ suite: name, kind: suite.kind, sha, at: new Date().toISOString(), configs, runs: runs ?? null, budget_usd: budget, cases: suite.cases().filter((c) => !c.retired && (!only || only.has(c.id))).map((c) => c.id) }, null, 2));

const results: SuiteRun[] = [];
for (const config of configs.length ? configs : [null]) {
  const run = await runSuite(suite, ctxFor(config), { runs, only, sha });
  results.push(run);
  writeFileSync(join(outDir, `run-${config ?? 'default'}.json`), JSON.stringify(run, null, 2));
  console.log(summaryMarkdown(summarize(run)) + '\n');
  if (run.stopped) { console.warn(`STOPPED: ${run.stopped}`); break; }
}
if (suite.kind === 'model') console.log(`estimated spend $${spent.toFixed(4)}`);

const baselinePath = join('evals', 'baselines', `${name}.json`);
let exit = results.some((r) => r.stopped) ? 3 : 0;

if (flag('record-baseline')) {
  if (results.length !== 1) die('--record-baseline takes one config');
  if (only && !(postDeploy && suite.postDeploy && only.size === suite.postDeploy.cases.length)) die('--record-baseline records the whole suite: drop --only');
  mkdirSync(join('evals', 'baselines'), { recursive: true });
  writeFileSync(baselinePath, JSON.stringify(toBaseline(results[0]), null, 2) + '\n');
  console.log(`Baseline written: ${baselinePath} (sha ${sha ?? 'unknown'})`);
}

if (flag('compare') || postDeploy) {
  if (!existsSync(baselinePath)) die(`no baseline at ${baselinePath}: record one on main first (--record-baseline)`, 2);
  const base = JSON.parse(readFileSync(baselinePath, 'utf8')) as Baseline;
  const c = compareToBaseline(base, results[0], { only });
  console.log(`vs baseline ${base.sha?.slice(0, 8) ?? '?'} (${base.recorded_at})\n${c.table}\n`);
  console.log(`${c.regressions.length} regression(s) (${c.blockerRegressions} blocker), ${c.improvements.length} improved, ${c.added.length} new`);
  // Post-deploy is strict: any regression vs the baseline fails the deploy check.
  exit = Math.max(exit, compareExitCode(c, flag('strict') || postDeploy));
  if (postDeploy) console.log(`POST-DEPLOY ${c.regressions.length ? 'FAIL' : 'PASS'}: ${arg('base')} (${only?.size ?? 0} case(s), suite ${name})`);
}

if (results.length > 1) {
  // Model-config comparison: every later config vs the first, strict, plus the latency budget.
  const first = results[0];
  const firstSummary = summarize(first);
  const base = toBaseline(first);
  for (const r of results.slice(1)) {
    const c = compareToBaseline(base, r, { only });
    const s = summarize(r);
    const ttftOver = firstSummary.ttft_ms.p50 !== null && s.ttft_ms.p50 !== null ? s.ttft_ms.p50 > firstSummary.ttft_ms.p50 + 1500 : true;
    const pass = c.regressions.length === 0 && !ttftOver && !r.stopped;
    console.log(`\n### ${r.config} vs ${first.config}: ${pass ? 'PASS' : 'fail'}${ttftOver ? ' (median TTFT over budget or unknown)' : ''}\n${c.table}`);
  }
}

console.log(`\nOutput: ${outDir}`);
process.exit(exit);
