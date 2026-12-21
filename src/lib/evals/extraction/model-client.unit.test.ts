import { describe, expect, it } from 'vitest';
import {
  callCost, isOpenRouterBaseUrl, openAiCompatibleCaller, readOpenRouterGenerationCost, resolveCallCost, validateModelSpec, type ModelSpec,
} from './model-client';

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
    expect(stats).toEqual([{ ms: 250, input_tokens: 2000, output_tokens: 500, cost_usd: (2000 * 0.05 + 500 * 0.08) / 1e6, cost_source: 'estimated', ok: true }]);
    expect(body.usage).toBeUndefined();
  });

  it('requests usage.include on OpenRouter, prefers provider-billed usage.cost over static prices, and captures generation_id', async () => {
    const orSpec = spec({ id: 'meta/muse-glimmer-30b', base_url: 'https://openrouter.ai/api/v1', api_key_env: 'OPENROUTER_API_KEY', price_in_per_m: null, price_out_per_m: null });
    const f = fakeFetch({
      body: {
        id: 'gen-1766355129-abc',
        choices: [{ message: { content: '{"requirements":[]}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 663, completion_tokens: 4421, cost: 0.00531 },
      },
    });
    const { call, stats } = openAiCompatibleCaller(orSpec, { OPENROUTER_API_KEY: 'k' }, f.impl, now);
    await call(REQ);
    expect(JSON.parse(f.calls[0].init.body).usage).toEqual({ include: true });
    expect(stats[0]).toEqual({
      ms: 250, input_tokens: 663, output_tokens: 4421, cost_usd: 0.00531, cost_source: 'provider', generation_id: 'gen-1766355129-abc', ok: true,
    });
  });

  it('respects an explicit extra_body.usage override on OpenRouter', async () => {
    const orSpec = spec({ base_url: 'https://openrouter.ai/api/v1', extra_body: { usage: { include: false } } });
    const f = fakeFetch({ body: { id: '   ', choices: [{ message: { content: '{}' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } } });
    const { call, stats } = openAiCompatibleCaller(orSpec, { GROQ_API_KEY: 'k' }, f.impl, now);
    await call(REQ);
    expect(JSON.parse(f.calls[0].init.body).usage).toEqual({ include: false });
    expect(stats[0].cost_source).toBe('estimated');
    expect(stats[0].generation_id).toBeUndefined();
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

  it('detects OpenRouter base URLs without matching lookalike hostnames', () => {
    expect(isOpenRouterBaseUrl('https://openrouter.ai/api/v1')).toBe(true);
    expect(isOpenRouterBaseUrl('https://api.openrouter.ai/v1')).toBe(true);
    expect(isOpenRouterBaseUrl('https://notopenrouter.ai/api/v1')).toBe(false);
    expect(isOpenRouterBaseUrl('https://api.groq.com/openai/v1')).toBe(false);
    expect(isOpenRouterBaseUrl('not-a-url')).toBe(false);
  });

  it('resolves provider cost vs static estimate while keeping unmeasured zero as null', () => {
    expect(resolveCallCost(spec(), 100, 50, 0.0042)).toEqual({ cost_usd: 0.0042, cost_source: 'provider' });
    expect(resolveCallCost(spec(), 100, 50, 0)).toEqual({ cost_usd: 0, cost_source: 'provider' });
    expect(resolveCallCost(spec(), null, null, 0)).toEqual({ cost_usd: null });
    expect(resolveCallCost(spec(), null, null, 0.0042)).toEqual({ cost_usd: 0.0042, cost_source: 'provider' });
    expect(resolveCallCost(spec(), 100, 50, -0.01)).toEqual({ cost_usd: (100 * 0.05 + 50 * 0.08) / 1e6, cost_source: 'estimated' });
    expect(resolveCallCost(spec({ price_in_per_m: null }), 100, 50, undefined)).toEqual({ cost_usd: null });
  });
});

describe('readOpenRouterGenerationCost', () => {
  it('reads finite data.total_cost and provider_name from <baseUrl>/generation?id=...', async () => {
    const calls: Array<{ url: string; auth?: string }> = [];
    const out = await readOpenRouterGenerationCost('https://openrouter.ai/api/v1/', 'gen-123', 'sk-test', async (url, init) => {
      calls.push({ url, auth: init.headers.authorization });
      return { ok: true, status: 200, json: async () => ({ data: { total_cost: 0.0071961, provider_name: 'DeepInfra' } }) };
    });
    expect(out).toEqual({ total_cost_usd: 0.0071961, provider_name: 'DeepInfra' });
    expect(calls).toEqual([{ url: 'https://openrouter.ai/api/v1/generation?id=gen-123', auth: 'Bearer sk-test' }]);
  });

  it('rejects a blank generation id without making a request', async () => {
    let n = 0;
    const out = await readOpenRouterGenerationCost('https://openrouter.ai/api/v1', '   ', 'sk-test', async () => {
      n++;
      return { ok: true, status: 200, json: async () => ({}) };
    });
    expect(n).toBe(0);
    expect(out).toEqual({ total_cost_usd: null, error: 'missing generation_id' });
  });

  it('stops immediately on 401/403 and returns null (never 0)', async () => {
    let n = 0;
    const out = await readOpenRouterGenerationCost('https://openrouter.ai/api/v1', 'gen-1', 'bad', async () => {
      n++;
      return { ok: false, status: 401, json: async () => ({}) };
    }, { attempts: 3, retryDelayMs: 0 });
    expect(n).toBe(1);
    expect(out).toEqual({ total_cost_usd: null, error: 'HTTP 401' });
  });

  it('retries 404 (indexing lag), network blips, and missing total_cost, returning null if all attempts fail', async () => {
    let n = 0;
    const recovered = await readOpenRouterGenerationCost('https://openrouter.ai/api/v1', 'gen-lag', 'k', async () => {
      n++;
      if (n === 1) return { ok: false, status: 404, json: async () => ({}) };
      if (n === 2) throw new Error('network blip');
      return { ok: true, status: 200, json: async () => ({ data: { total_cost: 0.0014865 } }) };
    }, { attempts: 3, retryDelayMs: 0 });
    expect(n).toBe(3);
    expect(recovered).toEqual({ total_cost_usd: 0.0014865 });

    const missing = await readOpenRouterGenerationCost('https://openrouter.ai/api/v1', 'gen-null', 'k', async () => ({
      ok: true, status: 200, json: async () => ({ data: { total_cost: null } }),
    }), { attempts: 2, retryDelayMs: 0 });
    expect(missing).toEqual({ total_cost_usd: null, error: 'missing finite data.total_cost' });

    const nonErrorThrow = await readOpenRouterGenerationCost('https://openrouter.ai/api/v1', 'gen-str', 'k', async () => {
      throw 'socket reset';
    }, { attempts: 1, retryDelayMs: 0 });
    expect(nonErrorThrow).toEqual({ total_cost_usd: null, error: 'socket reset' });
  });
});
