/**
 * #2970 eval: the answer-step reasoning setting and the eval staging configs. Production never sends a staging
 * header that is honored (TRACE_EVENTS is false there), and every production call keeps reasoning_effort 'none'.
 */
import { describe, it, expect } from 'vitest';
import { openAiChatParams, OPENAI_REASONING_HEADROOM } from './planner-config';
import { STAGING_MODEL_CONFIGS, stagingModelConfig } from './staging-model-config';

describe('openAiChatParams reasoning effort', () => {
  it("defaults to 'none' for the reasoning family (every production call)", () => {
    expect(openAiChatParams('gpt-6-luna', { temperature: 0.2, maxTokens: 100 })).toEqual({ max_completion_tokens: 100, reasoning_effort: 'none' });
  });
  it('sends the named effort when one is given', () => {
    expect(openAiChatParams('gpt-6.1-terra', { temperature: 0.2, maxTokens: 100, reasoningEffort: 'low' })).toMatchObject({ reasoning_effort: 'low' });
    expect(openAiChatParams('gpt-6-luna', { temperature: 0.2, maxTokens: 100, reasoningEffort: 'medium' })).toMatchObject({ reasoning_effort: 'medium' });
  });
  it('gives a reasoning answer headroom above the text budget, like the Claude arms (Neon re-review)', () => {
    // Reasoning tokens count against max_completion_tokens: without headroom luna-medium had 2048 for thinking AND text.
    expect(openAiChatParams('gpt-6-luna', { temperature: 0.2, maxTokens: 2048, reasoningEffort: 'medium' })).toEqual({ max_completion_tokens: 2048 + OPENAI_REASONING_HEADROOM, reasoning_effort: 'medium' });
    expect(openAiChatParams('gpt-6.1-terra', { temperature: 0.2, maxTokens: 2048, reasoningEffort: 'low' })).toMatchObject({ max_completion_tokens: 2048 + OPENAI_REASONING_HEADROOM });
    // Effort 'none' (every production call, and the planner) keeps the exact budget.
    expect(openAiChatParams('gpt-6-luna', { temperature: 0.2, maxTokens: 2048, reasoningEffort: 'none' })).toEqual({ max_completion_tokens: 2048, reasoning_effort: 'none' });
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
    // Both Luna arms run on OpenAI only: a preview with Claude enabled must not plan a Luna turn on Claude.
    for (const n of ['luna-low', 'luna-medium']) expect(STAGING_MODEL_CONFIGS[n].env.CHAT_CLAUDE_ENABLED).toBe('false');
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

describe('benchmark staging configs: Claude arms (preview only)', () => {
  const claude: Array<[string, string, string]> = [
    ['opus-5.5-medium', 'claude-opus-5-5', 'medium'],
    ['opus-5.5-high', 'claude-opus-5-5', 'high'],
    ['sonnet-5.5-medium', 'claude-sonnet-5-5', 'medium'],
    ['haiku-5.5-medium', 'claude-haiku-5-5', 'medium'],
    ['fable-5.2-medium', 'claude-fable-5-2', 'medium'],
    ['fable-5.2-high', 'claude-fable-5-2', 'high'],
  ];
  it.each(claude)('%s plans and answers on %s at %s effort, with the eval fallback', (name, model, effort) => {
    expect(STAGING_MODEL_CONFIGS[name]).toEqual({
      env: { CHAT_CLAUDE_ENABLED: 'true', CHAT_CLAUDE_MODEL: model, CHAT_ANSWER_FALLBACKS: 'openai:gpt-4o-mini' },
      answerProvider: 'anthropic', answerPrimary: model, claudeEffort: effort,
    });
  });
  // Gemini at 6f6af2b and again at ab9c88ce3: removing CHAT_CLAUDE_ENABLED 'false' from the terra arm left every test passing.
  it('every OpenAI-only arm (standard, terra*, luna*, astra, sol) pins Claude off, so a preview with Claude on cannot plan their turns on Claude', () => {
    const arms = Object.keys(STAGING_MODEL_CONFIGS).filter((n) => /^(standard|terra|luna|astra|sol)/.test(n));
    expect(arms).toEqual(expect.arrayContaining(['standard', 'terra', 'terra-low', 'terra-medium', 'luna-low', 'luna-medium', 'astra-medium', 'sol-medium']));
    for (const n of arms) expect([n, STAGING_MODEL_CONFIGS[n].env.CHAT_CLAUDE_ENABLED]).toEqual([n, 'false']);
  });

  it('terra-medium is terra-low at medium answer effort', () => {
    expect(STAGING_MODEL_CONFIGS['terra-medium']).toEqual({ ...STAGING_MODEL_CONFIGS['terra-low'], answerReasoningEffort: 'medium' });
  });
  it('only a staging config can put Claude in the answer chain', async () => {
    const { resolveAnswerChain } = await import('./planner-config');
    const env = { OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'a', CHAT_ANSWER_FALLBACKS: 'anthropic:claude-opus-5-5' };
    expect(resolveAnswerChain(env, { primaryModel: 'gpt-4o' })).toEqual([{ provider: 'openai', model: 'gpt-4o' }]);
    expect(resolveAnswerChain({ ...env, CHAT_ANSWER_FALLBACKS: 'openai:gpt-4o-mini' }, { primaryModel: 'claude-opus-5-5', primaryProvider: 'anthropic' }))
      .toEqual([{ provider: 'anthropic', model: 'claude-opus-5-5' }, { provider: 'openai', model: 'gpt-4o-mini' }]);
    expect(resolveAnswerChain({ OPENAI_API_KEY: 'k' }, { primaryModel: 'claude-opus-5-5', primaryProvider: 'anthropic' })).toEqual([{ provider: 'openai', model: 'gpt-4o-mini' }]);
  });
});

describe('benchmark staging configs: research model (preview only)', () => {
  it.each([
    ['research-opus-5.5', 'claude-opus-5-5'],
    ['research-sonnet-5.5', 'claude-sonnet-5-5'],
    ['research-haiku-5.5', 'claude-haiku-5-5'],
    ['research-fable-5.2', 'claude-fable-5-2'],
  ])('%s sets only the research model (effort stays the production setting)', (name, model) => {
    expect(STAGING_MODEL_CONFIGS[name]).toEqual({ env: { ASK_MINDY_RESEARCH_MODEL: model } });
  });
});


describe('plannerClaudeEffort (standard chat, 2026-12-13)', () => {
  it('a planner call that must use a named tool runs without effort, so the forcing holds on a Claude arm', async () => {
    const { plannerClaudeEffort } = await import('./staging-model-config');
    expect(plannerClaudeEffort('medium', 'find_opportunities')).toBeUndefined();
    expect(plannerClaudeEffort('medium', null)).toBe('medium');
    expect(plannerClaudeEffort(undefined, 'schedule_market_search')).toBeUndefined();
  });
  it('keeps the effort on a model that refuses forcing (it runs on auto anyway): Opus 5.5, Fable 5.2', async () => {
    const { plannerClaudeEffort } = await import('./staging-model-config');
    const { anthropicSupportsForcedToolChoice } = await import('./planner-config');
    for (const model of ['claude-opus-5-5', 'claude-fable-5-2']) {
      expect(plannerClaudeEffort('medium', 'find_opportunities', anthropicSupportsForcedToolChoice(model))).toBe('medium');
      expect(plannerClaudeEffort('high', 'any', anthropicSupportsForcedToolChoice(model))).toBe('high');
    }
    expect(plannerClaudeEffort('medium', 'find_opportunities', anthropicSupportsForcedToolChoice('claude-haiku-5-5'))).toBeUndefined();
  });
  it('the chat route passes the planner model\'s forcing support to plannerClaudeEffort', async () => {
    const { readFileSync } = await import('node:fs');
    const route = readFileSync('src/app/api/app/chat/route.ts', 'utf8');
    expect(route).toMatch(/plannerClaudeEffort\([^;]*anthropicSupportsForcedToolChoice\(t\.model\)\)/);
  });
});

describe('standard chat off gpt-4o arms (Eric 2026-12-22: Opus 5.6 low reference, Astra / Sol medium challengers)', () => {
  it('opus-5.6-low plans and answers on Claude at low; Astra and Sol plan and answer at medium with Claude off', () => {
    expect(STAGING_MODEL_CONFIGS['opus-5.6-low']).toMatchObject({ env: { CHAT_CLAUDE_ENABLED: 'true', CHAT_CLAUDE_MODEL: 'claude-opus-5-6' }, answerProvider: 'anthropic', answerPrimary: 'claude-opus-5-6', claudeEffort: 'low' });
    for (const [arm, model] of [['astra-medium', 'gpt-6.3-astra'], ['sol-medium', 'gpt-6.2-sol']]) {
      expect(STAGING_MODEL_CONFIGS[arm]).toMatchObject({ env: { CHAT_OPENAI_MODEL: model, CHAT_CLAUDE_ENABLED: 'false' }, answerReasoningEffort: 'medium', plannerReasoningEffort: 'medium' });
      expect(STAGING_MODEL_CONFIGS[arm].answerPrimary).toBeUndefined();
    }
  });
});
