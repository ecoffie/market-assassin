/**
 * #2970 step 1: cached-input, cache-write and reasoning tokens are recorded and priced, and the two providers'
 * usage conventions are never mixed up. Prices: OpenAI pricing page (2026-12-04); Claude models reference.
 */
import { describe, it, expect, vi } from 'vitest';
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
import { costOf, normalizeUsage, addUsage, usageRow, recordLlmUsage } from './usage-cost';

const M = 1_000_000;

describe('normalizeUsage', () => {
  it('OpenAI: cached and reasoning counts are subsets of the totals', () => {
    expect(normalizeUsage({ prompt_tokens: 10_000, completion_tokens: 900, prompt_tokens_details: { cached_tokens: 8_000 }, completion_tokens_details: { reasoning_tokens: 600 } }))
      .toEqual({ prompt_tokens: 10_000, completion_tokens: 900, cached_input_tokens: 8_000, cache_write_tokens: null, cache_write_1h_tokens: null, reasoning_tokens: 600 });
  });
  it('Anthropic: input_tokens excludes the cache, so the whole prompt is the sum', () => {
    expect(normalizeUsage({ input_tokens: 200, cache_read_input_tokens: 9_000, cache_creation_input_tokens: 800, output_tokens: 300, cache_creation: { ephemeral_5m_input_tokens: 500, ephemeral_1h_input_tokens: 300 } }))
      .toEqual({ prompt_tokens: 10_000, completion_tokens: 300, cached_input_tokens: 9_000, cache_write_tokens: 800, cache_write_1h_tokens: 300, reasoning_tokens: null });
  });
  it('a count the provider did not report stays null, never 0 (Groq sends no details)', () => {
    const u = normalizeUsage({ prompt_tokens: 50, completion_tokens: 5 });
    expect(u?.cached_input_tokens).toBeNull();
    expect(u?.reasoning_tokens).toBeNull();
  });
  it('an already-normalized usage passes through unchanged', () => {
    const u = { prompt_tokens: 10, completion_tokens: 2, cached_input_tokens: 4, cache_write_tokens: null, cache_write_1h_tokens: null, reasoning_tokens: 1 };
    expect(normalizeUsage(u)).toEqual(u);
  });
});

describe('costOf prices the cache at the real rates', () => {
  it('OpenAI cached input: gpt-6-luna 1M prompt with 800K cached = 200K × $0.10 + 800K × $0.01', () => {
    expect(costOf('gpt-6-luna', { prompt_tokens: M, completion_tokens: 0, cached_input_tokens: 800_000 })).toBeCloseTo(0.02 + 0.008, 6);
  });
  it('gpt-6-terra cached input is priced at 0.1x until the 0.05x page line is confirmed (Reviewer B, #2971)', () => {
    expect(costOf('gpt-6.1-terra', { prompt_tokens: M, completion_tokens: 0, cached_input_tokens: M })).toBeCloseTo(0.10, 6);
  });
  it('reasoning tokens are inside completion_tokens: not billed twice', () => {
    expect(costOf('gpt-6-luna', { prompt_tokens: 0, completion_tokens: M, reasoning_tokens: 700_000 })).toBeCloseTo(0.5, 6);
  });
  it('Claude Opus 5.5: reads at $0.20 (0.05x), 5-minute writes at 1.25x, 1-hour writes at 2x', () => {
    const u = normalizeUsage({ input_tokens: 100_000, cache_read_input_tokens: 600_000, cache_creation_input_tokens: 300_000, output_tokens: 0, cache_creation: { ephemeral_1h_input_tokens: 100_000 } });
    // 0.1M × 4 + 0.6M × 0.20 + 0.2M × 5 + 0.1M × 8
    expect(costOf('claude-opus-5-5', u)).toBeCloseTo(0.4 + 0.12 + 1.0 + 0.8, 6);
  });
  it('the old research-mode formula (reads at 0.1x) overstated an Opus 5.5 cache-heavy turn', () => {
    const real = costOf('claude-opus-5-5', { prompt_tokens: M, completion_tokens: 0, cached_input_tokens: M });
    expect(real).toBeCloseTo(0.2, 6); // 0.05x, not the 0.4 that 0.1x gave
  });
  it('a usage with no cache fields costs exactly what it did before (all prompt at the input price)', () => {
    expect(costOf('gpt-4o', { prompt_tokens: M, completion_tokens: M })).toBeCloseTo(12.5, 6);
    expect(costOf('claude-opus-5-5', { prompt_tokens: M, completion_tokens: M })).toBeCloseTo(24, 6);
  });
  it('corrected list prices: gpt-4.1-mini 0.40/1.60, gpt-4.1 2.00/8.00, Haiku 4.5 1.00/5.00', () => {
    expect(costOf('gpt-4.1-mini', { prompt_tokens: M, completion_tokens: M })).toBeCloseTo(2.0, 6);
    expect(costOf('gpt-4.1', { prompt_tokens: M, completion_tokens: M })).toBeCloseTo(10.0, 6);
    expect(costOf('claude-haiku-4-5-20251001', { prompt_tokens: M, completion_tokens: M })).toBeCloseTo(6.0, 6);
  });
  it('a cache count larger than the prompt is clamped (never a negative uncached remainder)', () => {
    expect(costOf('gpt-6-luna', { prompt_tokens: 100, completion_tokens: 0, cached_input_tokens: 500 })).toBeGreaterThanOrEqual(0);
  });
});

