import { describe, expect, it } from 'vitest';
import { chatModelCanary, chatModelCanaryActive } from './chat-model-canary';
import { resolveAnswerReasoningEffort, resolveChatModel } from './planner-config';

const ENV = {
  CHAT_OPENAI_MODEL: 'gpt-4o', CHAT_CLAUDE_ENABLED: 'true',
  CHAT_MODEL_CANARY_MODEL: 'gpt-6-luna', CHAT_MODEL_CANARY_EFFORT: 'low',
  CHAT_MODEL_CANARY_ALLOWLIST: 'control@example.com, Staff@Example.com',
};

describe('chatModelCanary: a standard-chat model for named accounts only', () => {
  it('a named account gets the canary model, effort and Claude off; the notice says so', () => {
    const c = chatModelCanary(ENV, ' STAFF@example.com ');
    expect(resolveChatModel(c.env, false)).toBe('gpt-6-luna');
    expect(resolveAnswerReasoningEffort(c.env)).toBe('low');
    expect(c.env.CHAT_CLAUDE_ENABLED).toBe('false');
    expect(c.notice).toBe('chat_model_canary:gpt-6-luna:low');
  });

  it('any other account, no email, or no canary model returns the very same env object', () => {
    for (const [env, email] of [[ENV, 'someone@example.com'], [ENV, null], [{ ...ENV, CHAT_MODEL_CANARY_MODEL: ' ' }, 'control@example.com'], [{ ...ENV, CHAT_MODEL_CANARY_ALLOWLIST: undefined }, 'control@example.com']] as const) {
      const c = chatModelCanary(env, email);
      expect(c.env).toBe(env);
      expect(c.notice).toBeNull();
    }
  });

  it("'*' never admits everyone", () => {
    expect(chatModelCanary({ ...ENV, CHAT_MODEL_CANARY_ALLOWLIST: '*' }, 'someone@example.com').notice).toBeNull();
  });

  it('an unknown effort keeps the environment effort', () => {
    const c = chatModelCanary({ ...ENV, CHAT_MODEL_CANARY_EFFORT: 'max', CHAT_ANSWER_REASONING_EFFORT: 'medium' }, 'control@example.com');
    expect(resolveAnswerReasoningEffort(c.env)).toBe('medium');
    expect(c.notice).toBe('chat_model_canary:gpt-6-luna:env');
  });

  it('over-budget downgrade still wins over the canary', () => {
    // The canary names a model other than the downgrade default, so the downgrade is visible.
    const c = chatModelCanary({ ...ENV, CHAT_MODEL_CANARY_MODEL: 'gpt-6.1-terra' }, 'control@example.com');
    expect(resolveChatModel(c.env, false)).toBe('gpt-6.1-terra');
    expect(resolveChatModel(c.env, true)).toBe('gpt-6-luna');
  });

  it('chatModelCanaryActive is true only for a named account with a model set', () => {
    expect(chatModelCanaryActive(ENV, ' STAFF@example.com ')).toBe(true);
    expect(chatModelCanaryActive(ENV, 'control@example.com')).toBe(true);
    expect(chatModelCanaryActive(ENV, 'someone@example.com')).toBe(false);
    expect(chatModelCanaryActive(ENV, null)).toBe(false);
    expect(chatModelCanaryActive(ENV, undefined)).toBe(false);
    expect(chatModelCanaryActive({ ...ENV, CHAT_MODEL_CANARY_MODEL: undefined }, 'control@example.com')).toBe(false);
    expect(chatModelCanaryActive({ ...ENV, CHAT_MODEL_CANARY_MODEL: ' ' }, 'control@example.com')).toBe(false);
    expect(chatModelCanaryActive({ ...ENV, CHAT_MODEL_CANARY_ALLOWLIST: '*' }, 'control@example.com')).toBe(false);
  });
});
