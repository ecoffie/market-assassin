import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CLAUDE_THINKING_HEADROOM } from '@/lib/llm/claude-models';

/**
 * A briefing failed on every provider for a profile (the daily precompute, 2026-12-11 onward; that job is retired, the
 * router it shared with the weekly briefing is not):
 *  (a) OpenAI was sent 'claude-sonnet-4-20250514' (the primary-model env var used to name the Anthropic slot before
 *      #965312ed4 moved OpenAI first; a Claude id left in it now reaches the OpenAI slot) and returned 404;
 *  (b) Groq openai/gpt-oss-120b returned 413: the request (~21.8K tokens) is over its 8K tokens-per-minute limit;
 *  (c) the Claude fallback stopped at the 4,000-token answer budget and the truncation guard (#3300) rejected it.
 */
vi.mock('@/lib/llm/usage-cost', () => ({ recordLlmUsage: vi.fn(async () => {}) }));

const ENV = ['OPENAI_API_KEY', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'BRIEFING_ANTHROPIC_API_KEY', 'BRIEFING_WEEKLY_PRIMARY_MODEL', 'BRIEFING_WEEKLY_GROQ_MODEL', 'BRIEFING_WEEKLY_FALLBACK_MODEL'] as const;
const saved: Record<string, string | undefined> = {};
const calls: Array<{ host: string; body: Record<string, unknown> }> = [];

beforeEach(() => {
  vi.resetModules();
  for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; }
  calls.length = 0;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const host = new URL(String(url)).host;
    calls.push({ host, body: JSON.parse(String(init.body)) });
    if (host === 'api.anthropic.com') {
      return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '{"ok":true}' }], stop_reason: 'end_turn', usage: {} }), text: async () => '' } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: {} }), text: async () => '' } as unknown as Response;
  }));
});
afterEach(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('briefing router: no provider is sent a model it does not serve', () => {
  it('a Claude id left in BRIEFING_WEEKLY_PRIMARY_MODEL never reaches OpenAI; the OpenAI default is used', async () => {
    process.env.OPENAI_API_KEY = 'k';
    process.env.BRIEFING_WEEKLY_PRIMARY_MODEL = 'claude-sonnet-4-20250514';
    const { generateBriefingJson } = await import('./llm-router');
    const r = await generateBriefingJson('weekly', 's', 'u', 4000);
    expect(r).toMatchObject({ provider: 'openai', model: 'gpt-6-luna' });
    expect(calls[0]).toMatchObject({ host: 'api.openai.com', body: { model: 'gpt-6-luna' } });
  });

  it('every briefing route, under cross-provider overrides, names only ids its provider serves', async () => {
    Object.assign(process.env, {
      OPENAI_API_KEY: 'k', GROQ_API_KEY: 'g', ANTHROPIC_API_KEY: 'a',
      BRIEFING_WEEKLY_PRIMARY_MODEL: 'claude-sonnet-4-20250514',
      BRIEFING_WEEKLY_GROQ_MODEL: 'claude-haiku-5-5',
      BRIEFING_WEEKLY_FALLBACK_MODEL: 'gpt-4o-mini',
    });
    const { jobSlots, resolveSlot } = await import('@/lib/llm/model-table');
    const { modelMaker } = await import('@/lib/llm/model-makers');
    for (const task of ['weekly', 'pursuit']) {
      for (const slot of jobSlots(`briefing.${task}`)) {
        const model = resolveSlot(slot);
        const maker = modelMaker(model);
        if (slot.provider === 'anthropic') expect(maker, `${task} ${model}`).toBe('anthropic');
        else expect(maker, `${task} ${slot.provider} ${model}`).not.toBe('anthropic');
      }
    }
  });
});

describe('briefing router: a request over the provider limit is skipped, not sent', () => {
  it('an oversize request (~21.8K tokens) skips Groq (8K TPM) and goes to Claude', async () => {
    process.env.GROQ_API_KEY = 'g';
    process.env.ANTHROPIC_API_KEY = 'a';
    const big = 'x'.repeat(65_000); // ~21.7K tokens at the conservative 3 chars/token
    const { generateBriefingJson } = await import('./llm-router');
    const r = await generateBriefingJson('weekly', 's', big, 4000);
    expect(r.provider).toBe('anthropic');
    expect(calls.map((c) => c.host)).toEqual(['api.anthropic.com']);
  });

  it('a small request still goes to Groq', async () => {
    process.env.GROQ_API_KEY = 'g';
    const { generateBriefingJson } = await import('./llm-router');
    const r = await generateBriefingJson('weekly', 's', 'u', 500);
    expect(r.provider).toBe('groq');
  });

  it('when every provider is skipped or fails, the error names the skip', async () => {
    process.env.GROQ_API_KEY = 'g';
    const { generateBriefingJson } = await import('./llm-router');
    await expect(generateBriefingJson('weekly', 's', 'x'.repeat(65_000), 4000)).rejects.toThrow(/groq\/openai\/gpt-oss-120b: skipped.*8000/);
    expect(calls).toEqual([]);
  });
});

describe('briefing router: the Claude fallback has room for a briefing', () => {
  it('Claude 5.x gets twice the answer budget (plus thinking headroom), like the reasoning-family OpenAI route', async () => {
    process.env.ANTHROPIC_API_KEY = 'a';
    const { generateBriefingJson } = await import('./llm-router');
    await generateBriefingJson('weekly', 's', 'u', 4000);
    expect(calls[0].body.model).toBe('claude-sonnet-5-5');
    const answerBudget = Number(calls[0].body.max_tokens) - CLAUDE_THINKING_HEADROOM;
    expect(answerBudget).toBeGreaterThan(4000);
    expect(answerBudget).toBe(8000);
  });
});
