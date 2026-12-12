import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * GPT-4o retirement (A2): a GPT-5/6/o-series model on callLLM's openai slot must get the reasoning-family request
 * shape (max_completion_tokens + reasoning_effort, no temperature / max_tokens). Before this, callLLM sent
 * max_tokens + temperature to every OpenAI model, which a reasoning model rejects with a 400, and callLLM then fell
 * through to Groq without saying so. A non-reasoning model (gpt-4o-mini, the default until 2026-12-12) keeps max_tokens + temperature.
 */
const ORIGINAL_ENV = { ...process.env };
let bodies: Array<Record<string, unknown>>;

beforeEach(() => {
  vi.resetModules();
  bodies = [];
  for (const k of ['LLM_CHAIN', 'LLM_OPENAI_MODEL', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'GROK_API_KEY']) delete process.env[k];
  process.env.OPENAI_API_KEY = 'k';
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }], usage: {} }) } as unknown as Response;
  }));
});
afterEach(() => { vi.unstubAllGlobals(); process.env = { ...ORIGINAL_ENV }; });

async function call(opts: Record<string, unknown>) {
  const { callLLM } = await import('./call-llm');
  return callLLM({ system: 's', user: 'u', job: 'reasoning', maxTokens: 900, temperature: 0.2, ...opts });
}

describe('callLLM openai slot request shape', () => {
  it('a GPT-6 model (env) gets max_completion_tokens + reasoning_effort none, no temperature or max_tokens', async () => {
    process.env.LLM_OPENAI_MODEL = 'gpt-6-luna';
    const r = await call({});
    expect(r.model).toBe('gpt-6-luna');
    const rest = { ...bodies[0] };
    delete rest.messages;
    expect(rest).toEqual({ model: 'gpt-6-luna', max_completion_tokens: 1800, reasoning_effort: 'none' });
  });

  it('a per-call GPT-6.1 override gets the same shape, json response_format kept', async () => {
    await call({ openaiModel: 'gpt-6.1-terra', json: true });
    expect(bodies[0]).toMatchObject({ model: 'gpt-6.1-terra', max_completion_tokens: 1800, reasoning_effort: 'none', response_format: { type: 'json_object' } });
    expect(bodies[0]).not.toHaveProperty('temperature');
    expect(bodies[0]).not.toHaveProperty('max_tokens');
  });

  it('the default (gpt-6-luna since 2026-12-12) gets the reasoning-family shape', async () => {
    await call({});
    const rest = { ...bodies[0] };
    delete rest.messages;
    expect(rest).toEqual({ model: 'gpt-6-luna', max_completion_tokens: 1800, reasoning_effort: 'none' });
  });

  it('a non-reasoning model (gpt-4o-mini via LLM_OPENAI_MODEL) keeps max_tokens + temperature, in the same order', async () => {
    process.env.LLM_OPENAI_MODEL = 'gpt-4o-mini';
    await call({});
    expect(Object.keys(bodies[0])).toEqual(['model', 'messages', 'max_tokens', 'temperature']);
    expect(bodies[0]).toMatchObject({ model: 'gpt-4o-mini', max_tokens: 900, temperature: 0.2 });
  });
});
