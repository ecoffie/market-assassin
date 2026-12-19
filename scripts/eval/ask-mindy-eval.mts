/**
 * #2970 eval runner: model config × suite → quality, cost per item, time to first answer token, and regressions vs
 * the baseline config. One preview build serves every config through the staging header
 * (`x-ask-mindy-staging-config`, honored only with ASK_MINDY_TRACE_EVENTS=true and never on production).
 *
 *   npx tsx scripts/eval/ask-mindy-eval.mts --host https://<preview>.vercel.app --email <TEST account> \
 *     [--token <MI token>|MI_AUTH_TOKEN] [--bypass <token>|VERCEL_PROTECTION_BYPASS] \
 *     [--configs current,terra-low,luna-low,luna-medium] [--suites r10,competition] [--only R1,C3] \
 *     [--judge] [--budget-usd 10] [--out <dir>]
 *
 * The FIRST config is the baseline. Deterministic grades run on every item first; --judge (benchmark suite only)
 * then runs the grader model, which must be another model family than every answer model. Stops before the next
 * item once the estimated spend (usage-cost.ts pricing; judge calls excluded) reaches --budget-usd. Test account only.
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { askChat, isProviderQuotaFailure, type ChatTurn } from '../../src/lib/chat/eval/chat-client';
import { grade, type Scenario } from '../../src/lib/chat/eval/grade';
import { gradeCompetition, type CompetitionPrompt } from '../../src/lib/chat/eval/competition-grade';
import { loadBenchmarkPrompts, gradeRow, judgeRow, evidenceText } from '../../src/lib/chat/eval/benchmark-run';
import { JUDGE_MODEL_DEFAULT, judgeRubricSha256 } from '../../src/lib/chat/eval/benchmark-judge';
import { STAGING_CONFIG_HEADER, STAGING_MODEL_CONFIGS } from '../../src/lib/chat/staging-model-config';
import { turnUsage, r10Score, summarize, applyPassRule, comparisonMarkdown, judgeFamilyConflict, type EvalItem, type SuiteName } from '../../src/lib/chat/eval/eval-run';
import { longestOutputs, longestOutputLines, type TracedTurn } from '../../src/lib/chat/eval/longest-output';
import { execSync } from 'node:child_process';
import { buildRunFingerprint, canonicalJson, safeHost } from '../../src/lib/evals/fingerprint';
import { historyRow, appendHistory, historyPath, isUnmeasuredUsage } from '../../src/lib/evals/history';
import { requestedModels } from '../../src/lib/evals/suites/ask-mindy';
import { RESEARCH_SYSTEM_STATIC } from '../../src/lib/ask-mindy/research-mode';
import { TIER0_TOOL_DEFS } from '../../src/lib/chat/tier0-tools';
import { listMcpTools } from '../../src/lib/mcp/tool-registry';

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : d; };
const flag = (k: string) => process.argv.includes(`--${k}`);

const host = arg('host');
const email = arg('email');
const token = arg('token', process.env.MI_AUTH_TOKEN);
const bypass = arg('bypass', process.env.VERCEL_PROTECTION_BYPASS);
const configs = (arg('configs', 'current,terra-low,luna-low,luna-medium') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const suites = (arg('suites', 'r10,competition') ?? '').split(',').map((s) => s.trim()).filter(Boolean) as SuiteName[];
// Only known suite names (an unknown --suites value never reaches a manifest or the public history).
// The bad value is never echoed (it may be a pasted credential headed for CI logs).
for (const s of suites) if (!['r10', 'competition', 'benchmark'].includes(s)) { console.error('unknown --suites value (known: r10, competition, benchmark)'); process.exit(2); }
const only = arg('only') ? new Set(arg('only')!.split(',')) : null;
const budget = Number(arg('budget-usd', '10'));
const judge = flag('judge');
const judgeModel = process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL ?? JUDGE_MODEL_DEFAULT;

function fail(msg: string): never { console.error(msg); process.exit(2); }
if (!host || !email || !token) fail('Required: --host <preview> --email <TEST account> --token <MI token> (or MI_AUTH_TOKEN)');
let origin: URL;
try { origin = new URL(host); } catch { fail(`invalid --host ${host}`); }
// Previews and local dev only: the staging header is ignored on production, and production is never an eval target.
if (!(origin.hostname === 'localhost' || origin.hostname === '127.0.0.1' || (origin.protocol === 'https:' && origin.hostname.endsWith('.vercel.app')))) fail(`--host must be a *.vercel.app preview or localhost (got ${origin.hostname})`);
for (const c of configs) if (!Object.prototype.hasOwnProperty.call(STAGING_MODEL_CONFIGS, c)) fail(`unknown config ${c} (known: ${Object.keys(STAGING_MODEL_CONFIGS).join(', ')})`);
if (!(budget > 0)) fail('--budget-usd must be > 0');
if (judge && !suites.includes('benchmark')) console.warn('--judge applies to the benchmark suite only');

const outDir = arg('out', join(tmpdir(), `ask-mindy-eval-${new Date().toISOString().replace(/[:.]/g, '-')}`))!;
mkdirSync(outDir, { recursive: true });

// Frozen item lists (the manifest is written before any candidate runs).
const r10 = (JSON.parse(readFileSync('tests/fixtures/ask-mindy-regression.json', 'utf8')).scenarios as Scenario[]).filter((s) => !only || only.has(s.id));
const comp = JSON.parse(readFileSync('tests/fixtures/ask-mindy-competition.json', 'utf8')).prompts as CompetitionPrompt[];
const compChosen = comp.filter((p) => !only || only.has(p.id));
const compNeed = new Set(compChosen.flatMap((p) => (p.follow_up_of ? [p.follow_up_of, p.id] : [p.id])));
// Benchmark: standard-engine prompts only (research mode runs a separate model the configs do not change).
const bench = loadBenchmarkPrompts().prompts.filter((p) => p.mode === 'standard' && (!only || only.has(p.id)));
// Q13 run fingerprint per config (same shape as the shared harness: src/lib/evals/fingerprint.ts).
const gitOut = (cmd: string): string | null => { try { return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return null; } };
const gitSha = gitOut('git rev-parse HEAD');
const gitStatus = gitOut('git status --porcelain --untracked-files=no');
const casePrompts: Record<string, string> = {
  // The WHOLE case (prompt, surface, grading criteria…), canonical JSON, not only its prompt text.
  ...(suites.includes('r10') ? Object.fromEntries(r10.map((x) => [`case:r10:${x.id}`, canonicalJson(x)])) : {}),
  // Every turn that RUNS (a follow-up's parent too) shapes the answers…
  ...(suites.includes('competition') ? Object.fromEntries(comp.filter((x) => compNeed.has(x.id)).map((x) => [`case:comp:${x.id}`, canonicalJson(x)])) : {}),
  ...(suites.includes('benchmark') ? Object.fromEntries(bench.map((x) => [`case:bench:${x.id}`, canonicalJson(x)])) : {}),
};
const tools = [...TIER0_TOOL_DEFS, ...listMcpTools()];
const fingerprints = Object.fromEntries(configs.map((c) => [c, buildRunFingerprint({
  git: { sha: gitSha, dirty: gitStatus === null ? null : gitStatus.length > 0 },
  suite: `ask-mindy-eval:${suites.join('+')}`, config: c,
  staging: { name: c, value: STAGING_MODEL_CONFIGS[c] }, models: requestedModels(STAGING_MODEL_CONFIGS[c]),
  prompts: { ...casePrompts, 'system:research-static': RESEARCH_SYSTEM_STATIC, ...(judge ? { 'judge:model': judgeModel } : {}) },
  // …but `cases` is the GRADED set: a parent run only as history is not a graded case.
  tools, cases: [
    ...(suites.includes('r10') ? r10.map((x) => `r10:${x.id}`) : []),
    ...(suites.includes('competition') ? compChosen.map((x) => `comp:${x.id}`) : []),
    ...(suites.includes('benchmark') ? bench.map((x) => `bench:${x.id}`) : []),
  ],
  // The judge as a hash only (a credential can look like a model id); different judges still differ.
  settings: { host: safeHost(origin.origin), judge_sha256: judge ? createHash('sha256').update(judgeModel).digest('hex') : null, ...(judge ? { judge_rubric_sha256: judgeRubricSha256(), secondary_judge_sha256: null } : {}), profile_trade_sha256: arg('profile-trade') ? createHash('sha256').update(arg('profile-trade')!).digest('hex') : null, budget_usd: budget },
})]));
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({
  // judge on/off only: the model value can be a mis-set credential (its hash is in the fingerprint).
  at: new Date().toISOString(), host: origin.origin, configs, suites, budget_usd: budget, judge, fingerprints,
  items: { r10: suites.includes('r10') ? r10.map((s) => s.id) : [], competition: suites.includes('competition') ? compChosen.map((p) => p.id) : [], benchmark: suites.includes('benchmark') ? bench.map((p) => p.id) : [] },
}, null, 2));

let spent = 0;
let unmeasuredTurns = 0;
let stopped: string | null = null;
// Every turn sent per config (a follow-up's parent too), for the longest-output report (#3331).
const tracedTurns = new Map<string, TracedTurn[]>();

async function ask(config: string, id: string, message: string, sessionId: string, extra: { history?: Array<{ role: 'user' | 'assistant'; content: string }>; surface?: 'app' | 'map' } = {}): Promise<ChatTurn> {
  const turn = await askChat({
    host: origin.origin, email: email!, token: token!, message, sessionId, history: extra.history, surface: extra.surface, timeoutMs: 240_000,
    extraHeaders: { [STAGING_CONFIG_HEADER]: config, ...(bypass ? { 'x-vercel-protection-bypass': bypass } : {}) },
  });
  // Credit exhausted: every later turn fails the same way, so stop before the next item.
  if (isProviderQuotaFailure(turn.error)) stopped ??= `model provider credit exhausted (at ${config})`;
  tracedTurns.set(config, [...(tracedTurns.get(config) ?? []), { id, events: turn.usage }]);
  const u = turnUsage(turn.usage);
  spent += u.cost_usd;
  // Every turn that RUNS counts (a follow-up's ungraded parent too): one unmeasured turn blanks the published spend.
  if (isUnmeasuredUsage(u)) unmeasuredTurns++;
  // The header is honored only on a traced preview: no staging notice = the config did not apply, so the item is invalid.
  const notices = (turn.usage.at(-1)?.notices as string[] | undefined) ?? [];
  if (!turn.error && !notices.includes(`staging_model_config:${config}`)) turn.error = `staging config ${config} not honored (no staging_model_config notice; ASK_MINDY_TRACE_EVENTS on the preview?)`;
  return turn;
}

const base = (id: string, suite: SuiteName, t: ChatTurn): Omit<EvalItem, 'score' | 'max' | 'label' | 'failures'> => ({
  id, suite, error: t.error, ttft_ms: t.timing?.ttft_ms ?? null, total_ms: t.timing?.total_ms ?? null, usage: turnUsage(t.usage), judge: null,
});

async function runConfig(config: string): Promise<EvalItem[]> {
  const items: EvalItem[] = [];
  // An unmeasured turn makes the budget unenforceable: stop before the next paid call (like the shared spendTracker).
  const over = () => {
    if (stopped) return true;
    if (unmeasuredTurns > 0) { stopped = `cost unmeasured on ${unmeasuredTurns} turn(s): budget cannot be enforced (before ${config})`; return true; }
    if (spent >= budget) { stopped = `budget $${budget} reached ($${spent.toFixed(4)} estimated) before ${config}`; return true; }
    return false;
  };
  if (suites.includes('r10')) for (const s of r10) {
    if (over()) return items;
    const t = await ask(config, `r10:${s.id}`, s.prompt, randomUUID());
    const g = t.error ? { verdict: 'fail', failures: [`error: ${t.error}`] } : grade(s, t.answer, t.evidence);
    items.push({ ...base(s.id, 'r10', t), ...r10Score(g.verdict), label: g.verdict, failures: g.failures ?? [] });
    writeFileSync(join(outDir, config, `r10-${s.id}.json`), JSON.stringify({ scenario: s, turn: t, grade: g }, null, 2));
  }
  if (suites.includes('competition')) {
    const done = new Map<string, { answer: string; sid: string }>();
    for (const p of comp.filter((x) => compNeed.has(x.id))) {
      if (over()) return items;
      const parent = p.follow_up_of ? done.get(p.follow_up_of) : undefined;
      const parentPrompt = p.follow_up_of ? comp.find((x) => x.id === p.follow_up_of)?.prompt ?? '' : '';
      const sid = parent?.sid ?? randomUUID();
      const t = await ask(config, `comp:${p.id}`, p.prompt, sid, { surface: p.surface, history: parent ? [{ role: 'user', content: parentPrompt }, { role: 'assistant', content: parent.answer }] : [] });
      done.set(p.id, { answer: t.answer, sid });
      if (!compChosen.some((c) => c.id === p.id)) continue;
      const g = t.error ? { id: p.id, pass: false, checks: [{ check: 'run', pass: false, detail: t.error }] }
        : gradeCompetition(p, { answer: t.answer, evidence: evidenceText(t.evidence), tools: t.evidence.map((e) => e.tool), actions: t.actions }, { profileTrade: arg('profile-trade') ?? null });
      items.push({ ...base(p.id, 'competition', t), score: g.pass ? 1 : 0, max: 1, label: g.pass ? 'pass' : 'fail', failures: g.checks.filter((c) => c.pass === false).map((c) => `${c.check}: ${c.detail}`) });
      writeFileSync(join(outDir, config, `competition-${p.id}.json`), JSON.stringify({ prompt: p, turn: t, grade: g }, null, 2));
    }
  }
  if (suites.includes('benchmark')) for (const p of bench) {
    if (over()) return items;
    const t = await ask(config, `bench:${p.id}`, p.prompt, randomUUID());
    let row = gradeRow(p, { answer: t.answer, evidence: t.evidence, engine: t.engine, error: t.error });
    const detPass = !row.error && !!row.grade && !row.grade.blocks_release;
    let judged: EvalItem['judge'] = null;
    // Deterministic first: the judge runs only on items the deterministic gates did not already fail.
    // Never start a paid judge call after an unmeasured turn, or once the chat turns have used up the budget.
    if (judge && detPass && (unmeasuredTurns > 0 || spent >= budget)) {
      row = { ...row, error: unmeasuredTurns > 0 ? `judge not run: cost unmeasured on ${unmeasuredTurns} turn(s)` : `judge not run: budget $${budget} reached` };
      judged = 'error';
    } else if (judge && detPass) {
      const answerModel = turnUsage(t.usage).answer_model;
      const clash = judgeFamilyConflict(judgeModel, [answerModel]);
      if (clash) fail(clash);
      row = await judgeRow(row, p, { answer: t.answer, evidence: t.evidence }, { answeringModel: answerModel });
      judged = row.error ? 'error' : row.grade?.blocks_release ? 'fail' : 'pass';
    }
    const ok = !row.error && !!row.grade && !row.grade.blocks_release;
    items.push({ ...base(p.id, 'benchmark', t), score: ok ? 1 : 0, max: 1, label: ok ? 'pass' : row.error ? 'error' : 'blocks', failures: row.error ? [row.error] : [], judge: judged });
    writeFileSync(join(outDir, config, `benchmark-${p.id}.json`), JSON.stringify({ prompt: p, turn: t, row }, null, 2));
  }
  return items;
}

const results = new Map<string, EvalItem[]>();
for (const c of configs) {
  mkdirSync(join(outDir, c), { recursive: true });
  console.log(`== ${c}`);
  const spentBefore = spent;
  const unmeasuredBefore = unmeasuredTurns;
  const items = await runConfig(c);
  results.set(c, items);
  writeFileSync(join(outDir, c, 'items.json'), JSON.stringify(items, null, 2));
  // Q14: one PUBLIC history row per config run (ids, pass, cost, TTFT, fingerprint; never answers). --no-history skips.
  if (!flag('no-history')) {
    const hp = historyPath(process.cwd(), 'ask-mindy-eval');
    appendHistory(hp, historyRow({
      suite: 'ask-mindy-eval', kind: 'model', config: c, sha: gitSha, at: new Date().toISOString(), runs_per_case: 1, stopped,
      fingerprint: fingerprints[c] ?? null,
      results: items.map((i) => ({
        // A chat or judge error is UNGRADED, never a fail.
        // A fallback-answered item is not the config under test: a FAIL, exactly as the shared ask-mindy suite records it.
        // Same id prefixes as this row's fingerprint (r10 / comp / bench), so results and fingerprint match by id.
        id: `${({ r10: 'r10', competition: 'comp', benchmark: 'bench' } as const)[i.suite]}:${i.id}`, pass: i.error || i.label === 'error' ? null : i.usage.fallback ? false : i.label === 'pass', failures: [], blocker: i.suite === 'r10', held_out: false, runs: 1, passes: i.label === 'pass' ? 1 : 0,
        // A trace with no token counts is an UNMEASURED cost, not $0.
        // Tokens priced at $0 (an unpriced model) are unmeasured too.
        cost_usd: isUnmeasuredUsage(i.usage) ? null : i.usage.cost_usd, ttft_ms: i.ttft_ms, latency_ms: i.total_ms, error: null,
      })),
    }, {
      // Spend excludes judge calls and counts an unmeasured turn as $0, so it is published only when neither happened.
      runSpendUsd: judge || unmeasuredTurns !== unmeasuredBefore ? null : spent - spentBefore,
    }));
    console.log(`   history: +1 row → ${hp}`);
  }
  const s = summarize(c, items);
  console.log(`   quality ${s.quality.score}/${s.quality.max} · $${s.cost.per_item_usd ?? '–'}/item · TTFT p50 ${s.ttft_ms.p50 ?? '–'} ms · errors ${s.errors} · fallbacks ${s.fallbacks} · spent so far $${spent.toFixed(4)}`);
  if (stopped) { console.warn(`STOPPED: ${stopped}`); break; }
}

const [baselineName] = configs;
const baseline = results.get(baselineName) ?? [];
const summaries = [...results.entries()].map(([c, items]) => summarize(c, items));
const verdicts = [...results.entries()].filter(([c]) => c !== baselineName).map(([c, items]) => applyPassRule(baseline, items, c));
// Longest output per model and step (#3331 ceilings): appended after the comparison, one block per config.
const longest = Object.fromEntries([...results.keys()].map((c) => [c, longestOutputs(tracedTurns.get(c) ?? [])]));
const longestMd = Object.entries(longest).map(([c, r]) => `\n**${c}**\n${longestOutputLines(r).map((l) => `- ${l}`).join('\n') || '- no turns'}`).join('\n');
const md = `# Ask Mindy eval (#2970)\n\nHost ${origin.origin} · baseline \`${baselineName}\` · suites ${suites.join(', ')} · judge ${judge ? 'on' : 'off'} · estimated spend ${unmeasuredTurns || judge ? `unknown ($${spent.toFixed(4)} measured chat${judge ? ', judge calls not counted' : ''}${unmeasuredTurns ? `, ${unmeasuredTurns} turn(s) unmeasured` : ''})` : `$${spent.toFixed(4)}`}${stopped ? ` · **STOPPED: ${stopped}**` : ''}\n\n${comparisonMarkdown(summaries, verdicts)}\n\n## Longest output (model-output-ceilings.json)\n${longestMd}\n`;
writeFileSync(join(outDir, 'report.md'), md);
// spent_usd is the run's spend only when every turn was measured; otherwise null (unknown), never a partial or $0.
writeFileSync(join(outDir, 'summary.json'), JSON.stringify({ baseline: baselineName, spent_usd: unmeasuredTurns || judge ? null : spent, judge_calls_excluded: judge, spent_measured_usd: spent, unmeasured_turns: unmeasuredTurns, stopped, summaries, verdicts, fingerprints, longest_output: longest }, null, 2));
console.log(`\n${md}\nOutput: ${outDir}`);
process.exit(stopped ? 3 : 0);
