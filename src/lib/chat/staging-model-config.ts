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
   * Eval (#2970, step 2D caching): skip the per-turn intent filter (filterToolsForTurn) so the planner sees the same
   * offered tool list, in the same order, on every turn: a stable prompt prefix for provider caching. Policy and
   * phase filters still apply. Measures cached tokens against the default; never a production behaviour.
   */
  fixedToolOrder?: boolean;
}

/** The eval answer fallback: the code default, so a fallback-answered item is visible (trace_usage.answer.fallback). */
const EVAL_FALLBACK = `${DEFAULT_ANSWER_FALLBACK.provider}:${DEFAULT_ANSWER_FALLBACK.model}`;

export const STAGING_MODEL_CONFIGS: Readonly<Record<string, StagingModelConfig>> = {
  // Current production model selection (gpt-4o planner + answer), with this branch's default fallback.
  current: { env: {} },
  // Proposed long-term primary with both fallbacks configured.
  terra: { env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra', CHAT_ANSWER_FALLBACKS: 'openai:gpt-6-luna,groq:openai/gpt-oss-120b' } },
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
  'terra-low': { env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra', CHAT_ANSWER_FALLBACKS: EVAL_FALLBACK }, answerReasoningEffort: 'low' },
  'luna-low': { env: { CHAT_OPENAI_MODEL: 'gpt-6-luna', CHAT_ANSWER_FALLBACKS: EVAL_FALLBACK }, answerReasoningEffort: 'low' },
  'luna-medium': { env: { CHAT_OPENAI_MODEL: 'gpt-6-luna', CHAT_ANSWER_FALLBACKS: EVAL_FALLBACK }, answerReasoningEffort: 'medium' },
  // Eval (#2970 step 2D): the current model selection with a fixed tool list, compared with `current`.
  'current-fixed-tools': { env: {}, fixedToolOrder: true },
};

export function stagingModelConfig(headerValue: string | null, traceEnabled: boolean): { name: string; config: StagingModelConfig } | null {
  if (!traceEnabled || !headerValue) return null;
  const name = headerValue.trim();
  const config = Object.prototype.hasOwnProperty.call(STAGING_MODEL_CONFIGS, name) ? STAGING_MODEL_CONFIGS[name] : undefined;
  return config ? { name, config } : null;
}
