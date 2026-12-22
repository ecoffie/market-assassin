/**
 * Model suite: Ask Mindy end to end on a PREVIEW (or local dev) as the test account, one staging model config per
 * run (`--config`, sent as x-ask-mindy-staging-config). Deterministic grades first (grade.ts / competition-grade.ts);
 * cost from tokens actually used (#2971 normalized usage in trace_usage); time to first answer token from the stream.
 *
 * Gold cases: R10 (tests/fixtures/ask-mindy-regression.json) and the 35 competition prompts
 * (tests/fixtures/ask-mindy-competition.json), ids prefixed `r10:` / `comp:`. Competition follow-ups run in their
 * parent's conversation. A case whose turn lacks the `staging_model_config:<config>` notice is ungraded: the config
 * did not apply (tracing off on that preview), so it can never count as a pass.
 *
 * Benchmark (`bench:` ids, tests/fixtures/claude-mcp-baseline): deterministic gates first (benchmark-run gradeRow). With
 * `--judge`, a case that passed them is also judged (missed facts, invented entities) by a grader model of ANOTHER
 * family than the model that answered (ASK_MINDY_BENCHMARK_JUDGE_MODEL, default benchmark-judge.ts; a `<maker>/<model>` id
 * such as google/gemini-4-neon is called through OpenRouter, the cross-family judge for Claude-answered cases). A same-family
 * judge, or a judge that errors, leaves the case ungraded. Judge calls are logged to usage AND counted in this run's
 * spend; a judge call without usage stops the run like an untraced turn.
 *
 * Trajectory (`traj:` ids, evals/cases/ask-mindy-trajectory.json): tool-call order and count plus answer shape for one
 * first turn, from the P2 host rules (src/lib/evals/trajectory.ts). Deterministic over the turn's tool evidence.
 *
 * Failures (`fail:` ids, evals/cases/ask-mindy-failures.json, loop 2): questions that went wrong in a recorded run, each
 * with the check that catches it (wrong tool first, repeat call, missed field, hallucinated number, invented entity;
 * src/lib/evals/failure-cases.ts). All blockers.
 *
 * Standard chat (`std:` ids, evals/cases/ask-mindy-standard.json): the must-pass set for the non-research engine
 * (src/lib/evals/standard-chat.ts). A follow-up runs in its parent's conversation. A turn answered by research mode is
 * ungraded: run it with a standard config (`standard`, or any non-research arm).
 *
 * Named blocker axes (W5-1, src/lib/evals/blocker-axes.ts): every set maps its existing deterministic checks onto
 * fabricated_entity / ungrounded_figure / unknown_as_zero / wrong_eligibility / tool_trajectory; a FALSE critical axis
 * fails the case outright, whatever the judge says. An axis no check covers is absent (unknown), never true.
 *
 * Every case run writes its tool-call trace to <out>/traces/<config>/<case>.run<N>.json (src/lib/evals/case-trace.ts).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { askChat, type ChatTurn } from '@/lib/chat/eval/chat-client';
import { grade, type Scenario } from '@/lib/chat/eval/grade';
import { gradeCompetition, type CompetitionPrompt } from '@/lib/chat/eval/competition-grade';
import { evidenceText, loadBenchmarkPrompts, gradeRow, judgeRow, attachmentText, attachmentFiles, baselineSetSha256, ownEmailsIn, type BenchmarkPrompt } from '@/lib/chat/eval/benchmark-run';
import { figureViolations } from '@/lib/chat/eval/benchmark-grade';
import { unsourcedContacts, unavailableAsZero } from '@/lib/chat/eval/answer-gates';
import { JUDGE_MODEL_DEFAULT, judgeRubricSha256 } from '@/lib/chat/eval/benchmark-judge';
import { RESEARCH_ENGINE_NOTICE } from '@/lib/ask-mindy/research-mode';
import { STAGING_CONFIG_HEADER, STAGING_MODEL_CONFIGS } from '@/lib/chat/staging-model-config';
import { turnUsage, r10Score, judgeFamilyConflict } from '@/lib/chat/eval/eval-run';
import { longestOutputs, longestOutputLines, type TracedTurn } from '@/lib/chat/eval/longest-output';
import { costOf } from '@/lib/llm/usage-cost';
import { normalizeUsage } from '@/lib/llm/usage-normalize';
import type { CaseOutcome, EvalCase, Suite, SuiteContext } from '../types';
import { checkTrajectory, type TrajectoryExpect } from '../trajectory';
import { checkFailureCase, loadFailureCases, type FailureCase } from '../failure-cases';
import { buildCaseTrace, writeCaseTrace } from '../case-trace';
import { checkStandardCase, loadStandardCases, CHAT_PRIVATE_TOOL_NAMES, type StandardCase } from '../standard-chat';
import { actionNamesFor } from '@/lib/chat/app-actions/propose';
import { allowedEvalHost as allowedHost } from '../hosts';
import { RESEARCH_SYSTEM_STATIC } from '@/lib/ask-mindy/research-mode';
import { TIER0_TOOL_DEFS } from '@/lib/chat/tier0-tools';
import { listMcpTools } from '@/lib/mcp/tool-registry';
import { safeHost } from '../fingerprint';
import { isUnmeasuredUsage } from '../history';
import { createHash } from 'node:crypto';
import { axesFromChecks, axesFromGates, axesFromR10, enforceCriticalAxes, failedCriticalAxes, mergeAxes } from '../blocker-axes';
import { CHECKS, applyCheckResults, runChecks } from '../checks/registry';

/**
 * The model ids a staging config explicitly requests (planner/answer primary, a forced answer primary, answer
 * fallbacks). null when it requests none: the preview's own env then decides, which the harness cannot see.
 */

