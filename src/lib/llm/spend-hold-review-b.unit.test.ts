/**
 * Reviewer B (Gemini 4 Neon) on #3666 at e0f913d59: the hold must not be released on a cost row with no price, an
 * expired hold must stop counting everywhere the month is summed, holds are not LLM calls in the cost monitors, the
 * release is bounded like the hold, and the lock URL and key are normalized. Each case fails on c62440263.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { recordLlmUsage, readMonthSpend } from './usage-cost';
import { reserveMonthSpend, spendLockDbUrl, RESERVATION_TOOL } from './spend-reservation';
import type { SqlClient } from './spend-reservation';
import { evaluateSpendAlert } from './spend-alert';
import { aggregateByDay } from './spend-watch';

afterEach(() => { vi.useRealTimers(); });

/** A PostgREST-shaped client whose inserts all succeed. */
function okDb() {
  const chain: Record<string, unknown> = {};
  chain.from = () => chain;
  chain.insert = async () => ({ error: null });
  return () => chain as never;
}

describe('a saved cost row with no price does not account for the call', () => {
  it('resolves false for a NULL-cost row (a billed answer cut off before its usage arrived), true for a priced one', async () => {
    // Saved, but nothing was measured: cost_usd is NULL.
    await expect(recordLlmUsage({ tool: 'chat', provider: 'anthropic', model: 'claude-opus-5-5' }, okDb())).resolves.toBe(false);
    await expect(recordLlmUsage({ tool: 'chat', provider: 'anthropic', model: 'claude-opus-5-5', usage: { prompt_tokens: 100, completion_tokens: 10 } }, okDb())).resolves.toBe(true);
  });

  it('resolves false for a priced row whose per-request list has an unknown entry (a lost request; Codex at aef8ee733)', async () => {
    const u = { prompt_tokens: 100, completion_tokens: 10 };
    await expect(recordLlmUsage({ tool: 'chat', job: 'research_mode', provider: 'anthropic', model: 'claude-opus-5-5', usage: u, requests: [u, null] }, okDb())).resolves.toBe(false);
    await expect(recordLlmUsage({ tool: 'chat', job: 'research_mode', provider: 'anthropic', model: 'claude-opus-5-5', usage: u, requests: [u] }, okDb())).resolves.toBe(true);
  });
});

describe('the month sum counts a hold only while it is live', () => {
  it('readMonthSpend leaves out an expired spend_reservation row, keeps a live one and every real cost', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T15:00:00.000Z'));
    const rows = [
      { cost_usd: 1, tool: 'chat', created_at: '2026-12-24T09:00:00.000Z' },
      { cost_usd: 0.6, tool: RESERVATION_TOOL, created_at: '2026-12-24T14:30:00.000Z' }, // expired (30 min old)
      { cost_usd: 0.6, tool: RESERVATION_TOOL, created_at: '2026-12-24T14:58:00.000Z' }, // live (2 min old)
    ];
    const chain: Record<string, unknown> = {};
    for (const m of ['from', 'select', 'eq', 'gte', 'order']) chain[m] = () => chain;
    chain.range = async () => ({ data: rows, error: null });
    const r = await readMonthSpend('a@example.com', () => chain as never);
    expect(r.complete).toBe(true);
    expect(r.usd).toBeCloseTo(1.6, 5);
  });
});

describe('cost monitors leave spending holds out', () => {
  const now = new Date('2026-12-24T15:00:00.000Z');
  const hold = { tool: RESERVATION_TOOL, provider: null, job: 'standard', model: null, cost_usd: 0.6, created_at: '2026-12-24T14:00:00.000Z' };
  const call = { tool: 'chat', provider: 'anthropic', job: null, model: 'claude-opus-5-5', cost_usd: 0.3, created_at: '2026-12-24T14:01:00.000Z' };

  it('the spend alert counts only the LLM call', () => {
    const rep = evaluateSpendAlert({ rows: [hold, hold, call], complete: true }, { rows: [], complete: true }, now);
    expect(rep.totals.recent_calls).toBe(1);
    expect(rep.totals.recent_cost_usd).toBeCloseTo(0.3, 5);
  });

  it('the daily spend watch counts only the LLM call', () => {
    const day = aggregateByDay([hold, call]).get('2026-12-24');
    expect(day?.rows).toBe(1);
    expect(day?.total).toBeCloseTo(0.3, 5);
    expect(day?.byTool.has(RESERVATION_TOOL)).toBe(false);
  });
});

describe('the release is bounded like the hold', () => {
  it('runs the update inside a transaction with a lock and statement timeout', async () => {
    const log: string[] = [];
    const client: SqlClient = {
      query: async (text: string) => {
        log.push(text.replace(/\s+/g, ' ').trim());
        if (/^INSERT/i.test(text.trim())) return { rows: [{ id: 7 }] };
        if (/SUM\(/.test(text)) return { rows: [{ usd: 0 }] };
        return { rows: [] };
      },
      release: () => {},
    };
    const r = await reserveMonthSpend('a@example.com', { estimateUsd: 0.6, ceilingUsd: 15, connect: async () => client });
    expect(r.state).toBe('under');
    log.length = 0;
    await r.release();
    const upd = log.findIndex((l) => /^UPDATE llm_usage_log SET cost_usd = 0 WHERE id/.test(l));
    expect(upd).toBeGreaterThan(0);
    expect(log.slice(0, upd).some((l) => l === 'BEGIN')).toBe(true);
    expect(log.slice(0, upd).some((l) => /SET LOCAL statement_timeout/.test(l))).toBe(true);
    expect(log.slice(0, upd).some((l) => /SET LOCAL lock_timeout/.test(l))).toBe(true);
    expect(log.slice(upd + 1).some((l) => l === 'COMMIT')).toBe(true);
  });
});

describe('the lock URL and key are normalized', () => {
  it('a pooler URL with no port goes to the transaction port 6543', () => {
    const url = spendLockDbUrl({ DATABASE_URL: 'postgresql://u:p@aws-0-us-east-1.pooler.supabase.com/postgres' });
    expect(url && new URL(url).port).toBe('6543');
  });

  it('the account lock key ignores case and surrounding spaces', async () => {
    const lockKeys: unknown[] = [];
    const client: SqlClient = {
      query: async (text: string, params?: unknown[]) => {
        if (/pg_advisory_xact_lock/.test(text)) lockKeys.push(params?.[0]);
        if (/^\s*INSERT/i.test(text)) return { rows: [{ id: 1 }] };
        if (/SUM\(/.test(text)) return { rows: [{ usd: 0 }] };
        return { rows: [] };
      },
      release: () => {},
    };
    await reserveMonthSpend('A@Example.com ', { estimateUsd: 0.6, ceilingUsd: 15, connect: async () => client });
    // Normalized before the query (spend-reservation.ts), with the same spelling the month's rows and the hold use.
    expect(lockKeys).toEqual(['a@example.com']);
  });
});
