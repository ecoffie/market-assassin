import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * #3278 found gpt-6-luna writing past the briefing token ceiling (cut-off JSON, 0/5 parsed). callLLM moves to luna too
 * (#3275), so a JSON call whose answer stops at the ceiling is now a FAILED attempt: its cost is logged, the next
 * provider is tried, and with none left the error names the truncation. A cut-off JSON answer is never returned.
 * Non-JSON (prose) answers keep today's behaviour. Reasoning-family OpenAI models get twice the requested ceiling.
 */
const usage = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock('./usage-cost', () => ({ recordLlmUsage: vi.fn(async (a: Record<string, unknown>) => { usage.calls.push(a); }) }));

const ORIGINAL_ENV = { ...process.env };
const sent: Array<{ host: string; body: Record<string, unknown> }> = [];
let finish: Record<string, string> = {};

beforeEach(() => {
  vi.resetModules();
  usage.calls.length = 0;
  sent.length = 0;
  finish = {};
  for (const k of ['LLM_CHAIN', 'LLM_OPENAI_MODEL', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'GROK_API_KEY', 'OPENAI_API_KEY']) delete process.env[k];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const host = new URL(String(url)).host;
    sent.push({ host, body: JSON.parse(String(init.body)) });
    if (host === 'api.anthropic.com') {
      return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '{"a":[1,' }], stop_reason: finish[host] ?? 'end_turn', usage: { input_tokens: 5, output_tokens: 9 } }) } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: finish[host] === 'length' ? '{"a":[1,' : '{"a":[1]}' }, finish_reason: finish[host] ?? 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 9 } }) } as unknown as Response;
  }));
});
afterEach(() => { vi.unstubAllGlobals(); process.env = { ...ORIGINAL_ENV }; });

async function callLLM() {
  return (await import('./call-llm')).callLLM;
}

describe('callLLM: a JSON answer cut off at the token ceiling is a failure with a reason', () => {
  it('with no other provider, the call fails and names the truncation; its cost is still logged', async () => {
    process.env.OPENAI_API_KEY = 'k';
    finish['api.openai.com'] = 'length';
    const call = await callLLM();
    await expect(call({ system: 's', user: 'u', json: true, job: 'reasoning', tool: 't' })).rejects.toThrow(/openai truncated at the token ceiling/);
    expect(usage.calls).toHaveLength(1);
    expect(usage.calls[0]).toMatchObject({ tool: 't', provider: 'openai' });
  });

  it('a truncated OpenAI JSON answer falls through to the next provider', async () => {
    process.env.OPENAI_API_KEY = 'k';
    process.env.GROQ_API_KEY = 'g';
    finish['api.openai.com'] = 'length';
    const r = await (await callLLM())({ system: 's', user: 'u', json: true, job: 'extraction' });
    expect(r.provider).toBe('groq70b');
    expect(r.text).toBe('{"a":[1]}');
  });

  it('a truncated Claude JSON answer (stop_reason max_tokens) is a failure too', async () => {
    process.env.ANTHROPIC_API_KEY = 'a';
    finish['api.anthropic.com'] = 'max_tokens';
    await expect((await callLLM())({ system: 's', user: 'u', json: true, job: 'drafting' })).rejects.toThrow(/claude truncated/);
  });

  it('a non-JSON (prose) answer at the ceiling is returned as before', async () => {
    process.env.OPENAI_API_KEY = 'k';
    finish['api.openai.com'] = 'length';
    const r = await (await callLLM())({ system: 's', user: 'u', job: 'reasoning' });
    expect(r.provider).toBe('openai');
  });

  it('a reasoning-family OpenAI model gets twice the requested ceiling; gpt-4o-mini keeps it', async () => {
    process.env.OPENAI_API_KEY = 'k';
    process.env.LLM_OPENAI_MODEL = 'gpt-6-luna';
    await (await callLLM())({ system: 's', user: 'u', job: 'reasoning', maxTokens: 900 });
    expect(sent[0].body).toMatchObject({ model: 'gpt-6-luna', max_completion_tokens: 1800 });
    vi.resetModules();
    sent.length = 0;
    process.env.LLM_OPENAI_MODEL = 'gpt-4o-mini';
    await (await callLLM())({ system: 's', user: 'u', job: 'reasoning', maxTokens: 900 });
    expect(sent[0].body).toMatchObject({ model: 'gpt-4o-mini', max_tokens: 900 });
  });
});