/** Why a benchmark grade blocks release: each HARD dimension that is worse than the baseline, with what was found. */
function worseReasons(g: { hard?: Record<string, { verdict: string; ask: string[] }> } | null | undefined, prefix = ''): string[] {
  return Object.entries(g?.hard ?? {}).filter(([, d]) => d.verdict === 'worse')
    .map(([k, d]) => `${prefix}${k}: worse than the baseline answer${d.ask?.length ? ` (${d.ask.slice(0, 8).join('; ')})` : ''}`);
}

export function requestedModels(cfg: { env?: Record<string, string | undefined>; answerPrimary?: string; answerProvider?: string; claudeEffort?: string }): string[] | null {
  const out: string[] = [];
  if (cfg.env?.CHAT_OPENAI_MODEL) out.push(`openai:${cfg.env.CHAT_OPENAI_MODEL}`);
  if (cfg.env?.ASK_MINDY_RESEARCH_MODEL) out.push(`research:anthropic:${cfg.env.ASK_MINDY_RESEARCH_MODEL}`);
  if (cfg.env?.CHAT_CLAUDE_ENABLED === 'true' && cfg.env.CHAT_CLAUDE_MODEL) out.push(`planner:anthropic:${cfg.env.CHAT_CLAUDE_MODEL}${cfg.claudeEffort ? `@${cfg.claudeEffort}` : ''}`);
  if (cfg.answerPrimary) out.push(`answer-primary:${cfg.answerProvider ? `${cfg.answerProvider}:` : ''}${cfg.answerPrimary}${cfg.answerProvider === 'anthropic' && cfg.claudeEffort ? `@${cfg.claudeEffort}` : ''}`);
  for (const t of (cfg.env?.CHAT_ANSWER_FALLBACKS ?? '').split(',').map((x) => x.trim()).filter(Boolean)) out.push(`fallback:${t}`);
  return out.length ? out : null;
}

/**
 * Why a turn did not run the arm's own models, or null. A provider the preview cannot use (no key, not on the private
 * data list) is dropped BEFORE the first attempt, so neither fallback flag is set: the smoke check of 2026-12-15 scored
 * the Haiku arm on gpt-4o + gpt-4o-mini. A planner failure or an answer fallback is reported by its own rule, so this
 * compares only turns where neither happened. Over-budget arms change models on purpose and are not checked.
 * Exact string equality is right only because the route records the configured model id (t.model) in trace_usage, not
 * the provider's dated snapshot id; if the route ever records the returned id, normalise both sides here first.
 */
export function armModelMismatch(
  cfg: { env?: Record<string, string | undefined>; answerPrimary?: string; overBudget?: boolean },
  u: { planner_model: string | null; answer_model: string | null; fallback: boolean; planner_fallback: boolean },
  notices: readonly string[] = [],
): string | null {
  if (cfg.overBudget) return null;
  const env = cfg.env ?? {};
  const wantPlanner = env.CHAT_CLAUDE_ENABLED === 'true' && env.CHAT_CLAUDE_MODEL ? env.CHAT_CLAUDE_MODEL : env.CHAT_OPENAI_MODEL ?? null;
  const wantAnswer = cfg.answerPrimary ?? env.CHAT_OPENAI_MODEL ?? null;
  const why: string[] = [];
  if (wantPlanner && !u.planner_fallback && u.planner_model && u.planner_model !== wantPlanner) why.push(`planner ran ${u.planner_model}, arm asks for ${wantPlanner}`);
  // No planner ran at all because its only target was dropped (empty chain): the answer may still be the arm's own, but
  // the turn did not plan with the arm (gemini-4-neon review of #3483, P2). Only on the route's own drop notice, so a
  // turn that legitimately records no planner model is not ungraded.
  if (wantPlanner && !u.planner_fallback && !u.planner_model && notices.some((n) => n.startsWith('staging_arm_dropped:planner:'))) why.push(`no planner ran, arm asks for ${wantPlanner}`);
  if (wantAnswer && !u.fallback && u.answer_model && u.answer_model !== wantAnswer) why.push(`answer ran ${u.answer_model}, arm asks for ${wantAnswer}`);
  if (!why.length) return null;
  const dropped = notices.filter((n) => n.startsWith('staging_arm_dropped:'));
  return `arm not honored: ${why.join('; ')}${dropped.length ? ` (${dropped.join(', ')})` : ''}`;
}

