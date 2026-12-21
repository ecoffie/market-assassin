/**
 * Standard-chat model canary (Eric, 2026-12-16: "turn on luna for standard ... in my control account then run test so
 * we can switch to full production for everyone").
 *
 * CHAT_OPENAI_MODEL and CHAT_ANSWER_REASONING_EFFORT are global, so before this a model switch reached every standard
 * chat user at once. The canary applies the candidate model to named accounts only:
 *   CHAT_MODEL_CANARY_ALLOWLIST  comma-separated emails (case-insensitive). '*' is ignored: the canary never means
 *                                everyone; the full switch is CHAT_OPENAI_MODEL itself.
 *   CHAT_MODEL_CANARY_MODEL      the planner + answer primary for those accounts (for example gpt-6-luna).
 *   CHAT_MODEL_CANARY_EFFORT     optional answer reasoning effort ('none' | 'low' | 'medium').
 * Claude is pinned off for a canary turn, as in the measured luna-low arm, so a CHAT_CLAUDE_ENABLED left on in the
 * environment cannot put a different planner in front of the model being tested. Over-budget downgrade still applies.
 * A named canary account also skips research mode, even with a '*' research allowlist.
 * Unset model or allowlist, or an account not named: the environment is returned unchanged (byte-identical turns).
 * Rollback: unset CHAT_MODEL_CANARY_MODEL (or the allowlist) and redeploy main.
 */
type Env = Record<string, string | undefined>;

export interface ChatModelCanary { env: Env; notice: string | null }

const EFFORTS: ReadonlySet<string> = new Set(['none', 'low', 'medium']);

export function chatModelCanary(env: Env, email: string | null | undefined): ChatModelCanary {
  const model = env.CHAT_MODEL_CANARY_MODEL?.trim();
  const addr = email?.trim().toLowerCase();
  if (!model || !addr) return { env, notice: null };
  const list = (env.CHAT_MODEL_CANARY_ALLOWLIST || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s && s !== '*');
  if (!list.includes(addr)) return { env, notice: null };
  const effort = env.CHAT_MODEL_CANARY_EFFORT?.trim().toLowerCase();
  const validEffort = effort && EFFORTS.has(effort) ? effort : undefined;
  return {
    env: { ...env, CHAT_OPENAI_MODEL: model, CHAT_CLAUDE_ENABLED: 'false', ...(validEffort ? { CHAT_ANSWER_REASONING_EFFORT: validEffort } : {}) },
    notice: `chat_model_canary:${model}:${validEffort ?? 'env'}`,
  };
}

export function chatModelCanaryActive(env: Env, email: string | null | undefined): boolean {
  return chatModelCanary(env, email).notice !== null;
}