describe('addUsage', () => {
  it('sums rounds; unknown + unknown stays unknown, known + unknown is the known part', () => {
    const a = normalizeUsage({ prompt_tokens: 10, completion_tokens: 1 });
    const b = normalizeUsage({ prompt_tokens: 20, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 5 } });
    const s = addUsage(a, b)!;
    expect(s.prompt_tokens).toBe(30);
    expect(s.cached_input_tokens).toBe(5);
    expect(s.reasoning_tokens).toBeNull();
  });
});

describe('recordLlmUsage', () => {
  it('writes the new columns; a raw Anthropic usage object is normalized', () => {
    const { extended } = usageRow({ tool: 't', provider: 'claude', model: 'claude-sonnet-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 } });
    expect(extended).toMatchObject({ prompt_tokens: 100, cached_input_tokens: 90, cache_write_tokens: null, reasoning_tokens: null });
  });
  it('a call billed per unit records its quantity and its own cost', () => {
    const { extended } = usageRow({ tool: 'voice', provider: 'openai', model: 'whisper-1', costUsd: 0.0042, billedUnits: 42, billedUnit: 'audio_second' });
    expect(extended).toMatchObject({ cost_usd: 0.0042, billed_units: 42, billed_unit: 'audio_second', prompt_tokens: 0 });
  });
  it('before the migration is applied, a missing-column refusal falls back to the legacy row', async () => {
    const inserts: Array<Record<string, unknown>> = [];
    const db = () => ({ from: () => ({ insert: async (row: Record<string, unknown>) => {
      inserts.push(row);
      return 'cached_input_tokens' in row ? { error: { code: 'PGRST204', message: "Could not find the 'billed_unit' column of 'llm_usage_log' in the schema cache" } } : { error: null };
    } }) }) as never;
    await recordLlmUsage({ tool: 't', model: 'gpt-4o', usage: { prompt_tokens: M, completion_tokens: 0, cached_input_tokens: M } }, db);
    expect(inserts).toHaveLength(2);
    expect('cached_input_tokens' in inserts[1]).toBe(false);
    expect(inserts[1].cost_usd).toBeCloseTo(1.25, 5); // still priced at the cached rate
  });
  it('any other insert error does not trigger a second write', async () => {
    const inserts: unknown[] = [];
    const db = () => ({ from: () => ({ insert: async (row: unknown) => { inserts.push(row); return { error: { code: '42501', message: 'permission denied' } }; } }) }) as never;
    await recordLlmUsage({ tool: 't', model: 'gpt-4o' }, db);
    expect(inserts).toHaveLength(1);
  });
});

describe('calls not billed per token, and unpriced models (#2970 PR B)', () => {
  it('Whisper: $0.006 per minute of audio', async () => {
    const { whisperCost } = await import('./usage-cost');
    expect(whisperCost(90)).toBeCloseTo(0.009, 6);
  });
  it('embeddings: text-embedding-3-small $0.02 per 1M input tokens, no output', () => {
    expect(costOf('text-embedding-3-small', { prompt_tokens: 1_000_000, completion_tokens: 0 })).toBeCloseTo(0.02, 6);
  });
  it('an unpriced model logs cost NULL (unknown), never $0', () => {
    expect(usageRow({ tool: 't', model: 'sonar', usage: { prompt_tokens: 10, completion_tokens: 5 } }).extended.cost_usd).toBeNull();
  });
  it('Perplexity: the provider-reported charge is used when present; absent, cost stays NULL', async () => {
    const { perplexityUsageFields } = await import('./usage-cost');
    const withCost = usageRow({ tool: 't', provider: 'perplexity', model: 'sonar', ...perplexityUsageFields({ prompt_tokens: 100, completion_tokens: 50, cost: { total_cost: 0.0061 } }) }).extended;
    expect(withCost).toMatchObject({ cost_usd: 0.0061, billed_units: 1, billed_unit: 'request', prompt_tokens: 100 });
    const without = usageRow({ tool: 't', provider: 'perplexity', model: 'sonar', ...perplexityUsageFields({ prompt_tokens: 100, completion_tokens: 50 }) }).extended;
    expect(without.cost_usd).toBeNull();
  });
});