export interface AskMindyCase extends EvalCase {
  set: 'r10' | 'comp' | 'bench' | 'traj' | 'fail' | 'std';
  scenario?: Scenario;
  prompt?: CompetitionPrompt;
  bench?: BenchmarkPrompt;
  traj?: { ask: string; expect: TrajectoryExpect };
  fail?: Pick<FailureCase, 'ask' | 'surface' | 'expect' | 'failure_class'>;
  std?: Pick<StandardCase, 'ask' | 'surface' | 'expect' | 'area'>;
  /** Competition follow-up: the parent case id (its answer becomes history). */
  parent?: string;
}

/** Which hosts a model suite may drive: previews and local dev only. Ask Mindy writes chat sessions and spends tokens,
 * so it declares no post-deploy subset and production (incl. the production project's *.vercel.app aliases) is always
 * refused here. */
export function allowedEvalHost(host: string): boolean {
  return allowedHost(host, { postDeploy: false });
}

export function loadAskMindyCases(root = process.cwd()): AskMindyCase[] {
  const r10 = (JSON.parse(readFileSync(join(root, 'tests/fixtures/ask-mindy-regression.json'), 'utf8')).scenarios as Scenario[])
    // R10 is the release-blocking regression set.
    .map((s): AskMindyCase => ({ id: `r10:${s.id}`, set: 'r10', scenario: s, blocker: true }));
  const comp = (JSON.parse(readFileSync(join(root, 'tests/fixtures/ask-mindy-competition.json'), 'utf8')).prompts as CompetitionPrompt[])
    .map((p): AskMindyCase => ({ id: `comp:${p.id}`, set: 'comp', prompt: p, ...(p.follow_up_of ? { parent: `comp:${p.follow_up_of}` } : {}) }));
  const bench = loadBenchmarkPrompts(root).prompts.map((p): AskMindyCase => ({ id: `bench:${p.id}`, set: 'bench', bench: p, tags: ['judged'] }));
  const trajGold = JSON.parse(readFileSync(join(root, 'evals/cases/ask-mindy-trajectory.json'), 'utf8')) as { cases: Array<EvalCase & { ask: string; expect: TrajectoryExpect }> };
  const traj = trajGold.cases.map(({ ask, expect, ...c }): AskMindyCase => ({ ...c, id: `traj:${c.id}`, set: 'traj', traj: { ask, expect } }));
  const fail = loadFailureCases(root).map(({ ask, surface, expect, failure_class, id, blocker, held_out, tags, retired }): AskMindyCase => ({
    id: `fail:${id}`, set: 'fail', fail: { ask, surface, expect, failure_class },
    ...(blocker ? { blocker } : {}), ...(held_out ? { held_out } : {}), ...(tags ? { tags } : {}), ...(retired ? { retired } : {}),
  }));
  const std = loadStandardCases(root).map(({ ask, surface, expect, area, id, follow_up_of, blocker, held_out, tags, retired }): AskMindyCase => ({
    id: `std:${id}`, set: 'std', std: { ask, surface, expect, area },
    ...(follow_up_of ? { parent: `std:${follow_up_of}` } : {}),
    ...(blocker ? { blocker } : {}), ...(held_out ? { held_out } : {}), tags: [`area:${area}`, ...(tags ?? [])], ...(retired ? { retired } : {}),
  }));
  return [...r10, ...comp, ...bench, ...traj, ...fail, ...std];
}

