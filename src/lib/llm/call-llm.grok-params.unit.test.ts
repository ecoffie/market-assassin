import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * The grok fallback slot is pinned to grok-4.3. grok-3 (retired) answered without reasoning; grok-4.3 defaults to
 * reasoning_effort 'low' when it is omitted, which spends part of the token ceiling. The slot sends 'none' explicitly,
 * and only for grok-4.3: other grok models and other providers keep their request bodies unchanged.
 */
const ORIGINAL_ENV = { ...process.env };
let bodies: Array<Record<string, unknown>>;
let urls: string[];

beforeEach(() => {
  vi.resetModules();
  bodies = [];
  urls = [];
  for (const k of ['LLM_CHAIN', 'LLM_GROK_MODEL', 'OPENAI_API_KEY', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY']) delete process.env[k];
  process.env.GROK_API_KEY = 'k';
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    urls.push(url);
    bodies.push(JSON.parse(String(init.body)));
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }], usage: {} }) } as unknown as Response;
  }));
});
afterEach(() => { vi.unstubAllGlobals(); process.env = { ...ORIGINAL_ENV }; });

async function call(opts: Record<string, unknown> = {}) {
  const { callLLM } = await import('./call-llm');
  return callLLM({ system: 's', user: 'u', job: 'extraction', maxTokens: 900, temperature: 0.2, ...opts });
}

describe('callLLM grok slot request shape', () => {
  it('a request to grok-4.3 sends reasoning_effort none, keeping max_tokens + temperature', async () => {
    const r = await call();
    expect(r.provider).toBe('grok');
    expect(r.model).toBe('grok-4.3');
    expect(urls[0]).toBe('https://api.x.ai/v1/chat/completions');
    expect(bodies[0]).toMatchObject({ model: 'grok-4.3', reasoning_effort: 'none', max_tokens: 900, temperature: 0.2 });
  });

  it('keeps response_format alongside reasoning_effort', async () => {
    await call({ json: true });
    expect(bodies[0]).toMatchObject({ reasoning_effort: 'none', response_format: { type: 'json_object' } });
  });

  it('another grok model (env override) does not get reasoning_effort', async () => {
    process.env.LLM_GROK_MODEL = 'grok-4-fast';
    const r = await call();
    expect(r.model).toBe('grok-4-fast');
    expect(bodies[0]).not.toHaveProperty('reasoning_effort');
  });
});
