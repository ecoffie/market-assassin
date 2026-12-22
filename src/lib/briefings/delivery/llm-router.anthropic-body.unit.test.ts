import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * scripts/eval-briefing-daily.ts measures a Claude reference arm with the router's own Claude request
 * (anthropicBriefingBody + claudeBriefingPrompt). Exporting them must not change a byte of what the router sends:
 * the pinned body below is what the router sent before the export.
 */
vi.mock('@/lib/llm/usage-cost', () => ({ recordLlmUsage: vi.fn(async () => {}) }));

const ENV = ['OPENAI_API_KEY', 'GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'BRIEFING_ANTHROPIC_API_KEY', 'BRIEFING_DAILY_FALLBACK_MODEL'] as const;
const saved: Record<string, string | undefined> = {};
const sent: Array<{ url: string; body: string }> = [];

beforeEach(() => {
  vi.resetModules();
  for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; }
  sent.length = 0;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), body: String(init.body) });
    return {
      ok: true, status: 200,
      json: async () => ({ content: [{ type: 'text', text: '{}' }], stop_reason: 'end_turn', usage: {} }),
      text: async () => '',
    } as unknown as Response;
  }));
  process.env.ANTHROPIC_API_KEY = 'a'; // only Claude is configured, so the daily route is its Claude fallback
});
afterEach(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('briefing router: the Claude request body', () => {
  it('sends exactly the pinned body (unchanged by the export)', async () => {
    const { generateBriefingJson } = await import('./llm-router');
    await generateBriefingJson('daily', 's', 'u', 4000);
    expect(sent.map((s) => s.url)).toEqual(['https://api.anthropic.com/v1/messages']);
    expect(sent[0].body).toBe(
      '{"model":"claude-haiku-5-5","max_tokens":10048,"output_config":{"effort":"low"},'
      + '"messages":[{"role":"user","content":"s\\n\\nu\\n\\nRespond with valid JSON only."}]}',
    );
  });

  it('anthropicBriefingBody(claudeBriefingPrompt(...)) is byte-identical to what the router sends', async () => {
    for (const model of ['claude-haiku-5-5', 'claude-opus-5-5', 'claude-haiku-4-5-20251001']) {
      sent.length = 0;
      process.env.BRIEFING_DAILY_FALLBACK_MODEL = model;
      vi.resetModules();
      const r = await import('./llm-router');
      await r.generateBriefingJson('daily', 'SYS', 'USER', 4000);
      expect(sent[0].body).toBe(JSON.stringify(r.anthropicBriefingBody(model, r.claudeBriefingPrompt('SYS', 'USER'), 4000)));
    }
  });

  it('a Claude 5.x model gets twice the answer budget plus thinking headroom; an older model gets the budget', async () => {
    const { anthropicBriefingBody } = await import('./llm-router');
    expect(anthropicBriefingBody('claude-opus-5-5', 'p', 4000)).toMatchObject({ max_tokens: 10048, output_config: { effort: 'low' } });
    const old = anthropicBriefingBody('claude-haiku-4-5-20251001', 'p', 4000);
    expect(old.max_tokens).toBe(4000);
    expect(old).not.toHaveProperty('output_config');
  });
});
