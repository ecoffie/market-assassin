import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * #2970 "truncation everywhere", callLLM. Every reply cut off at the token ceiling is REPORTED (tool_errors, reason
 * 'truncated'). A JSON call, or a prose call with requireComplete (text that is stored or parsed), treats it as a
 * failed attempt and moves to the next provider. Any other prose call gets the text back with `truncated: true`
 * (before: the same text with no flag in the type, so no caller could tell).
 */
const reported = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('./truncation', async (orig) => ({ ...(await orig<object>()), reportTruncation: async (e: Record<string, unknown>) => { reported.push(e); } }));
vi.mock('./usage-cost', () => ({ recordLlmUsage: async () => {} }));

const ORIGINAL_ENV = { ...process.env };
const hosts: string[] = [];
let finish: Record<string, string> = {};

beforeEach(() => {
  vi.resetModules();
  reported.length = 0;
  hosts.length = 0;
  finish = {};
  for (const k of ['LLM_CHAIN', 'LLM_OPENAI_MODEL', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'GROK_API_KEY', 'OPENAI_API_KEY']) delete process.env[k];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const host = new URL(String(url)).host;
    hosts.push(host);
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: `answer from ${host}` }, finish_reason: finish[host] ?? 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 9 } }) } as unknown as Response;
  }));
});
afterEach(() => { vi.unstubAllGlobals(); process.env = { ...ORIGINAL_ENV }; });

const call = async (opts: Record<string, unknown>) => (await import('./call-llm')).callLLM({ system: 's', user: 'u', tool: 't', maxTokens: 100, ...opts } as never);

describe('callLLM: prose replies cut off at the token ceiling', () => {
  it('a plain prose call gets the text with truncated: true, and the truncation is reported as a notice', async () => {
    process.env.OPENAI_API_KEY = 'k';
    finish['api.openai.com'] = 'length';
    const r = await call({ job: 'extraction' });
    expect(r).toMatchObject({ text: 'answer from api.openai.com', truncated: true });
    expect(reported).toEqual([expect.objectContaining({ site: 'callLLM', tool: 't', handling: 'notice', maxTokens: 100 })]);
  });

  it('requireComplete: a cut-off prose reply is a failed attempt and the next provider answers', async () => {
    process.env.OPENAI_API_KEY = 'k';
    process.env.GROQ_API_KEY = 'g';
    finish['api.openai.com'] = 'length';
    const r = await call({ job: 'extraction', requireComplete: true });
    expect(hosts).toEqual(['api.openai.com', 'api.groq.com']);
    expect(r).toMatchObject({ text: 'answer from api.groq.com' });
    expect(r.truncated).toBeFalsy();
    expect(reported).toEqual([expect.objectContaining({ handling: 'next_provider' })]);
  });

  it('requireComplete with no other provider fails and names the truncation', async () => {
    process.env.OPENAI_API_KEY = 'k';
    finish['api.openai.com'] = 'length';
    await expect(call({ job: 'extraction', requireComplete: true })).rejects.toThrow(/openai truncated at the token ceiling/);
  });

  it('a complete reply reports nothing', async () => {
    process.env.OPENAI_API_KEY = 'k';
    const r = await call({ job: 'extraction' });
    expect(r.truncated).toBeFalsy();
    expect(reported).toEqual([]);
  });
});
