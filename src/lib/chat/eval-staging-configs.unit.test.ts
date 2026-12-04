/**
 * #2970 eval: the answer-step reasoning setting and the eval staging configs. Production never sends a staging
 * header that is honored (TRACE_EVENTS is false there), and every production call keeps reasoning_effort 'none'.
 */
import { describe, it, expect } from 'vitest';
import { openAiChatParams } from './planner-config';
import { STAGING_MODEL_CONFIGS, stagingModelConfig } from './staging-model-config';
import { usageDetail, addStepUsage } from './usage-detail';

describe('openAiChatParams reasoning effort', () => {
  it("defaults to 'none' for the reasoning family (every production call)", () => {
    expect(openAiChatParams('gpt-6-luna', { temperature: 0.2, maxTokens: 100 })).toEqual({ max_completion_tokens: 100, reasoning_effort: 'none' });
  });
  it('sends the named effort when one is given', () => {
    expect(openAiChatParams('gpt-6.1-terra', { temperature: 0.2, maxTokens: 100, reasoningEffort: 'low' })).toMatchObject({ reasoning_effort: 'low' });
    expect(openAiChatParams('gpt-6-luna', { temperature: 0.2, maxTokens: 100, reasoningEffort: 'medium' })).toMatchObject({ reasoning_effort: 'medium' });
  });
  it('never sends reasoning_effort to gpt-4o, even when asked', () => {
    expect(openAiChatParams('gpt-4o', { temperature: 0.2, maxTokens: 100, reasoningEffort: 'medium' })).toEqual({ temperature: 0.2, max_tokens: 100 });
  });
});

describe('eval staging configs', () => {
  it('terra-low / luna-low / luna-medium name the model and an ANSWER effort only', () => {
    expect(STAGING_MODEL_CONFIGS['terra-low']).toMatchObject({ env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra' }, answerReasoningEffort: 'low' });
    expect(STAGING_MODEL_CONFIGS['luna-low']).toMatchObject({ env: { CHAT_OPENAI_MODEL: 'gpt-6-luna' }, answerReasoningEffort: 'low' });
    expect(STAGING_MODEL_CONFIGS['luna-medium']).toMatchObject({ env: { CHAT_OPENAI_MODEL: 'gpt-6-luna' }, answerReasoningEffort: 'medium' });
    for (const n of ['terra-low', 'luna-low', 'luna-medium']) expect(STAGING_MODEL_CONFIGS[n].answerPrimary).toBeUndefined();
  });
  it('current is unchanged (the baseline) and current-fixed-tools differs only in the tool list', () => {
    expect(STAGING_MODEL_CONFIGS.current).toEqual({ env: {} });
    expect(STAGING_MODEL_CONFIGS['current-fixed-tools']).toEqual({ env: {}, fixedToolOrder: true });
  });
  it('is honored only with tracing on (false on production by construction)', () => {
    expect(stagingModelConfig('luna-medium', false)).toBeNull();
    expect(stagingModelConfig('luna-medium', true)?.config.answerReasoningEffort).toBe('medium');
    expect(stagingModelConfig('luna-high', true)).toBeNull();
  });
});

describe('usage detail (trace only)', () => {
  it('reads cached and reasoning tokens when reported, and leaves them out when not (unknown is not 0)', () => {
    expect(usageDetail({ prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 4 }, completion_tokens_details: { reasoning_tokens: 7 } })).toEqual({ cached_tokens: 4, reasoning_tokens: 7 });
    expect(usageDetail({ prompt_tokens: 10, completion_tokens: 2 })).toEqual({});
    expect(usageDetail(null)).toEqual({});
  });
  it('sums planner rounds, keeping a detail only when a round reported it', () => {
    const a = addStepUsage(null, { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 60 } });
    const b = addStepUsage(a, { prompt_tokens: 120, completion_tokens: 6, prompt_tokens_details: { cached_tokens: 100 } });
    expect(b).toEqual({ prompt_tokens: 220, completion_tokens: 11, cached_tokens: 160 });
    expect(addStepUsage(null, { prompt_tokens: 1, completion_tokens: 1 })).toEqual({ prompt_tokens: 1, completion_tokens: 1 });
  });
});