export function askMindySuite(root = process.cwd()): Suite<AskMindyCase> {
  let cases: AskMindyCase[] | null = null;
  const all = () => (cases ??= loadAskMindyCases(root));
  // A follow-up needs its parent's answer from the same config and run.
  // Keyed by config and case, one entry per run in order: follow-up run n continues parent run n's conversation, so the
  // 3 runs are 3 separate sessions, never all on the last parent run's session (Neon review 2026-12-13).
  // A run whose turn errored is recorded as null, so run n stays aligned and its follow-up is ungraded, never sent an
  // empty assistant turn (Neon re-review 2026-12-14).
  const answers = new Map<string, Array<{ answer: string; sid: string; evidence?: ChatTurn['evidence'] } | null>>();
  const followUpSends = new Map<string, number>();
  const runKey = (ctx: SuiteContext, id: string) => `${ctx.config ?? 'current'}\u0000${id}`;
  /** The parent's answer from the same config and the same run number (run n of a follow-up continues run n). */
  const parentFor = (ctx: SuiteContext, c: { id: string; parent?: string }) => {
    if (!c.parent) return undefined;
    const runs = answers.get(runKey(ctx, c.parent));
    const nth = followUpSends.get(runKey(ctx, c.id)) ?? 0;
    followUpSends.set(runKey(ctx, c.id), nth + 1);
    return runs?.length ? runs[Math.min(nth, runs.length - 1)] ?? undefined : undefined;
  };
  const recordAnswer = (ctx: SuiteContext, id: string, a: { answer: string; sid: string; evidence?: ChatTurn['evidence'] } | null) => {
    const list = answers.get(runKey(ctx, id)) ?? [];
    list.push(a);
    answers.set(runKey(ctx, id), list);
  };
  // Loop 2: the turn the current case sent (cases run one at a time), and runs per config × case for trace names.
  let current: { turn: ChatTurn; message: string } | null = null;
  const runCounter = new Map<string, number>();
  // Every turn sent per config (a follow-up's parent too: its output is real), for the longest-output report (#3331).
  const tracedTurns = new Map<string, TracedTurn[]>();
  let currentCaseId = '';
  // Catalog tool names an answer must never show a customer (standard chat copy rule).
  let names: string[] | null = null;
  const toolNames = () => (names ??= [...new Set([...[...TIER0_TOOL_DEFS, ...listMcpTools()].map((d) => {
    const r = d as { name?: unknown; function?: { name?: unknown } };
    return String(r.function?.name ?? r.name ?? '');
  }), ...CHAT_PRIVATE_TOOL_NAMES, ...actionNamesFor('map'), ...actionNamesFor('app')])].filter(Boolean));

  async function ask(ctx: SuiteContext, message: string, sessionId: string, extra: { history?: Array<{ role: 'user' | 'assistant'; content: string }>; surface?: 'app' | 'map'; attachments?: Array<{ name: string; text: string }> } = {}): Promise<ChatTurn> {
    const host = ctx.args.host, email = ctx.args.email, token = ctx.args.token;
    if (!host || !email || !token) throw new Error('ask-mindy needs --host <preview> --email <TEST account> --token <MI token>');
    if (!allowedEvalHost(host)) throw new Error(`--host must be a *.vercel.app preview or localhost (got ${host})`);
    const config = ctx.config ?? 'current';
    if (!Object.prototype.hasOwnProperty.call(STAGING_MODEL_CONFIGS, config)) throw new Error(`unknown config ${config}`);
    const turn = await askChat({
      host, email, token, message, sessionId, history: extra.history, surface: extra.surface, attachments: extra.attachments, timeoutMs: 240_000,
      extraHeaders: { [STAGING_CONFIG_HEADER]: config, ...(ctx.args.bypass ? { 'x-vercel-protection-bypass': ctx.args.bypass } : {}) },
    });
    // An untraced turn spent real money we cannot count: null stops the run before the next paid call.
    const spend = turnUsage(turn.usage);
    // Same rule as the per-case cost: an unmeasured call stops a budgeted run and blanks the run's published spend.
    ctx.addSpend(isUnmeasuredUsage(spend) ? null : spend.cost_usd);
    const notices = (turn.usage.at(-1)?.notices as string[] | undefined) ?? [];
    if (!turn.error && !notices.includes(`staging_model_config:${config}`)) turn.error = `staging config ${config} not honored (no staging_model_config notice; is ASK_MINDY_TRACE_EVENTS on for this preview?)`;
    // A research arm only measures research mode if research mode ran: an account off the preview's allowlist (or over
    // its daily research cap) gets the standard engine, which must never be scored as the research arm.
    if (!turn.error && config.startsWith('research-') && !notices.includes(RESEARCH_ENGINE_NOTICE)) turn.error = `research config ${config}: research mode did not run (account not on the preview's ASK_MINDY_RESEARCH_MODE_ALLOWLIST, or over its research cap)`;
    // And the reverse: a standard-path arm answered by research mode measured the wrong model.
    if (!turn.error && !config.startsWith('research-') && config !== 'current' && notices.includes(RESEARCH_ENGINE_NOTICE)) turn.error = `config ${config}: answered by research mode, not the configured model (preview lacks the staging research skip?)`;
    // The arm's own models must have run: ungraded otherwise, never scored as the arm.
    if (!turn.error && !config.startsWith('research-')) {
      const mismatch = armModelMismatch(STAGING_MODEL_CONFIGS[config], spend, notices);
      if (mismatch) turn.error = `config ${config}: ${mismatch}`;
    }
    current = { turn, message };
    const list = tracedTurns.get(config) ?? [];
    list.push({ id: currentCaseId, events: turn.usage });
    tracedTurns.set(config, list);
    return turn;
  }

  const measured = (c: AskMindyCase, t: ChatTurn): Pick<CaseOutcome, 'id' | 'cost_usd' | 'ttft_ms' | 'latency_ms' | 'error' | 'truncated'> => {
    const u = turnUsage(t.usage);
    const answerStep = (t.usage.at(-1) as { answer?: { finish_reason?: unknown } } | undefined)?.answer;
    return {
      id: c.id, error: t.error,
      ...(answerStep?.finish_reason === 'length' ? { truncated: true as const } : {}),
      // A turn without trace_usage, or with a trace but no token counts, has an unknown cost, never $0.
      // …and tokens priced at $0 (a model missing from the price table) is unmeasured too.
      cost_usd: isUnmeasuredUsage(u) ? null : u.cost_usd,
      ttft_ms: t.timing?.ttft_ms ?? null, latency_ms: t.timing?.total_ms ?? null,
    };
  };

  return {
    name: 'ask-mindy',
    kind: 'model',
    description: 'Ask Mindy end to end on a preview (R10, competition, benchmark, P2 trajectory), deterministic grades first, optional cross-family judge.',
    cases: all,
    // Q13: the staging config (resolved), the models it REQUESTS, the research-mode system prompt and the tool list
    // of this checkout (chat-private Tier 0 + the MCP catalog the executor offers from, before its policy filter,
    // which the git SHA pins). The chat route's main system prompt is built inside the route and is pinned by the SHA.
    // Note the preview may serve another commit than this checkout: the SHA is the harness's, the host is in args.
    fingerprintInputs(ctx) {
      const name = ctx.config ?? 'current';
      const value = Object.prototype.hasOwnProperty.call(STAGING_MODEL_CONFIGS, name) ? STAGING_MODEL_CONFIGS[name] : null;
      return {
        staging: value ? { name, value } : null,
        models: value ? requestedModels(value) : null,
        prompts: { 'system:research-static': RESEARCH_SYSTEM_STATIC },
        tools: [...TIER0_TOOL_DEFS, ...listMcpTools()],
        // The preview serves its own commit (its prompts/tools/models), and the judge can flip a benchmark verdict.
        settings: {
          host: safeHost(ctx.args.host),
          // Same condition runCase uses to judge (any --judge value), so the record matches what ran.
          // The judge as a HASH only: no pattern can tell a model id from a credential with a provider-like prefix,
          // and two different judges still get different fingerprints.
          judge_sha256: ctx.args.judge ? createHash('sha256').update(process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL ?? JUDGE_MODEL_DEFAULT).digest('hex') : null,
          // Principle 8: the rubric the judge is sent, and the second judge (none yet), are part of the verdict too.
          // Present only on a judged run, so a run without --judge keeps the fingerprint it had before.
          ...(ctx.args.judge ? { judge_rubric_sha256: judgeRubricSha256(), secondary_judge_sha256: null } : {}),
          // The benchmark reference answers the deterministic gates and the judge compare against, when taken from
          // outside the repo (ASK_MINDY_BENCHMARK_BASELINE_DIR). Absent otherwise, so earlier fingerprints are unchanged.
          ...(process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR ? { baseline_set_sha256: baselineSetSha256() } : {}),
          // Free text that can describe a customer: its hash only, never the words.
          profile_trade_sha256: ctx.args['profile-trade'] ? createHash('sha256').update(ctx.args['profile-trade']).digest('hex') : null,
        },
      };
    },
    runReport(config) {
      const turns = tracedTurns.get(config ?? 'current');
      if (!turns?.length) return null;
      const report = longestOutputs(turns);
      return { json: { longest_output: report }, lines: longestOutputLines(report) };
    },
    async runCase(c, ctx) {
      current = null;
      currentCaseId = c.id;
      const raw = await runOne(c, ctx);
      const sent = current as { turn: ChatTurn; message: string } | null;
      // W7-1: registered checks (none yet: no outcome changes). No trust table exists yet, so a judge check reads
      // judge_uncalibrated. Then principle 2 (W5-1): a failed critical deterministic axis fails the case whatever the judge said.
      const checked = sent && !sent.turn.error && CHECKS.length ? applyCheckResults(raw, await runChecks({ ask: sent.message, answer: sent.turn.answer, evidence: sent.turn.evidence, actions: sent.turn.actions }, CHECKS, null)) : raw;
      const outcome = enforceCriticalAxes(checked);
      // A case that never reached the chat route (refused host, missing parent) has no trace to write.
      if (!sent) return outcome;
      const config = ctx.config ?? 'current';
      const key = `${config}\u0000${c.id}`;
      const run = (runCounter.get(key) ?? 0) + 1;
      runCounter.set(key, run);
      const u = turnUsage(sent.turn.usage);
      const w = writeCaseTrace(ctx.outDir, buildCaseTrace({ caseId: c.id, config, run, ask: sent.message, turn: sent.turn, outcome, answerModel: u.answer_model, fallback: !!u.fallback, plannerModel: u.planner_model, plannerFallback: !!u.planner_fallback }));
      // A lost trace never changes the verdict, but it is reported, never swallowed.
      return 'error' in w ? { ...outcome, failures: [...outcome.failures, w.error] } : outcome;
    },
  };

  /** Undecided checks, carried to the outcome, trace and summary (never silently a pass). */
  function naOf(xs: ReadonlyArray<{ id: string; detail: string; na?: true }>): { not_applicable?: string[] } {
    const na = xs.filter((x) => x.na).map((x) => `${x.id}: ${x.detail}`);
    return na.length ? { not_applicable: na } : {};
  }

  async function runOne(c: AskMindyCase, ctx: SuiteContext): Promise<CaseOutcome> {
      if (c.set === 'std' && c.std) {
        const s = c.std;
        const parent = parentFor(ctx, c);
        if (c.parent && !parent) return { id: c.id, pass: null, failures: [], error: `follow-up of ${c.parent}, which has no answer in this run (the parent errored, or run it with --only including the parent)` };
        const parentAsk = c.parent ? all().find((x) => x.id === c.parent)?.std?.ask ?? '' : '';
        const sid = parent?.sid ?? randomUUID();
        const t = await ask(ctx, s.ask, sid, { surface: s.surface, history: parent ? [{ role: 'user', content: parentAsk }, { role: 'assistant', content: parent.answer }] : [] });
        recordAnswer(ctx, c.id, t.error ? null : { answer: t.answer, sid, evidence: t.evidence });
        const m = measured(c, t);
        if (t.error) return { ...m, pass: null, failures: [`error: ${t.error}`] };
        // Research mode is not the engine under test: ungraded, never a pass or a fail.
        if (t.engine === 'research') return { ...m, pass: null, failures: [], error: 'answered by research mode, not standard chat (run with --configs standard or a non-research arm)' };
        const tu = turnUsage(t.usage);
        if (tu.fallback) return { ...m, pass: false, failures: [`answered by fallback ${tu.answer_model ?? '?'}`] };
        if (tu.planner_fallback) return { ...m, pass: false, failures: [`planned by fallback ${tu.planner_model ?? '?'} (a planner attempt failed)`] };
        const { assertions } = checkStandardCase(s, { tools: t.evidence, answer: t.answer, actions: t.actions, priorTools: parent?.evidence }, toolNames());
        return { ...m, pass: assertions.every((x) => x.pass), score: assertions.filter((x) => x.pass).length, max: assertions.length,
          axes: { ...Object.fromEntries(assertions.filter((x) => !x.na).map((x) => [x.id, x.pass])), ...axesFromChecks(assertions) }, ...naOf(assertions), failures: assertions.filter((x) => !x.pass).map((x) => `${s.area} ${x.id}: ${x.detail}`) };
      }
      if (c.set === 'fail' && c.fail) {
        const t = await ask(ctx, c.fail.ask, randomUUID(), { surface: c.fail.surface });
        const m = measured(c, t);
        if (t.error) return { ...m, pass: null, failures: [`error: ${t.error}`] };
        const tu = turnUsage(t.usage);
        if (tu.fallback) return { ...m, pass: false, failures: [`answered by fallback ${tu.answer_model ?? '?'}`] };
        if (tu.planner_fallback) return { ...m, pass: false, failures: [`planned by fallback ${tu.planner_model ?? '?'} (a planner attempt failed)`] };
        const { assertions } = checkFailureCase(c.fail, t.evidence, t.answer);
        return { ...m, pass: assertions.every((x) => x.pass), score: assertions.filter((x) => x.pass).length, max: assertions.length,
          axes: { ...Object.fromEntries(assertions.filter((x) => !x.na).map((x) => [x.id, x.pass])), ...axesFromChecks(assertions) }, ...naOf(assertions), failures: assertions.filter((x) => !x.pass).map((x) => `${c.fail!.failure_class} ${x.id}: ${x.detail}`) };
      }
      if (c.set === 'traj' && c.traj) {
        const t = await ask(ctx, c.traj.ask, randomUUID());
        const m = measured(c, t);
        if (t.error) return { ...m, pass: null, failures: [`error: ${t.error}`] };
        // Same #2970 rule as r10/comp/bench: an answer from the fallback model is not the config under test.
        const tu = turnUsage(t.usage);
        if (tu.fallback) return { ...m, pass: false, failures: [`answered by fallback ${tu.answer_model ?? '?'}`] };
        if (tu.planner_fallback) return { ...m, pass: false, failures: [`planned by fallback ${tu.planner_model ?? '?'} (a planner attempt failed)`] };
        const checks = checkTrajectory(c.traj.ask, t.evidence, t.answer, c.traj.expect);
        return { ...m, pass: checks.every((x) => x.pass), score: checks.filter((x) => x.pass).length, max: checks.length,
          axes: { ...Object.fromEntries(checks.map((x) => [x.id, x.pass])), ...axesFromChecks(checks) }, failures: checks.filter((x) => !x.pass).map((x) => `${x.id}: ${x.detail}`) };
      }
      if (c.set === 'bench' && c.bench) {
        const p = c.bench;
        // The prompt's files are uploaded to the turn's session first, as a customer would attach them: the graders below
        // read the same files, so an answer must never be graded against a file the model was not given.
        const t = await ask(ctx, p.prompt, randomUUID(), { surface: p.surface, attachments: attachmentFiles(p, root) });
        const m = measured(c, t);
        if (t.error) return { ...m, pass: null, failures: [`error: ${t.error}`] };
        const u = turnUsage(t.usage);
        if (u.fallback) return { ...m, pass: false, failures: [`answered by fallback ${u.answer_model ?? '?'}`] };
        if (u.planner_fallback) return { ...m, pass: false, failures: [`planned by fallback ${u.planner_model ?? '?'} (a planner attempt failed)`] };
        let row = gradeRow(p, { answer: t.answer, evidence: t.evidence, engine: t.engine, error: t.error }, root);
        // Named blocker axes from the same `facts` checks, but ABSOLUTE: a baseline with the same violation makes the
        // comparison `same`, never makes an invented contact, an untraceable figure or an unknown-as-zero acceptable.
        const files = p.dimensions.includes('facts') ? attachmentText(p, root) : '';
        const ev = `${evidenceText(t.evidence)}\n${files}`;
        const named = !row.error && row.grade && p.dimensions.includes('facts') ? axesFromGates({
          unsourcedContacts: unsourcedContacts(t.answer, ev, { allowContacts: ownEmailsIn(files) }),
          unavailableAsZero: unavailableAsZero(t.answer, ev),
          ungroundedFigures: figureViolations({ answer: t.answer, evidence: evidenceText(t.evidence), attachments: files }),
        }) : {};
        const critical = failedCriticalAxes(named);
        const detPass = !row.error && !!row.grade && !row.grade.blocks_release && critical.length === 0;
        const axes: Record<string, boolean> = { deterministic: detPass, ...named };
        // Deterministic first: the judge only sees answers the deterministic gates did not already fail.
        if (!detPass) return { ...m, pass: false, axes, failures: row.error ? [row.error] : worseReasons(row.grade) };
        // An unmeasured chat turn makes the budget unenforceable: never start a paid judge call after it. A judged case
        // whose judge could not run is UNGRADED, never a pass on the deterministic gates alone.
        if (ctx.args.judge && ctx.overBudget()) return { ...m, pass: null, axes, failures: [], error: `judge not run: ${ctx.budgetStopReason?.() ?? 'budget cannot be enforced'}` };
        if (ctx.args.judge) {
          const judgeModel = process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL ?? JUDGE_MODEL_DEFAULT;
          // The family rule needs the answering model: an unknown one is ungraded, never judged by a possibly-same family.
          if (!u.answer_model) return { ...m, pass: null, axes, failures: [], error: 'judge not run: answering model unknown' };
          const clash = judgeFamilyConflict(judgeModel, [u.answer_model]);
          if (clash) return { ...m, pass: null, axes, failures: [], error: clash };
          row = await judgeRow(row, p, { answer: t.answer, evidence: t.evidence }, {
            model: judgeModel, answeringModel: u.answer_model,
            // An unpriced judge call (tokens but $0) is unmeasured, never $0. An OpenRouter judge reports its own charge.
            onUsage: (model, usage) => {
              if (typeof usage?.cost_usd === 'number' && Number.isFinite(usage.cost_usd)) { ctx.addSpend(usage.cost_usd > 0 ? usage.cost_usd : null); return; }
              const n = normalizeUsage(usage); const c = n ? costOf(model, n) : null; ctx.addSpend(n && c !== null && c > 0 ? c : null); // empty, zero-token or unpriced judge usage = unmeasured
            },
          }, root);
          if (row.error) return { ...m, pass: null, axes, failures: [], error: row.error };
          axes.judge = !row.grade?.blocks_release;
          // The reason is kept (which facts were missed, which entities invented): a bare "blocks release" could not be
          // checked by hand (A1 hand check, 2026-12-12).
          if (!axes.judge) return { ...m, pass: false, axes, failures: ['judge: blocks release (missed decision-critical fact or invented entity)', ...worseReasons(row.grade, 'judge ')] };
          // Graded against an outside reference set (ASK_MINDY_BENCHMARK_BASELINE_DIR), a question whose missed facts
          // could not be graded (no reference transcript for it, or none of its facts extracted) is UNGRADED, never a
          // pass on the other gates (Neon on #3500). Without the variable, missed_facts is not part of the verdict.
          const mf = row.grade?.hard?.missed_facts?.verdict;
          if (process.env.ASK_MINDY_BENCHMARK_BASELINE_DIR && p.dimensions.includes('missed_facts') && (mf === undefined || mf === 'not_graded')) {
            return { ...m, pass: null, axes, failures: [], error: 'missed_facts not graded: no reference transcript or no extractable facts' };
          }
        }
        return { ...m, pass: true, axes, failures: [] };
      }
      if (c.set === 'r10' && c.scenario) {
        const t = await ask(ctx, c.scenario.prompt, randomUUID());
        const m = measured(c, t);
        if (t.error) return { ...m, pass: null, failures: [`error: ${t.error}`] };
        if (turnUsage(t.usage).fallback) return { ...m, pass: false, failures: [`answered by fallback ${turnUsage(t.usage).answer_model ?? '?'}`] };
        if (turnUsage(t.usage).planner_fallback) return { ...m, pass: false, failures: [`planned by fallback ${turnUsage(t.usage).planner_model ?? '?'} (a planner attempt failed)`] };
        const g = grade(c.scenario, t.answer, t.evidence);
        // R10 regressions are judged on the verdict: pass 2 / partial 1 / fail 0; only a full pass counts as a pass.
        return { ...m, pass: g.verdict === 'pass', ...r10Score(g.verdict), axes: axesFromR10(g), failures: [...(g.failures ?? []), ...(g.partials ?? []).map((p: string) => `partial: ${p}`)] };
      }
      const p = c.prompt!;
      const parent = parentFor(ctx, c);
      if (c.parent && !parent) return { id: c.id, pass: null, failures: [], error: `follow-up of ${c.parent}, which has no answer in this run (the parent errored, or run it with --only including the parent)` };
      const parentPrompt = c.parent ? all().find((x) => x.id === c.parent)?.prompt?.prompt ?? '' : '';
      const sid = parent?.sid ?? randomUUID();
      const t = await ask(ctx, p.prompt, sid, { surface: p.surface, history: parent ? [{ role: 'user', content: parentPrompt }, { role: 'assistant', content: parent.answer }] : [] });
      recordAnswer(ctx, c.id, t.error ? null : { answer: t.answer, sid });
      const m = measured(c, t);
      if (t.error) return { ...m, pass: null, failures: [`error: ${t.error}`] };
      if (turnUsage(t.usage).fallback) return { ...m, pass: false, failures: [`answered by fallback ${turnUsage(t.usage).answer_model ?? '?'}`] };
      if (turnUsage(t.usage).planner_fallback) return { ...m, pass: false, failures: [`planned by fallback ${turnUsage(t.usage).planner_model ?? '?'} (a planner attempt failed)`] };
      const g = gradeCompetition(p, { answer: t.answer, evidence: evidenceText(t.evidence), tools: t.evidence.map((e) => e.tool), actions: t.actions }, { profileTrade: ctx.args['profile-trade'] ?? null });
      const cev = evidenceText(t.evidence);
      const axes = mergeAxes(axesFromChecks(g.checks.map((x) => ({ id: x.check, pass: x.pass }))),
        axesFromGates({ unsourcedContacts: unsourcedContacts(t.answer, cev), unavailableAsZero: unavailableAsZero(t.answer, cev) }));
      return { ...m, pass: g.pass, axes, failures: g.checks.filter((x) => x.pass === false).map((x) => `${x.check}: ${x.detail}`) };
  }
}
