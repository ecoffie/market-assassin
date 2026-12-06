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
 * family than the model that answered (ASK_MINDY_BENCHMARK_JUDGE_MODEL, default benchmark-judge.ts). A same-family
 * judge, or a judge that errors, leaves the case ungraded. Judge calls are logged to usage AND counted in this run's
 * spend; a judge call without usage stops the run like an untraced turn.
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
import type { CaseOutcome, EvalCase, Suite, SuiteContext } from '../types';

export interface AskMindyCase extends EvalCase {
  set: 'r10' | 'comp' | 'bench';
  scenario?: Scenario;
  prompt?: CompetitionPrompt;
  bench?: BenchmarkPrompt;
  /** Competition follow-up: the parent case id (its answer becomes history). */
  parent?: string;
}

/**
 * Which hosts a model suite may drive: previews and local dev only (never production).
 * The production project's own stable *.vercel.app aliases serve production, not a preview, so they are refused like
 * getmindy.ai. (An immutable per-deployment URL of a production deploy cannot be told apart by name: use the preview
 * URL of the PR's own branch.)
 */
export const PRODUCTION_VERCEL_ALIASES: readonly string[] = [
  'market-assassin.vercel.app',
  'market-assassin-eric-coffies-projects.vercel.app',
  'market-assassin-git-main-eric-coffies-projects.vercel.app',
];

export function allowedEvalHost(host: string): boolean {
  try {
    const u = new URL(host);
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true;
    return u.protocol === 'https:' && u.hostname.endsWith('.vercel.app') && !PRODUCTION_VERCEL_ALIASES.includes(u.hostname);
  } catch { return false; }
}

export function loadAskMindyCases(root = process.cwd()): AskMindyCase[] {
  const r10 = (JSON.parse(readFileSync(join(root, 'tests/fixtures/ask-mindy-regression.json'), 'utf8')).scenarios as Scenario[])
    // R10 is the release-blocking regression set.
    .map((s): AskMindyCase => ({ id: `r10:${s.id}`, set: 'r10', scenario: s, blocker: true }));
  const comp = (JSON.parse(readFileSync(join(root, 'tests/fixtures/ask-mindy-competition.json'), 'utf8')).prompts as CompetitionPrompt[])
    .map((p): AskMindyCase => ({ id: `comp:${p.id}`, set: 'comp', prompt: p, ...(p.follow_up_of ? { parent: `comp:${p.follow_up_of}` } : {}) }));
  const bench = loadBenchmarkPrompts(root).prompts.map((p): AskMindyCase => ({ id: `bench:${p.id}`, set: 'bench', bench: p, tags: ['judged'] }));
  return [...r10, ...comp, ...bench];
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
    ctx.addSpend(spend.missing ? null : spend.cost_usd);
    const notices = (turn.usage.at(-1)?.notices as string[] | undefined) ?? [];
    if (!turn.error && !notices.includes(`staging_model_config:${config}`)) turn.error = `staging config ${config} not honored (no staging_model_config notice; is ASK_MINDY_TRACE_EVENTS on for this preview?)`;
    return turn;
  }

  const measured = (c: AskMindyCase, t: ChatTurn): Pick<CaseOutcome, 'id' | 'cost_usd' | 'ttft_ms' | 'latency_ms' | 'error' | 'models'> => {
    const u = turnUsage(t.usage);
    return {
      id: c.id, error: t.error,
      // A turn without trace_usage has an unknown cost, never $0.
      cost_usd: u.missing ? null : u.cost_usd,
      ttft_ms: t.timing?.ttft_ms ?? null, latency_ms: t.timing?.total_ms ?? null,
      // Observed models (run fingerprint): what the planner and answer steps actually ran on.
      models: [u.planner_model, u.answer_model].filter((m): m is string => !!m),
    };
  };

  return {
    name: 'ask-mindy',
    kind: 'model',
    description: 'Ask Mindy end to end on a preview (R10 + competition + benchmark), deterministic grades first, optional cross-family judge.',
    cases: all,
    // Run fingerprint: the config's declared models and definition, each case's exact prompt, and the MCP tool
    // catalog at this commit (the preview should be built from the same SHA; observed models confirm what ran).
    async fingerprint(config) {
      const name = config ?? 'current';
      const def = Object.prototype.hasOwnProperty.call(STAGING_MODEL_CONFIGS, name) ? STAGING_MODEL_CONFIGS[name] : null;
      const { listMcpTools } = await import('@/lib/mcp/tool-registry');
      return {
        models: declaredModels(def),
        configDefinition: def ? { name, ...def } : { name, unknown: true },
        prompts: Object.fromEntries(all().map((c) => [c.id, askMindyPromptText(c)])),
        tools: listMcpTools(),
      };
    },
    async runCase(c, ctx) {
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
        if (ctx.args.judge) {
          const judgeModel = process.env.ASK_MINDY_BENCHMARK_JUDGE_MODEL ?? JUDGE_MODEL_DEFAULT;
          const clash = judgeFamilyConflict(judgeModel, [u.answer_model]);
          if (clash) return { ...m, pass: null, axes, failures: [], error: clash };
          row = await judgeRow(row, p, { answer: t.answer, evidence: t.evidence }, {
            model: judgeModel, answeringModel: u.answer_model,
            onUsage: (model, usage) => { const n = normalizeUsage(usage); ctx.addSpend(n ? costOf(model, n) : null); },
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
}

/** The exact text a case sends (follow-ups also send their parent's text, which has its own hash). */
export function askMindyPromptText(c: AskMindyCase): string {
  if (c.set === 'bench') return c.bench?.prompt ?? '';
  if (c.set === 'r10') return c.scenario?.prompt ?? '';
  return c.prompt?.prompt ?? '';
}

/** Model ids a staging config names explicitly; '(deployment default)' when it names none (observed models then tell). */
export function declaredModels(def: (typeof STAGING_MODEL_CONFIGS)[string] | null): string[] {
  if (!def) return [];
  const out: string[] = [];
  if (def.env.CHAT_OPENAI_MODEL) out.push(def.env.CHAT_OPENAI_MODEL);
  if (def.answerPrimary) out.push(def.answerPrimary);
  for (const f of (def.env.CHAT_ANSWER_FALLBACKS ?? '').split(',').map((x) => x.trim()).filter(Boolean)) out.push(f);
  return out.length ? out : ['(deployment default)'];
}
