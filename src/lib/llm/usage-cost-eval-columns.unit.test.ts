/**
 * usage-cost.ts: unknown cost is NULL (never $0), and the eval columns (fixture_id, eval_pass) from
 * 20261220_llm_usage_eval_fixture.sql fall back extended -> withoutEval -> legacy until that migration is applied.
 * Moved here from the notice-verify PR (#3553), which no longer depends on these columns.
 */
import { describe, expect, it, vi } from 'vitest';
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
import { hasTokens, recordLlmUsage, usageRow } from './usage-cost';

describe('usageRow: unknown cost is NULL, never 0', () => {
  it('logs NULL for a priced model with no or zero-token usage', () => {
    expect(usageRow({ tool: 't', model: 'gpt-4o' }).legacy.cost_usd).toBeNull();
    expect(usageRow({ tool: 't', model: 'gpt-4o', usage: {} }).legacy.cost_usd).toBeNull();
    expect(usageRow({ tool: 't', model: 'gpt-4o', usage: { prompt_tokens: 0, completion_tokens: 0 } }).legacy.cost_usd).toBeNull();
    expect(usageRow({ tool: 't', model: 'gpt-4o', usage: { prompt_tokens: 10, completion_tokens: 5 } }).legacy.cost_usd).toBeGreaterThan(0);
  });

  it('does not use a negative reported cost', () => {
    expect(usageRow({ tool: 't', model: 'gpt-4o', costUsd: -1 }).legacy.cost_usd).toBeNull();
  });

  it('hasTokens is true only when a prompt or completion token was counted', () => {
    expect(hasTokens(undefined)).toBe(false);
    expect(hasTokens({ prompt_tokens: 0, completion_tokens: 0 })).toBe(false);
    expect(hasTokens({ prompt_tokens: 1, completion_tokens: 0 })).toBe(true);
  });

  it('omits fixture_id and eval_pass on a non-eval row, so it never hits the missing-column fallback', () => {
    const normal = usageRow({ tool: 'mindy_chat', model: 'gpt-4o', usage: { prompt_tokens: 10, completion_tokens: 5 } });
    expect('fixture_id' in normal.extended).toBe(false);
    expect('eval_pass' in normal.extended).toBe(false);
  });

  it('logs an unmeasured eval call with cost NULL, eval_pass NULL and its fixture_id', async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const db = () => ({ from: () => ({ insert: async (row: Record<string, unknown>) => { inserted.push(row); return { error: null }; } }) }) as never;
    await recordLlmUsage({ tool: 'notice_verify', model: 'gpt-4o', fixtureId: 'winhall-brook-2026-12', evalPass: null }, db);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ cost_usd: null, eval_pass: null, fixture_id: 'winhall-brook-2026-12' });
  });
});

