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
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { askChat, type ChatTurn } from '@/lib/chat/eval/chat-client';
import { grade, type Scenario } from '@/lib/chat/eval/grade';
import { gradeCompetition, type CompetitionPrompt } from '@/lib/chat/eval/competition-grade';
import { evidenceText, loadBenchmarkPrompts, gradeRow, judgeRow, type BenchmarkPrompt } from '@/lib/chat/eval/benchmark-run';
import { JUDGE_MODEL_DEFAULT } from '@/lib/chat/eval/benchmark-judge';
import { STAGING_CONFIG_HEADER, STAGING_MODEL_CONFIGS } from '@/lib/chat/staging-model-config';
import { turnUsage, r10Score, judgeFamilyConflict } from '@/lib/chat/eval/eval-run';
import { costOf } from '@/lib/llm/usage-cost';
import { normalizeUsage } from '@/lib/llm/usage-normalize';
import type { CaseOutcome, CaseTrace, EvalCase, Suite, SuiteContext } from '../types';
import { checkTrajectory, type TrajectoryExpect } from '../trajectory';
import { allowedEvalHost as allowedHost } from '../hosts';
import { RESEARCH_SYSTEM_STATIC } from '@/lib/ask-mindy/research-mode';
import { TIER0_TOOL_DEFS } from '@/lib/chat/tier0-tools';
import { listMcpTools } from '@/lib/mcp/tool-registry';
import { safeHost } from '../fingerprint';
import { isUnmeasuredUsage } from '../history';
import { createHash } from 'node:crypto';

/**
 * The model ids a staging config explicitly requests (planner/answer primary, a forced answer primary, answer
 * fallbacks). null when it requests none: the preview's own env then decides, which the harness cannot see.
 */
export function requestedModels(cfg: { env?: Record<string, string | undefined>; answerPrimary?: string; answerProvider?: string; claudeEffort?: string }): string[] | null {
  const out: string[] = [];
  if (cfg.env?.CHAT_OPENAI_MODEL) out.push(`openai:${cfg.env.CHAT_OPENAI_MODEL}`);
  if (cfg.env?.ASK_MINDY_RESEARCH_MODEL) out.push(`research:anthropic:${cfg.env.ASK_MINDY_RESEARCH_MODEL}`);
  if (cfg.env?.CHAT_CLAUDE_ENABLED === 'true' && cfg.env.CHAT_CLAUDE_MODEL) out.push(`planner:anthropic:${cfg.env.CHAT_CLAUDE_MODEL}${cfg.claudeEffort ? `@${cfg.claudeEffort}` : ''}`);
  if (cfg.answerPrimary) out.push(`answer-primary:${cfg.answerProvider ? `${cfg.answerProvider}:` : ''}${cfg.answerPrimary}${cfg.answerProvider === 'anthropic' && cfg.claudeEffort ? `@${cfg.claudeEffort}` : ''}`);
  for (const t of (cfg.env?.CHAT_ANSWER_FALLBACKS ?? '').split(',').map((x) => x.trim()).filter(Boolean)) out.push(`fallback:${t}`);
  return out.length ? out : null;
}

export interface AskMindyCase extends EvalCase {
  set: 'r10' | 'comp' | 'bench' | 'traj';
  scenario?: Scenario;
  prompt?: CompetitionPrompt;
  bench?: BenchmarkPrompt;
  traj?: { ask: string; expect: TrajectoryExpect };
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
  return [...r10, ...comp, ...bench, ...traj];
}

