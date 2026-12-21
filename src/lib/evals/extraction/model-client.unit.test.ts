import { describe, expect, it } from 'vitest';
import { callCost, openAiCompatibleCaller, validateModelSpec, type ModelSpec } from './model-client';

const spec = (over: Partial<ModelSpec> = {}): ModelSpec => ({
  id: 'groq/llama-3.1-8b-instant', base_url: 'https://api.groq.com/openai/v1', model: 'llama-3.1-8b-instant',
  api_key_env: 'GROQ_API_KEY', price_in_per_m: 0.05, price_out_per_m: 0.08, ...over,
});
const REQ = { system: 'sys', user: 'usr', maxTokens: 4000, temperature: 0.2 };

function fakeFetch(reply: { ok?: boolean; status?: number; body: unknown }) {
  const calls: Array<{ url: string; init: { headers: Record<string, string>; body: string } }> = [];
  const impl = async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    calls.push({ url, init });
    return {
      ok: reply.ok ?? true,
      status: reply.status ?? 200,
      json: async () => reply.body,
      text: async () => JSON.stringify(reply.body),
    };
  };
  return { impl, calls };
}

let clock = 0;
const now = () => (clock += 250);

describe('openAiCompatibleCaller', () => {
  it('sends the extraction prompt in JSON mode and records tokens, time and cost', async () => {
    const f = fakeFetch({ body: { choices: [{ message: { content: '{"requirements":[]}' } }], usage: { prompt_tokens: 2000, completion_tokens: 500 } } });
    const { call, stats } = openAiCompatibleCaller(spec(), { GROQ_API_KEY: 'k' }, f.impl, now);
    const out = await call(REQ);
    expect(out).toEqual({ text: '{"requirements":[]}', model: 'groq/llama-3.1-8b-instant' });
    expect(f.calls[0].url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(f.calls[0].init.headers.authorization).toBe('Bearer k');
    const body = JSON.parse(f.calls[0].init.body);
    expect(body).toMatchObject({ model: 'llama-3.1-8b-instant', max_tokens: 4000, temperature: 0.2, response_format: { type: 'json_object' } });
    expect(body.messages).toEqual([{ role: 'system', content: 'sys' }, { role: 'user', content: 'usr' }]);
    expect(stats).toEqual([{ ms: 250, input_tokens: 2000, output_tokens: 500, cost_usd: (2000 * 0.05 + 500 * 0.08) / 1e6, ok: true }]);
  });

  it("sends the model's own max_tokens when its spec sets one, and the request's otherwise", async () => {
    const f = fakeFetch({ body: { choices: [{ message: { content: '{}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } } });
    await openAiCompatibleCaller(spec({ max_tokens: 16000 }), { GROQ_API_KEY: 'k' }, f.impl, now).call(REQ);
    await openAiCompatibleCaller(spec(), { GROQ_API_KEY: 'k' }, f.impl, now).call(REQ);
    expect(f.calls.map((c) => JSON.parse(c.init.body).max_tokens)).toEqual([16000, 4000]);
  });

  it('marks a call the provider stopped at the output limit as cut off, and keeps its cost (the tokens were spent)', async () => {
    const f = fakeFetch({ body: { choices: [{ message: { content: '{"requirements":[' }, finish_reason: 'length' }], usage: { prompt_tokens: 663, completion_tokens: 4000 } } });
    const { call, stats } = openAiCompatibleCaller(spec(), { GROQ_API_KEY: 'k' }, f.impl, now);
    await call(REQ);
    expect(stats[0]).toMatchObject({ ok: true, cut_off: true, input_tokens: 663, output_tokens: 4000, cost_usd: (663 * 0.05 + 4000 * 0.08) / 1e6 });
  });

  it('a reasoning model that spends the whole limit and returns no content: failed call, cut off, cost kept, one stat', async () => {
    const f = fakeFetch({ body: { choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: { prompt_tokens: 663, completion_tokens: 4000 } } });
    const { call, stats } = openAiCompatibleCaller(spec(), { GROQ_API_KEY: 'k' }, f.impl, now);
    await expect(call(REQ)).rejects.toThrow(/cut off at the output limit with no reply/);
    expect(stats).toHaveLength(1);
    expect(stats[0]).toMatchObject({ ok: false, cut_off: true, input_tokens: 663, output_tokens: 4000, cost_usd: (663 * 0.05 + 4000 * 0.08) / 1e6 });
  });

  it('an empty reply that was not cut off is still an "empty response" failure', async () => {
    const f = fakeFetch({ body: { choices: [{ message: { content: null }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 0 } } });
    const { call, stats } = openAiCompatibleCaller(spec(), { GROQ_API_KEY: 'k' }, f.impl, now);
    await expect(call(REQ)).rejects.toThrow(/empty response/);
    expect(stats).toHaveLength(1);
    expect(stats[0]).toMatchObject({ ok: false });
    expect(stats[0].cut_off).toBeUndefined();
  });

  it('does not mark a call that finished normally as cut off', async () => {
    const f = fakeFetch({ body: { choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } } });
    const { call, stats } = openAiCompatibleCaller(spec(), { GROQ_API_KEY: 'k' }, f.impl, now);
    await call(REQ);
    expect(stats[0].cut_off).toBeUndefined();
  });

  it('sends only the user message when the system prompt is empty', async () => {
    const f = fakeFetch({ body: { choices: [{ message: { content: '{}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } } });
    const { call } = openAiCompatibleCaller(spec(), { GROQ_API_KEY: 'k' }, f.impl, now);
    await call({ ...REQ, system: '' });
    expect(JSON.parse(f.calls[0].init.body).messages).toEqual([{ role: 'user', content: 'usr' }]);
  });

  it('records a failed call and throws so the window is marked failed', async () => {
    const f = fakeFetch({ ok: false, status: 429, body: { error: 'rate limited' } });
    const { call, stats } = openAiCompatibleCaller(spec(), { GROQ_API_KEY: 'k' }, f.impl, now);
    await expect(call(REQ)).rejects.toThrow(/HTTP 429/);
    expect(stats[0]).toMatchObject({ ok: false, cost_usd: null });
  });

  it('leaves cost and tokens unknown when the provider reports zero tokens (nothing was measured, so not a $0 call)', async () => {
    const f = fakeFetch({ body: { choices: [{ message: { content: '{}' } }], usage: { prompt_tokens: 0, completion_tokens: 0 } } });
    const { call, stats } = openAiCompatibleCaller(spec(), { GROQ_API_KEY: 'k' }, f.impl, now);
    await call(REQ);
    expect(stats[0]).toMatchObject({ ok: true, input_tokens: null, output_tokens: null, cost_usd: null });
    expect(callCost(spec(), 0, 0)).toBeNull();
    expect(callCost(spec(), 0, 10)).toBeCloseTo(0.0000008, 10);
  });

  it('leaves cost unknown when the provider reports no usage', async () => {
    const f = fakeFetch({ body: { choices: [{ message: { content: '{}' } }] } });
    const { call, stats } = openAiCompatibleCaller(spec(), { GROQ_API_KEY: 'k' }, f.impl, now);
    await call(REQ);
    expect(stats[0]).toMatchObject({ ok: true, input_tokens: null, cost_usd: null });
  });

  it('refuses to start without its key, and needs none for a local server', () => {
    expect(() => openAiCompatibleCaller(spec(), {}, fakeFetch({ body: {} }).impl)).toThrow(/GROQ_API_KEY is not set/);
    const local = spec({ id: 'ollama/qwen', base_url: 'http://localhost:11434/v1', api_key_env: undefined, json_mode: false });
    expect(() => openAiCompatibleCaller(local, {}, fakeFetch({ body: {} }).impl)).not.toThrow();
  });
});

describe('model specs and cost', () => {
  it('rejects a bad spec and accepts an unknown price', () => {
    expect(validateModelSpec(spec({ base_url: 'api.groq.com', price_in_per_m: -1 }))).toHaveLength(2);
    expect(validateModelSpec(spec({ price_in_per_m: null, price_out_per_m: null }))).toEqual([]);
    expect(validateModelSpec(spec({ max_tokens: 16000 }))).toEqual([]);
    for (const bad of [0, -1, 1.5, '16000' as unknown as number]) {
      expect(validateModelSpec(spec({ max_tokens: bad }))).toEqual(['groq/llama-3.1-8b-instant: max_tokens must be a positive integer']);
    }
  });
  it('is null when a price is unknown', () => {
    expect(callCost(spec({ price_out_per_m: null }), 10, 10)).toBeNull();
    expect(callCost(spec(), 1_000_000, 1_000_000)).toBeCloseTo(0.13);
  });
});
