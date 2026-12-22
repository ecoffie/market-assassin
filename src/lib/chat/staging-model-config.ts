/**
 * Preview-only model configuration selector for the B2 staging acceptance run.
 *
 * Lets one preview build compare model configurations per request (no rebuild, no env change)
 * through the `x-ask-mindy-staging-config` header. It is honored ONLY when the route's
 * TRACE_EVENTS gate is on, and that gate is false on production by construction
 * (`ASK_MINDY_TRACE_EVENTS === 'true' && VERCEL_ENV !== 'production'`). Only the named
 * configurations below can be selected; any other value is ignored.
 *
 * `answerPrimary` deliberately names a model that does not exist, so the provider returns a
 * real error and the route's REAL fallback path is exercised end to end.
 */
import { DEFAULT_ANSWER_FALLBACK, type ReasoningEffort } from './planner-config';
import type { ClaudeEffort } from './anthropic-answer';

export const STAGING_CONFIG_HEADER = 'x-ask-mindy-staging-config';
export const FORCED_FAILURE_MODEL = 'mindy-staging-forced-failure';

export interface StagingModelConfig {
  /** Env overlay read by resolvePlannerChain / resolveAnswerChain. */
  env: Record<string, string>;
  /** Override for the answer chain's first model (planner is unaffected). */
  answerPrimary?: string;
  /** Treat the request as an over-budget user's (planner + answer = LLM_OPENAI_MODEL || gpt-4o-mini). */
  overBudget?: boolean;
  /**
   * Eval (#2970): reasoning effort for the ANSWER step only, on a reasoning-family model. The planner keeps 'none'
   * (gpt-6-luna function calling on Chat Completions works only with 'none'). Absent = 'none', as in production.
   */
  answerReasoningEffort?: ReasoningEffort;
  /**
   * Reasoning effort for the PLANNER (tool rounds) on a reasoning-family model. Absent = 'none', as in production.
   * GPT-6.2 Sol rejects 'none' (Eric 2026-12-22), so its arm sets this.
   */
  plannerReasoningEffort?: ReasoningEffort;
  /**
   * Eval (#2970, step 2D caching): skip the per-turn intent filter (filterToolsForTurn) so the planner sees the same
   * offered tool list, in the same order, on every turn: a stable prompt prefix for provider caching. Policy and
   * phase filters still apply. Measures cached tokens against the default; never a production behaviour.
   */
  fixedToolOrder?: boolean;
  /**
   * Benchmark (2026-12-11, Eric: in-app Ask Mindy vs Claude Opus + the Mindy MCP connector): the answer primary's
   * provider. 'anthropic' sends `answerPrimary` to Claude through anthropic-answer.ts. This field is preview-only;
   * production reaches a Claude answer only through CHAT_CLAUDE_ANSWER (resolveAnswerPrimary).
   */
  answerProvider?: 'anthropic';
  /** Claude effort (output_config.effort) for the Claude planner AND the Claude answer in this config. */
  claudeEffort?: ClaudeEffort;
}

/** The eval answer fallback: the code default, so a fallback-answered item is visible (trace_usage.answer.fallback). */
const EVAL_FALLBACK = `${DEFAULT_ANSWER_FALLBACK.provider}:${DEFAULT_ANSWER_FALLBACK.model}`;

function claudeArm(name: string, model: string, effort: ClaudeEffort): Record<string, StagingModelConfig> {
  return { [name]: { env: { CHAT_CLAUDE_ENABLED: 'true', CHAT_CLAUDE_MODEL: model, CHAT_ANSWER_FALLBACKS: EVAL_FALLBACK }, answerProvider: 'anthropic', answerPrimary: model, claudeEffort: effort } };
}

const HARNESS_ARM_ENV = { ASK_MINDY_HARNESS: 'true', ASK_MINDY_HARNESS_ALLOWLIST: '*', ASK_MINDY_HARNESS_MODEL: 'claude-haiku-5-5', ASK_MINDY_HARNESS_EFFORT: 'medium', ASK_MINDY_HARNESS_FEATURES: '' };

/** research-haiku-5.5-harness plus action-plan features (one arm per harness change, measured on its own). */
function harnessArm(suffix: string, features: string): Record<string, StagingModelConfig> {
  return { [`research-haiku-5.5-harness-${suffix}`]: { env: { ...HARNESS_ARM_ENV, ASK_MINDY_HARNESS_FEATURES: features } } };
}

