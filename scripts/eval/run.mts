/**
 * Shared eval harness CLI (#2970, docs/agents/evals-first.md).
 *
 *   npm run eval -- --list
 *   npm run eval -- --suite ask-mindy-routing --compare            # vs evals/baselines/ask-mindy-routing.json
 *   npm run eval -- --suite ask-mindy-routing --record-baseline    # on main only: writes the baseline (date + SHA)
 *   npm run eval -- --suite ask-mindy --host <preview> --email <TEST account> --token-file <0600 file> \
 *       --configs current,terra-low,luna-low,luna-medium [--runs 3] [--only r10:R1,comp:C3] [--budget-usd 10] [--judge]
 *   npm run eval -- --suite mcp-find-replay --snapshot old.json [--classification cls.json]   # db suites need .env.local
 *   npm run eval -- --suite verify-oracles | recompete-parity
 *   npm run eval -- --suite live-surfaces --base https://getmindy.ai --post-deploy     # after a deploy (gap G1)
 *
 * Every run appends one public row to evals/history/<suite>.jsonl (Q14; --no-history to skip).
 *
 *   npm run eval -- --explain <suite>:<case> [suite flags…]   # Q15: last pass vs first fail, what changed, which change
 *                                                              # flips it (re-runs each runtime-applicable change alone)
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
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execSync } from 'node:child_process';
import { suiteRegistry } from '../../src/lib/evals/registry';
import { runSuite, summarize, summaryMarkdown, summaryFileJson, toBaseline, compareToBaseline, compareExitCode, compareConfigs, spendTracker, suiteRunFingerprint } from '../../src/lib/evals/harness';
import type { Baseline, SuiteContext, SuiteRun } from '../../src/lib/evals/types';
import { historyRow, appendHistory, historyPath } from '../../src/lib/evals/history';
import { deployedShaFor } from '../../src/lib/evals/deployed-sha';
import { numberFlag, readTokenFile, recordBaselineRefusal, fillEvalEnv } from '../../src/lib/evals/cli-args';

const argv = process.argv.slice(2);
// The judge key, judge model and test-account token come from the repo-root .env.local when the shell lacks them, so a
// judged run does not need them exported by hand. Only those keys are read; a value already in the env wins.
if (existsSync('.env.local')) { const filled = fillEvalEnv(readFileSync('.env.local', 'utf8')); if (filled.length) console.error(`eval: took ${filled.join(', ')} from .env.local`); }
const arg = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const flag = (k: string) => argv.includes(`--${k}`);
const die = (m: string, code = 2): never => { console.error(m); process.exit(code); };

const registry = suiteRegistry();
// Q15: --explain <suite>:<case> — why did a case flip from pass to fail? (scripts/eval/explain-cli.ts)
if (arg('explain')) {
  const { runExplain } = await import('./explain-cli');
  process.exit(await runExplain(arg('explain')!, registry, argv));
}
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
// Strict numeric flags (rule 7): a missing value, NaN or a negative number exits 2 instead of running with a silent default.
const num = (r: { value: number | undefined } | { error: string }) => ('error' in r ? die(r.error) : r.value);
const budget = num(numberFlag(argv, 'budget-usd', { fallback: suite.kind === 'model' ? 10 : 0, min: 0 }))!;
const configs = (arg('configs') ?? arg('config') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const runs = num(numberFlag(argv, 'runs', { integer: true, min: 1 }));
// Every --record-baseline check runs BEFORE any paid call: a refused baseline must not spend the budget first.
if (flag('record-baseline')) {
  const refusal = recordBaselineRefusal({ configs: configs.length, only, postDeploy, postDeployCases: suite.postDeploy?.cases.length ?? null });
  if (refusal) die(refusal);
}
let sha: string | null = null;
try { sha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { sha = null; }
// Q13: a dirty tree does not match its SHA. null = could not be read (unknown, never "clean").
let dirty: boolean | null = null;
try { dirty = execSync('git status --porcelain --untracked-files=no', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().length > 0; } catch { dirty = null; }
const outDir = arg('out', join(tmpdir(), `eval-${name}-${new Date().toISOString().replace(/[:.]/g, '-')}`))!;
mkdirSync(outDir, { recursive: true });
if (suite.kind === 'model' && !(budget > 0)) die('a model suite needs --budget-usd > 0');

// Every --key value (or bare --flag = 'true') reaches the suite: --host/--email/--token for model suites,
// --snapshot/--classification for mcp-find-replay, --judge for the Ask Mindy benchmark judge.
const suiteArgs: Record<string, string | undefined> = {};
argv.forEach((a, i) => { if (a.startsWith('--')) suiteArgs[a.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : 'true'; });
// --token-file <path>: the token from an owner-only (0600) file, so it never sits on a command line or in chat.
if (arg('token-file')) {
  if (arg('token')) die('use --token or --token-file, not both');
  const t = readTokenFile(arg('token-file')!);
  if ('error' in t) die(t.error);
  suiteArgs.token = (t as { token: string }).token;
  delete suiteArgs['token-file'];
}
suiteArgs.token ??= process.env.MI_AUTH_TOKEN;
suiteArgs.bypass ??= process.env.VERCEL_PROTECTION_BYPASS;

const spend = spendTracker(suite.kind, budget);
const ctxFor = (config: string | null): SuiteContext => ({
  config, outDir, ...spend,
  args: suiteArgs,
});

// Frozen manifest before any case runs, with one run fingerprint per config (Q13): git SHA + dirty, requested model
// ids, a hash of each prompt, the tool-list hash and the staging config. Built from the same frozen case list.
// #3034 item 2: a run against a host records the commit that deployment serves (null = could not be established, e.g.
// a branch alias or a custom domain). A redeploy at the same URL then changes the fingerprint.
const deployedSha = suiteArgs.host && suiteArgs.host !== 'true' ? await deployedShaFor(suiteArgs.host, { token: process.env.GITHUB_TOKEN ?? null }) : undefined;
if (deployedSha !== undefined) console.log(`deployed commit: ${deployedSha ?? 'unknown (not a unique deployment URL, or GitHub unreachable)'}`);
const fingerprints = Object.fromEntries((configs.length ? configs : [null]).map((c) => [c ?? 'default', suiteRunFingerprint(suite, ctxFor(c), { git: { sha, dirty }, only, runs, budgetUsd: budget, deployedSha })]));
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({ suite: name, kind: suite.kind, sha, git_dirty: dirty, at: new Date().toISOString(), configs, runs: runs ?? null, budget_usd: budget, cases: suite.cases().filter((c) => !c.retired && (!only || only.has(c.id))).map((c) => c.id), fingerprints }, null, 2));

const results: SuiteRun[] = [];
for (const config of configs.length ? configs : [null]) {
  const spentBefore = spend.spentUsd();
  const unmeasuredBefore = spend.unmeasuredCalls();
  const run = await runSuite(suite, ctxFor(config), { runs, only, sha, fingerprint: fingerprints[config ?? 'default'] });
  results.push(run);
  // A config can be a model id with a slash (openai/gpt-4o-mini): never a path separator in a file name,
  // and hash-disambiguate sanitized names so e.g. `openai/gpt-4o-mini` and `openai_gpt-4o-mini` never collide.
  const rawTag = config ?? 'default';
  const cleanTag = rawTag.replace(/[^A-Za-z0-9._-]+/g, '_');
  const fileTag = cleanTag === rawTag ? cleanTag : `${cleanTag}-${createHash('sha256').update(rawTag).digest('hex').slice(0, 8)}`;
  writeFileSync(join(outDir, `run-${fileTag}.json`), JSON.stringify(run, null, 2));
  // Suite extras (Ask Mindy: longest output per model and step, #3331) go after the existing summary keys.
  const extra = suite.runReport?.(config) ?? null;
  writeFileSync(join(outDir, `summary-${fileTag}.json`), JSON.stringify(summaryFileJson(summarize(run), run.fingerprint, extra?.json), null, 2));
  // Q14: every run appends one PUBLIC row to evals/history/<suite>.jsonl (opt out with --no-history).
  if (!flag('no-history')) { const hp = historyPath(process.cwd(), name); appendHistory(hp, historyRow(run, { runSpendUsd: suite.kind === 'model' && spend.unmeasuredCalls() === unmeasuredBefore ? spend.spentUsd() - spentBefore : null })); console.log(`history: +1 row → ${hp}`); }
  console.log(summaryMarkdown(summarize(run), run.fingerprint) + (extra?.lines.length ? `\n${extra.lines.join('\n')}` : '') + '\n');
  if (run.stopped) { console.warn(`STOPPED: ${run.stopped}`); break; }
}
if (suite.kind === 'model') console.log(`estimated spend $${spend.spentUsd().toFixed(4)}`);

const baselinePath = join('evals', 'baselines', `${name}.json`);
let exit = results.some((r) => r.stopped) ? 3 : 0;

if (flag('record-baseline')) {
  // Arguments were checked before the run (recordBaselineRefusal); a run that produced no result writes nothing.
  if (results.length !== 1) die('--record-baseline takes one config');
  // A stopped run graded only part of the suite (budget, unmeasured cost, provider quota): never a reference.
  if (results[0].stopped) die(`--record-baseline: not written, the run stopped (${results[0].stopped})`, 3);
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
  // Model-config comparison: every later config vs the first, strict, plus the latency budget (when applicable).
  const cc = compareConfigs(results, { only, checkTtft: suite.configLatencyBudget !== 'none' });
  for (const v of cc.verdicts) console.log(`\n### ${v.config} vs ${results[0].config}: ${v.pass ? 'PASS' : 'fail'}${v.ungraded ? ' (no graded cases)' : ''}${v.ttftOver ? ' (median TTFT over budget or unknown)' : ''}${v.stopped ? ' (run stopped)' : ''}\n${v.table}`);
  exit = Math.max(exit, cc.exit);
}

console.log(`\nOutput: ${outDir}`);
process.exit(exit);
