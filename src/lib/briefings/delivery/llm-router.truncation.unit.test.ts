import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * #3278 eval: gpt-6-luna stopped at the 6,000-token ceiling on 5 of 5 weekly briefings and the cut-off JSON failed
 * to parse. A response that stops at the ceiling is now a FAILED attempt with a reason (the router tries the next
 * provider; with none left the error names the truncation), never text that is parsed into a partial briefing.
 * Reasoning-family OpenAI models get twice the ceiling; other models keep the requested one.
 */
vi.mock('@/lib/llm/usage-cost', () => ({ recordLlmUsage: vi.fn(async () => {}) }));

const ENV = ['OPENAI_API_KEY', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'BRIEFING_ANTHROPIC_API_KEY', 'BRIEFING_WEEKLY_PRIMARY_MODEL'] as const;
const saved: Record<string, string | undefined> = {};
const bodies: Array<{ host: string; body: Record<string, unknown> }> = [];
let openaiFinish = 'length';
let groqFinish = 'stop';

beforeEach(() => {
  vi.resetModules();
  for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; }
  bodies.length = 0;
  openaiFinish = 'length';
  groqFinish = 'stop';
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const host = new URL(String(url)).host;
    bodies.push({ host, body: JSON.parse(String(init.body)) });
    const finish = host === 'api.openai.com' ? openaiFinish : groqFinish;
    return {
      ok: true, status: 200,
      json: async () => ({ choices: [{ message: { content: '{"opportunities":[{"title":"cut' }, finish_reason: finish }], usage: {} }),
      text: async () => '',
    } as unknown as Response;
  }));
});
afterEach(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function router() {
  return import('./llm-router');
}

describe('briefing router: a truncated response is a failure with a reason', () => {
  it('with no other provider, the weekly call fails and the error names the truncation (no partial text returned)', async () => {
    process.env.OPENAI_API_KEY = 'k';
    const { generateBriefingJson } = await router();
    await expect(generateBriefingJson('weekly', 's', 'u', 6000)).rejects.toThrow(/truncated at the token ceiling/);
  });

  it('a truncated OpenAI answer falls through to the next provider, which answers', async () => {
    process.env.OPENAI_API_KEY = 'k';
    process.env.GROQ_API_KEY = 'g';
    groqFinish = 'stop';
    const { generateBriefingJson } = await router();
    const r = await generateBriefingJson('weekly', 's', 'u', 6000);
    expect(r.provider).toBe('groq');
    expect(bodies.map((b) => b.host)).toEqual(['api.openai.com', 'api.groq.com']);
  });

  it('a truncated Groq answer is a failure too', async () => {
    process.env.GROQ_API_KEY = 'g';
    groqFinish = 'length';
    const { generateBriefingJson } = await router();
    await expect(generateBriefingJson('weekly', 's', 'u', 6000)).rejects.toThrow(/Groq .* truncated/);
  });

  it('gpt-6-luna (the weekly default) gets twice the ceiling; gpt-4o-mini keeps the requested one', async () => {
    process.env.OPENAI_API_KEY = 'k';
    openaiFinish = 'stop';
    let { generateBriefingJson } = await router();
    await generateBriefingJson('weekly', 's', 'u', 6000);
    expect(bodies[0].body).toMatchObject({ model: 'gpt-6-luna', max_completion_tokens: 12000, reasoning_effort: 'none' });

    bodies.length = 0;
    vi.resetModules();
    process.env.BRIEFING_WEEKLY_PRIMARY_MODEL = 'gpt-4o-mini';
    ({ generateBriefingJson } = await router());
    await generateBriefingJson('weekly', 's', 'u', 6000);
    expect(bodies[0].body).toMatchObject({ model: 'gpt-4o-mini', max_completion_tokens: 6000 });
    expect(bodies[0].body).not.toHaveProperty('reasoning_effort');
  });
});