export const STAGING_MODEL_CONFIGS: Readonly<Record<string, StagingModelConfig>> = {
  // Current production model selection (gpt-4o planner + answer), with this branch's default fallback.
  current: { env: {} },
  // The standard (non-research) engine on the preview's own models: like `current`, but research mode is skipped even for
  // an account on the research allowlist (researchSkippedForStaging), so the standard-chat set measures standard chat.
  // Pinned (Neon review 2026-12-13): production's gpt-4o planner and answer, Claude off, so a preview env override can't
  // leak into the baseline arm of a model comparison.
  standard: { env: { CHAT_OPENAI_MODEL: 'gpt-4o', CHAT_CLAUDE_ENABLED: 'false', CHAT_ANSWER_FALLBACKS: EVAL_FALLBACK } },
  // Proposed long-term primary with both fallbacks configured.
  terra: { env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra', CHAT_CLAUDE_ENABLED: 'false', CHAT_ANSWER_FALLBACKS: 'openai:gpt-6-luna,groq:openai/gpt-oss-120b' } },
  // Same-provider fallback: the answer primary fails for real, gpt-6-luna must answer.
  'fallback-luna': { env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra', CHAT_ANSWER_FALLBACKS: 'openai:gpt-6-luna' }, answerPrimary: FORCED_FAILURE_MODEL },
  // Interim code-default fallback (what #2053 ships with no env change): current primary, the answer
  // primary fails for real, gpt-4o-mini must answer.
  'fallback-mini': { env: { CHAT_ANSWER_FALLBACKS: 'openai:gpt-4o-mini' }, answerPrimary: FORCED_FAILURE_MODEL },
  // An OVER-BUDGET user with the downgrade lever ON (CHAT_BUDGET_DOWNGRADE=true; off by default since 2026-11-25):
  // planner and answer primary fall to LLM_OPENAI_MODEL || gpt-4o-mini, answer fallback gpt-6-luna.
  'over-budget-terra': { env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra', CHAT_ANSWER_FALLBACKS: 'openai:gpt-6-luna', CHAT_BUDGET_DOWNGRADE: 'true' }, overBudget: true },
  // Independent-provider fallback: the answer primary fails for real, Groq gpt-oss-120b must answer.
  'fallback-groq': { env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra', CHAT_ANSWER_FALLBACKS: 'groq:openai/gpt-oss-120b' }, answerPrimary: FORCED_FAILURE_MODEL },
  // Eval candidates (#2970 step 2A): planner and answer on the named model, planner at reasoning 'none', the answer
  // step at the named effort. The runner treats any fallback-answered item as invalid for the candidate.
  'terra-low': { env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra', CHAT_CLAUDE_ENABLED: 'false', CHAT_ANSWER_FALLBACKS: EVAL_FALLBACK }, answerReasoningEffort: 'low' },
  // luna-* and terra* pin CHAT_CLAUDE_ENABLED off, so a preview with Claude on cannot plan their turns on Claude.
  'luna-low': { env: { CHAT_OPENAI_MODEL: 'gpt-6-luna', CHAT_CLAUDE_ENABLED: 'false', CHAT_ANSWER_FALLBACKS: EVAL_FALLBACK }, answerReasoningEffort: 'low' },
  'luna-medium': { env: { CHAT_OPENAI_MODEL: 'gpt-6-luna', CHAT_CLAUDE_ENABLED: 'false', CHAT_ANSWER_FALLBACKS: EVAL_FALLBACK }, answerReasoningEffort: 'medium' },
  'terra-medium': { env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra', CHAT_CLAUDE_ENABLED: 'false', CHAT_ANSWER_FALLBACKS: EVAL_FALLBACK }, answerReasoningEffort: 'medium' },
  // Benchmark Claude arms: Claude plans (CHAT_CLAUDE_ENABLED) and answers on the named model at the named effort.
  // If the Claude planner fails, the OpenAI primary (gpt-4o) plans that turn: trace_usage.planner shows it, and the
  // runner must count such an item as invalid for the arm, like a fallback-answered one.
  ...claudeArm('opus-5.5-medium', 'claude-opus-5-5', 'medium'),
  ...claudeArm('opus-5.5-high', 'claude-opus-5-5', 'high'),
  ...claudeArm('sonnet-5.5-medium', 'claude-sonnet-5-5', 'medium'),
  ...claudeArm('haiku-5.5-medium', 'claude-haiku-5-5', 'medium'),
  // Top of the range (Eric 2026-12-16: "our goal is to get fable results"): the bar a cheaper standard-chat model is
  // measured against, next to Opus. Medium matches the Opus arm; high is the effort Anthropic suggests starting Fable at.
  // Standard chat off gpt-4o (Eric 2026-12-22): Opus 5.6 at low effort is the quality reference (Artificial Analysis
  // scores it 59 at low and at medium); GPT-6.3 Astra and GPT-6.2 Sol at medium are the challengers. The OpenAI arms
  // plan and answer at medium (Sol rejects reasoning effort 'none'), Claude off so the arm is the OpenAI model alone.
  ...claudeArm('opus-5.6-low', 'claude-opus-5-6', 'low'),
  'astra-medium': { env: { CHAT_OPENAI_MODEL: 'gpt-6.3-astra', CHAT_CLAUDE_ENABLED: 'false', CHAT_ANSWER_FALLBACKS: EVAL_FALLBACK }, answerReasoningEffort: 'medium', plannerReasoningEffort: 'medium' },
  'sol-medium': { env: { CHAT_OPENAI_MODEL: 'gpt-6.2-sol', CHAT_CLAUDE_ENABLED: 'false', CHAT_ANSWER_FALLBACKS: EVAL_FALLBACK }, answerReasoningEffort: 'medium', plannerReasoningEffort: 'medium' },
  ...claudeArm('fable-5.2-medium', 'claude-fable-5-2', 'medium'),
  ...claudeArm('fable-5.2-high', 'claude-fable-5-2', 'high'),
  // Benchmark research arms (preview only): Research Mode (production's main path: Opus at the production effort) on
  // another Claude model. Only the research model changes; the preview must have ASK_MINDY_RESEARCH_MODE on.
  'research-opus-5.5': { env: { ASK_MINDY_RESEARCH_MODEL: 'claude-opus-5-5' } },
  'research-sonnet-5.5': { env: { ASK_MINDY_RESEARCH_MODEL: 'claude-sonnet-5-5' } },
  'research-haiku-5.5': { env: { ASK_MINDY_RESEARCH_MODEL: 'claude-haiku-5-5' } },
  // Eric 2026-12-16: Haiku + harness beat Opus; the research-mode reference is now Fable 5.2.
  'research-fable-5.2': { env: { ASK_MINDY_RESEARCH_MODEL: 'claude-fable-5-2' } },
  // Mindy Agent Harness arm (Eric 2026-12-12: Haiku + harness v2 + name check vs Opus research mode, preview only):
  // research mode on Haiku at medium effort (the effort harness v2 was evaluated at) with the harness gate on.
  // This overlay exists only where the trace gate is on (never production). Allowlist '*' is for this preview arm only;
  // production also needs ASK_MINDY_HARNESS_PRODUCTION (allowlist = named accounts only, all = everyone; Eric sets it).
  'research-haiku-5.5-harness': { env: { ...HARNESS_ARM_ENV } },
  // Action-plan arms (Eric 2026-12-20: measure each harness change on its own, then together, before any goes live).
  // Same arm as above plus ASK_MINDY_HARNESS_FEATURES (src/lib/ask-mindy/harness/features.ts); action plans only.
  ...harnessArm('history', 'history_strict'),
  ...harnessArm('widen', 'widen_thin'),
  ...harnessArm('ledger', 'ledger'),
  ...harnessArm('openfit', 'open_fit'),
  ...harnessArm('judgment', 'judgment'),
  ...harnessArm('digest', 'digest'),
  ...harnessArm('search-args', 'search_args'),
  ...harnessArm('leads', 'leads'),
  // Eric's three search-gap priorities together (2026-12-20): evidence digest, search arguments, leads.
  ...harnessArm('search', 'digest,search_args,leads'),
  // Step 13 follow-up (Dec 21): the search arm plus the key-records check before the final step.
  ...harnessArm('key-records', 'key_records'),
  ...harnessArm('search-key', 'digest,search_args,leads,key_records'),
  // The two levers that won on their own in the terminal's run-1 ablation (ledger, judgment), without the others.
  ...harnessArm('ledger-judgment', 'ledger,judgment'),
  ...harnessArm('all', 'history_strict,widen_thin,ledger,open_fit,judgment,digest,search_args,leads,key_records'),
  // Eval (#2970 step 2D): the current model selection with a fixed tool list, compared with `current`.
  'current-fixed-tools': { env: {}, fixedToolOrder: true },
};

export function stagingModelConfig(headerValue: string | null, traceEnabled: boolean): { name: string; config: StagingModelConfig } | null {
  if (!traceEnabled || !headerValue) return null;
  const name = headerValue.trim();
  const config = Object.prototype.hasOwnProperty.call(STAGING_MODEL_CONFIGS, name) ? STAGING_MODEL_CONFIGS[name] : undefined;
  return config ? { name, config } : null;
}

/**
 * The Claude effort for ONE planner call of a staging arm. Effort turns thinking on, and Anthropic refuses a forced
 * tool_choice with thinking, so the route used to drop the forcing instead: on a Claude arm a CURRENT_FIND turn ran on
 * auto and could answer with no tool (standard-chat baseline 2026-12-13, gpt-4o). A call that must use a named tool
 * keeps the forcing and runs without effort; every other call, and the answer step, keeps the arm's effort.
 */
export function plannerClaudeEffort(armEffort: ClaudeEffort | undefined, forcedToolName: string | null, modelCanForce = true): ClaudeEffort | undefined {
  // A model that refuses forced tool_choice (Opus 5.5, Sonnet 5.5, Fable 5.1/5.2) runs on auto anyway: dropping its effort
  // would gain no forcing and only lose the arm's effort and thinking headroom (Neon review of #3500, 2026-12-16).
  return forcedToolName && modelCanForce ? undefined : armEffort;
}
