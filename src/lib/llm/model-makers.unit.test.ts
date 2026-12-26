import { describe, it, expect, vi, afterEach } from 'vitest';
import { resolveSlot, CALL_LLM_SLOTS, ASK_MINDY_SLOTS, MODEL_TABLE } from './model-table';
import { groqModelFromEnv, GROQ_LARGE_MODEL } from './groq-models';
import { resolveAnswerChain, resolvePlannerChain } from '@/lib/chat/planner-config';

/**
 * Eric, 2026-12-11: "we cannot use chinese models" "due to this being government contracts". Every model Mindy
 * calls must come from an allowed maker (OpenAI, Anthropic, Google, Meta, NVIDIA, Mistral, xAI; gpt-oss on Groq).
 * A refused env override fails CLOSED: it is logged and the slot default is used; the refused model is never called.
 */
afterEach(() => vi.restoreAllMocks());

const CHINESE = ['qwen/qwen3-32b', 'qwen-2.5-72b', 'deepseek-r1-distill-llama-70b', 'deepseek-chat', 'glm-4.6', 'zhipuai/glm-4',
  'moonshotai/kimi-k2-instruct', 'kimi-k2', 'minimax/minimax-m2', 'xiaomi/mimo-7b', 'mimo-v2', 'QwQ-32B'];

describe('model maker guard', () => {
  it.each(CHINESE)('an env override naming %s falls back to the slot default, with a warning', (id) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveSlot(ASK_MINDY_SLOTS.chat, { CHAT_OPENAI_MODEL: id })).toBe('gpt-6-luna');
    expect(resolveSlot(CALL_LLM_SLOTS.openai, { LLM_OPENAI_MODEL: id })).toBe(CALL_LLM_SLOTS.openai.default);
    expect(resolveSlot(CALL_LLM_SLOTS.groq70b, { PROPOSAL_GROQ_MODEL: id })).toBe(GROQ_LARGE_MODEL);
    expect(groqModelFromEnv(id, GROQ_LARGE_MODEL)).toBe(GROQ_LARGE_MODEL);
    expect(warn).toHaveBeenCalled();
  });

  it('an unrecognized maker is refused too (allow-list, not a block-list)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveSlot(CALL_LLM_SLOTS.openai, { LLM_OPENAI_MODEL: 'some-new-lab/model-x' })).toBe(CALL_LLM_SLOTS.openai.default);
  });

  it.each([
    ['gpt-6.1-terra', ASK_MINDY_SLOTS.chat, 'CHAT_OPENAI_MODEL'],
    ['o4-mini', CALL_LLM_SLOTS.openai, 'LLM_OPENAI_MODEL'],
    ['claude-sonnet-5-5', CALL_LLM_SLOTS.claude, 'LLM_CLAUDE_MODEL'],
    ['openai/gpt-oss-20b', CALL_LLM_SLOTS.groq70b, 'PROPOSAL_GROQ_MODEL'],
    ['meta-llama/llama-4-scout-17b-16e-instruct', CALL_LLM_SLOTS.groq70b, 'PROPOSAL_GROQ_MODEL'],
    ['grok-4', CALL_LLM_SLOTS.grok, 'LLM_GROK_MODEL'],
  ] as const)('an allowed-maker override is honoured: %s', (id, slot, env) => {
    expect(resolveSlot(slot, { [env]: id })).toBe(id);
  });

  it('every code default in the model table comes from an allowed maker', async () => {
    const { isAllowedModel } = await import('./model-makers');
    for (const j of MODEL_TABLE) for (const s of [j.primary, ...j.fallbacks]) expect([s.default, isAllowedModel(s.default)]).toEqual([s.default, true]);
    for (const s of [...Object.values(CALL_LLM_SLOTS), ...Object.values(ASK_MINDY_SLOTS)]) expect([s.default, isAllowedModel(s.default)]).toEqual([s.default, true]);
  });

  it('CHAT_ANSWER_FALLBACKS and CHAT_PLANNER_FALLBACKS drop refused models', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const env = { OPENAI_API_KEY: 'k', GROQ_API_KEY: 'g', ANTHROPIC_API_KEY: 'a' };
    expect(resolveAnswerChain({ ...env, CHAT_ANSWER_FALLBACKS: 'groq:qwen/qwen3-32b,groq:moonshotai/kimi-k2-instruct,openai:gpt-6-luna' }, { primaryModel: 'gpt-4o' }))
      .toEqual([{ provider: 'openai', model: 'gpt-4o' }, { provider: 'openai', model: 'gpt-6-luna' }]);
    expect(resolvePlannerChain({ ...env, CHAT_OPENAI_MODEL: 'gpt-6.1-terra', CHAT_PLANNER_FALLBACKS: 'openai:deepseek-chat,openai:gpt-6-luna' }, { overBudget: false }))
      .toEqual([{ provider: 'openai', model: 'gpt-6.1-terra' }, { provider: 'openai', model: 'gpt-6-luna' }]);
  });
});

describe('callLLM per-call openaiModel', () => {
  it('a refused per-call model is never sent; the slot model is used', async () => {
    vi.resetModules();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bodies: Array<Record<string, unknown>> = [];
    const prev = { ...process.env };
    for (const k of ['LLM_CHAIN', 'LLM_OPENAI_MODEL', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'GROK_API_KEY']) delete process.env[k];
    process.env.OPENAI_API_KEY = 'k';
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }], usage: {} }) } as unknown as Response;
    }));
    try {
      const { callLLM } = await import('./call-llm');
      await callLLM({ system: 's', user: 'u', job: 'reasoning', openaiModel: 'deepseek-chat' });
      expect(bodies.map((b) => b.model)).toEqual([CALL_LLM_SLOTS.openai.default]);
    } finally {
      vi.unstubAllGlobals();
      process.env = prev;
    }
  });
});