export function askMindySuite(root = process.cwd()): Suite<AskMindyCase> {
  let cases: AskMindyCase[] | null = null;
  const all = () => (cases ??= loadAskMindyCases(root));
  // A follow-up needs its parent's answer from the same config and run.
  const answers = new Map<string, { answer: string; sid: string }>();

  async function ask(ctx: SuiteContext, message: string, sessionId: string, extra: { history?: Array<{ role: 'user' | 'assistant'; content: string }>; surface?: 'app' | 'map' } = {}): Promise<ChatTurn> {
    const host = ctx.args.host, email = ctx.args.email, token = ctx.args.token;
    if (!host || !email || !token) throw new Error('ask-mindy needs --host <preview> --email <TEST account> --token <MI token>');
    if (!allowedEvalHost(host)) throw new Error(`--host must be a *.vercel.app preview or localhost (got ${host})`);
    const config = ctx.config ?? 'current';
    if (!Object.prototype.hasOwnProperty.call(STAGING_MODEL_CONFIGS, config)) throw new Error(`unknown config ${config}`);
    const turn = await askChat({
      host, email, token, message, sessionId, history: extra.history, surface: extra.surface, timeoutMs: 240_000,
      extraHeaders: { [STAGING_CONFIG_HEADER]: config, ...(ctx.args.bypass ? { 'x-vercel-protection-bypass': ctx.args.bypass } : {}) },
    });
    // An untraced turn spent real money we cannot count: null stops the run before the next paid call.
    const spend = turnUsage(turn.usage);
    // Same rule as the per-case cost: an unmeasured call stops a budgeted run and blanks the run's published spend.
    ctx.addSpend(isUnmeasuredUsage(spend) ? null : spend.cost_usd);
    const notices = (turn.usage.at(-1)?.notices as string[] | undefined) ?? [];
    if (!turn.error && !notices.includes(`staging_model_config:${config}`)) turn.error = `staging config ${config} not honored (no staging_model_config notice; is ASK_MINDY_TRACE_EVENTS on for this preview?)`;
    lastAsked = traceOfTurn(message, extra.history ?? [], turn);
    return turn;
  }
  /** The turn the current case asked (one ask per case run), for the harness's per-case trace. */
  let lastAsked: CaseTrace | null = null;

  const measured = (c: AskMindyCase, t: ChatTurn): Pick<CaseOutcome, 'id' | 'cost_usd' | 'ttft_ms' | 'latency_ms' | 'error'> => {
    const u = turnUsage(t.usage);
    return {
      id: c.id, error: t.error,
      // A turn without trace_usage, or with a trace but no token counts, has an unknown cost, never $0.
      // …and tokens priced at $0 (a model missing from the price table) is unmeasured too.
      cost_usd: isUnmeasuredUsage(u) ? null : u.cost_usd,
      ttft_ms: t.timing?.ttft_ms ?? null, latency_ms: t.timing?.total_ms ?? null,
    };
  };

  const suite: Suite<AskMindyCase> = {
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
          // Free text that can describe a customer: its hash only, never the words.
          profile_trade_sha256: ctx.args['profile-trade'] ? createHash('sha256').update(ctx.args['profile-trade']).digest('hex') : null,
        },
      };
    },
    async runCase(c, ctx) {
      if (c.set === 'traj' && c.traj) {
        const t = await ask(ctx, c.traj.ask, randomUUID());
        const m = measured(c, t);
        if (t.error) return { ...m, pass: null, failures: [`error: ${t.error}`] };
        // Same #2970 rule as r10/comp/bench: an answer from the fallback model is not the config under test.
        const tu = turnUsage(t.usage);
        if (tu.fallback) return { ...m, pass: false, failures: [`answered by fallback ${tu.answer_model ?? '?'}`] };
        const checks = checkTrajectory(c.traj.ask, t.evidence, t.answer, c.traj.expect);
        return { ...m, pass: checks.every((x) => x.pass), score: checks.filter((x) => x.pass).length, max: checks.length,
          axes: Object.fromEntries(checks.map((x) => [x.id, x.pass])), failures: checks.filter((x) => !x.pass).map((x) => `${x.id}: ${x.detail}`) };
      }
      if (c.set === 'bench' && c.bench) {
        const p = c.bench;
        const t = await ask(ctx, p.prompt, randomUUID(), { surface: p.surface });
        const m = measured(c, t);
        if (t.error) return { ...m, pass: null, failures: [`error: ${t.error}`] };
        const u = turnUsage(t.usage);
        if (u.fallback) return { ...m, pass: false, failures: [`answered by fallback ${u.answer_model ?? '?'}`] };
        let row = gradeRow(p, { answer: t.answer, evidence: t.evidence, engine: t.engine, error: t.error }, root);
        const detPass = !row.error && !!row.grade && !row.grade.blocks_release;
        const axes: Record<string, boolean> = { deterministic: detPass };
        // Deterministic first: the judge only sees answers the deterministic gates did not already fail.
        if (!detPass) return { ...m, pass: false, axes, failures: row.error ? [row.error] : Object.entries(row.grade?.hard ?? {}).filter(([, d]) => d.verdict === 'worse').map(([k]) => `${k}: worse than the baseline answer`) };
        // An unmeasured chat turn makes the budget unenforceable: never start a paid judge call after it. A judged case
        // whose judge could not run is UNGRADED, never a pass on the deterministic gates alone.
        if (ctx.args.judge && ctx.overBudget()) return { ...m, pass: null, axes, failures: [], error: `judge not run: ${ctx.budgetStopReason?.() ?? 'budget cannot be enforced'}` };
        if (ctx.args.judge) {
          const judgeModel = process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL ?? JUDGE_MODEL_DEFAULT;
          const clash = judgeFamilyConflict(judgeModel, [u.answer_model]);
          if (clash) return { ...m, pass: null, axes, failures: [], error: clash };
          row = await judgeRow(row, p, { answer: t.answer, evidence: t.evidence }, {
            model: judgeModel, answeringModel: u.answer_model,
            // An unpriced judge call (tokens but $0) is unmeasured, never $0. An OpenRouter judge reports its own charge.
            onUsage: (model, usage) => {
              if (typeof usage?.cost_usd === 'number') { ctx.addSpend(usage.cost_usd > 0 ? usage.cost_usd : null); return; }
              const n = normalizeUsage(usage); const c = n ? costOf(model, n) : null; ctx.addSpend(n && c !== null && c > 0 ? c : null); // empty, zero-token or unpriced judge usage = unmeasured
            },
          }, root);
          if (row.error) return { ...m, pass: null, axes, failures: [], error: row.error };
          axes.judge = !row.grade?.blocks_release;
          if (!axes.judge) return { ...m, pass: false, axes, failures: ['judge: blocks release (missed decision-critical fact or invented entity)'] };
        }
        return { ...m, pass: true, axes, failures: [] };
      }
      if (c.set === 'r10' && c.scenario) {
        const t = await ask(ctx, c.scenario.prompt, randomUUID());
        const m = measured(c, t);
        if (t.error) return { ...m, pass: null, failures: [`error: ${t.error}`] };
        if (turnUsage(t.usage).fallback) return { ...m, pass: false, failures: [`answered by fallback ${turnUsage(t.usage).answer_model ?? '?'}`] };
        const g = grade(c.scenario, t.answer, t.evidence);
        // R10 regressions are judged on the verdict: pass 2 / partial 1 / fail 0; only a full pass counts as a pass.
        return { ...m, pass: g.verdict === 'pass', ...r10Score(g.verdict), failures: [...(g.failures ?? []), ...(g.partials ?? []).map((p: string) => `partial: ${p}`)] };
      }
      const p = c.prompt!;
      const parent = c.parent ? answers.get(c.parent) : undefined;
      if (c.parent && !parent) return { id: c.id, pass: null, failures: [], error: `follow-up of ${c.parent}, which has no answer in this run (run it with --only including the parent)` };
      const parentPrompt = c.parent ? all().find((x) => x.id === c.parent)?.prompt?.prompt ?? '' : '';
      const sid = parent?.sid ?? randomUUID();
      const t = await ask(ctx, p.prompt, sid, { surface: p.surface, history: parent ? [{ role: 'user', content: parentPrompt }, { role: 'assistant', content: parent.answer }] : [] });
      answers.set(c.id, { answer: t.answer, sid });
      const m = measured(c, t);
      if (t.error) return { ...m, pass: null, failures: [`error: ${t.error}`] };
      if (turnUsage(t.usage).fallback) return { ...m, pass: false, failures: [`answered by fallback ${turnUsage(t.usage).answer_model ?? '?'}`] };
      const g = gradeCompetition(p, { answer: t.answer, evidence: evidenceText(t.evidence), tools: t.evidence.map((e) => e.tool), actions: t.actions }, { profileTrade: ctx.args['profile-trade'] ?? null });
      return { ...m, pass: g.pass, failures: g.checks.filter((x) => x.pass === false).map((x) => `${x.check}: ${x.detail}`) };
    },
  };
  // Loop 2 step 1: every run that asked a question carries the turn it got, so the harness can save it (re-judge
  // without a new answer call). A run that asked nothing (an orphaned follow-up) carries none.
  const gradeCase = suite.runCase.bind(suite);
  suite.runCase = async (c, ctx) => {
    lastAsked = null;
    const out = await gradeCase(c, ctx);
    return lastAsked ? { ...out, trace: lastAsked } : out;
  };
  return suite;
}

/** The trace of one asked turn: what was sent, every tool call with its arguments and result excerpt, the answer. */
export function traceOfTurn(message: string, history: Array<{ role: 'user' | 'assistant'; content: string }>, t: ChatTurn): CaseTrace {
  return {
    turns: [...history, { role: 'user', content: message }],
    tool_calls: t.evidence.map((e) => ({ tool: e.tool, status: e.status, error_category: e.error_category ?? null, args: e.args ?? null, result_excerpt: e.result_excerpt, truncated: e.truncated })),
    answer: t.answer,
    meta: { engine: t.engine, actions: t.actions, error: t.error, usage: t.usage, timing: t.timing ?? null },
  };
}