describe('recordLlmUsage missing-column fallback (extended -> withoutEval -> legacy)', () => {
  const missing = (code = 'PGRST204') => ({ error: { code, message: "Could not find the 'fixture_id' column of 'llm_usage_log' in the schema cache" } });
  const ok = { error: null };

  const scripted = (results: Array<{ error: unknown } | Error>) => {
    const inserted: Array<Record<string, unknown>> = [];
    const db = () => ({
      from: (table: string) => {
        expect(table).toBe('llm_usage_log');
        return {
          insert: async (row: Record<string, unknown>) => {
            inserted.push(row);
            const next = results[inserted.length - 1] ?? ok;
            if (next instanceof Error) throw next;
            return next;
          },
        };
      },
    }) as never;
    return { inserted, db };
  };

  const evalCall = {
    tool: 'notice_verify',
    model: 'gpt-4o',
    usage: { prompt_tokens: 1000, completion_tokens: 200, cached_input_tokens: 400, reasoning_tokens: 50 },
    fixtureId: 'winhall-brook-2026-12',
    evalPass: true,
  };

  it('writes the full extended row once when no column is missing', async () => {
    const { inserted, db } = scripted([ok]);
    await expect(recordLlmUsage(evalCall, db)).resolves.toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ fixture_id: 'winhall-brook-2026-12', eval_pass: true, cached_input_tokens: 400, reasoning_tokens: 50 });
  });

  it('hop 1: PGRST204 on the extended row retries without fixture_id/eval_pass and keeps the other extended columns', async () => {
    const { inserted, db } = scripted([missing(), ok]);
    await expect(recordLlmUsage(evalCall, db)).resolves.toBe(true);
    expect(inserted).toHaveLength(2);
    expect('fixture_id' in inserted[1]).toBe(false);
    expect('eval_pass' in inserted[1]).toBe(false);
    expect(inserted[1]).toMatchObject({ tool: 'notice_verify', model: 'gpt-4o', prompt_tokens: 1000, cached_input_tokens: 400, reasoning_tokens: 50 });
    expect(Number(inserted[1].cost_usd)).toBeGreaterThan(0);
  });

  it('hop 2: PGRST204 on both the extended and withoutEval rows falls back to the legacy row only', async () => {
    const { inserted, db } = scripted([missing(), missing(), ok]);
    await expect(recordLlmUsage(evalCall, db)).resolves.toBe(true);
    expect(inserted).toHaveLength(3);
    const legacyKeys = ['user_email', 'tool', 'job', 'provider', 'model', 'prompt_tokens', 'completion_tokens', 'cost_usd'].sort();
    expect(Object.keys(inserted[2]).sort()).toEqual(legacyKeys);
    expect(inserted[2]).toMatchObject({ tool: 'notice_verify', model: 'gpt-4o', prompt_tokens: 1000, completion_tokens: 200 });
    expect(Number(inserted[2].cost_usd)).toBeGreaterThan(0);
  });

  it('a non-eval row refused as a missing column goes straight to legacy (one retry, no withoutEval hop)', async () => {
    const { inserted, db } = scripted([missing('42703'), ok]);
    await expect(recordLlmUsage({ tool: 'mindy_chat', model: 'gpt-4o', usage: { prompt_tokens: 10, completion_tokens: 5 } }, db)).resolves.toBe(true);
    expect(inserted).toHaveLength(2);
    expect('cached_input_tokens' in inserted[0]).toBe(true);
    expect('cached_input_tokens' in inserted[1]).toBe(false);
  });

  it('recognizes a missing-column message without a code', async () => {
    const { inserted, db } = scripted([{ error: { message: 'column "fixture_id" of relation "llm_usage_log" does not exist' } }, ok]);
    await recordLlmUsage(evalCall, db);
    expect(inserted).toHaveLength(2);
  });

  it('does not fall back on an error that is not a missing column', async () => {
    const { inserted, db } = scripted([{ error: { code: '23505', message: 'duplicate key' } }]);
    await expect(recordLlmUsage(evalCall, db)).resolves.toBe(false);
    expect(inserted).toHaveLength(1);
  });

  it('stops after withoutEval when that failure is not a missing column (no legacy write)', async () => {
    const { inserted, db } = scripted([missing(), { error: { code: '57014', message: 'statement timeout' } }]);
    await expect(recordLlmUsage(evalCall, db)).resolves.toBe(false);
    expect(inserted).toHaveLength(2);
  });

  it('never throws when the legacy write or the client itself fails', async () => {
    const legacyFails = scripted([missing(), missing(), new Error('network down')]);
    await expect(recordLlmUsage(evalCall, legacyFails.db)).resolves.toBe(false);
    expect(legacyFails.inserted).toHaveLength(3);
    await expect(recordLlmUsage(evalCall, (() => { throw new Error('no client'); }) as never)).resolves.toBe(false);
  });
});

describe('usageRow prices a summed research row request by request (Dec 16 Haiku research cost overstated)', () => {
  const req = { prompt_tokens: 60_000, completion_tokens: 1_000 };
  const sum = { prompt_tokens: 120_000, completion_tokens: 2_000 };
  it('two 60k Haiku requests log the short-tier price, not the 120k long-tier price of their sum', () => {
    expect(usageRow({ tool: 'chat', job: 'research_mode', model: 'claude-haiku-5-5', usage: sum, requests: [req, req] }).legacy.cost_usd).toBe(0.013);
    expect(usageRow({ tool: 'chat', job: 'research_mode', model: 'claude-haiku-5-5', usage: sum }).legacy.cost_usd).toBe(0.065);
  });
  it('an unknown request keeps the summed price; a provider-reported cost still wins', () => {
    expect(usageRow({ tool: 'chat', model: 'claude-haiku-5-5', usage: sum, requests: [req, null] }).legacy.cost_usd).toBe(0.065);
    expect(usageRow({ tool: 'chat', model: 'claude-haiku-5-5', usage: sum, requests: [] }).legacy.cost_usd).toBe(0.065);
    expect(usageRow({ tool: 'chat', model: 'claude-haiku-5-5', usage: sum, requests: [req, req], costUsd: 0.5 }).legacy.cost_usd).toBe(0.5);
  });
  it('an empty or unrecognised request is unknown usage: the summed price is kept, never $0 or half (Neon on #3590)', () => {
    for (const requests of [[{}, {}], [req, {}], [req, { foo: 1 }], [{ prompt_tokens: 0, completion_tokens: 0 }]]) {
      expect(usageRow({ tool: 'chat', model: 'claude-haiku-5-5', usage: sum, requests }).legacy.cost_usd).toBe(0.065);
    }
  });
  it('an unpriced model still logs NULL, never a per-request $0', () => {
    expect(usageRow({ tool: 'chat', model: 'mystery-model', usage: sum, requests: [req, req] }).legacy.cost_usd).toBeNull();
  });
});
