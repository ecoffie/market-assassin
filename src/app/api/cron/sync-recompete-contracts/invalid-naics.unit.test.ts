/**
 * A stored naics_code that is not a NAICS code (the "[object Object]" follow-on rows, 2026-11-29) must be
 * recorded as an error that names the value, WITHOUT a USASpending call, while real NAICS in the same run
 * still sync. Drives the real route with Supabase, USASpending and the follow-on lookup mocked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  targets: [] as Array<Record<string, unknown>>,
  fetched: [] as string[],
  attempts: [] as Array<Record<string, unknown>>,
  parents: [] as Array<{ contract_id: string; quality_flag: string | null }>,
  lookedUp: [] as string[],
  beforeLookup: () => {},
  stuck: new Set<string>(),
}));

vi.mock('@/lib/cron/cron-request-auth', () => ({ hasValidCronSecret: () => true }));
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: vi.fn(async () => undefined) }));
vi.mock('@/lib/recompete/find-followon-any', () => ({ findFollowOnAnyWinner: vi.fn(async (parent: { contract_id: string }, opts: { signal: AbortSignal }) => {
  opts.signal.throwIfAborted();
  h.lookedUp.push(parent.contract_id);
  h.beforeLookup();
  return h.stuck.has(parent.contract_id) ? { status: 'failed', error: 'timeout' } : { status: 'ok', outcome: 'unknown', award: null };
}), followOnRow: vi.fn(() => null) }));
vi.mock('@/lib/recompete/usaspending-sync', () => ({
  fetchExpiringForNaics: vi.fn(async ({ naics }: { naics: string }) => {
    h.fetched.push(naics);
    return { contracts: [], truncatedGroups: [] };
  }),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: async () => ({ data: h.targets, error: null }),
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      const chain = () => q;
      let limit = 0;
      const filters: Array<[string, unknown]> = [];
      let update: { quality_flag: string } | undefined;
      const addFilter = (column: string, value: unknown) => {
        filters.push([column, value]);
        return q;
      };
      Object.assign(q, {
        select: chain, eq: addFilter, is: addFilter, lt: chain, not: chain, in: addFilter, order: chain, abortSignal: chain,
        limit: (value: number) => { limit = value; return q; },
        upsert: (row: Record<string, unknown>) => {
          if (table === 'recompete_naics_sync') h.attempts.push(row);
          return Promise.resolve({ error: null });
        },
        update: (value: { quality_flag: string }) => { update = value; return q; },
        then: (res: (v: unknown) => unknown) => {
          const rows = table === 'recompete_opportunities'
            ? h.parents.filter((row) => filters.every(([key, value]) => Array.isArray(value) ? value.includes(row[key as keyof typeof row]) : row[key as keyof typeof row] === value))
            : [];
          if (update) for (const row of rows) row.quality_flag = update.quality_flag;
          return res({ data: limit ? rows.slice(0, limit) : rows, error: null, count: rows.length });
        },
      });
      return q;
    },
  }),
}));

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://sb.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  h.fetched = []; h.attempts = []; h.parents = []; h.lookedUp = []; h.beforeLookup = () => {}; h.stuck.clear();
  h.targets = [
    { naics_code: '[object Object]', row_count: 3, last_synced: '1970-01-01', last_result: 'error' },
    { naics_code: '236220', row_count: 10, last_synced: '1970-01-01', last_result: 'ok' },
  ];
});

describe('sync-recompete-contracts: an invalid stored NAICS value', () => {
  it('is recorded as an error naming the value, with NO USASpending call; real NAICS still sync', async () => {
    const { GET } = await import('./route');
    const res = await GET(new NextRequest('http://localhost/api/cron/sync-recompete-contracts?mode=execute&limit=5'));
    const body = await res.json();
    expect(h.fetched).toEqual(['236220']);
    const bad = h.attempts.find((a) => a.naics_code === '[object Object]');
    expect(bad).toMatchObject({ last_result: 'error' });
    expect(String(bad?.last_error)).toContain('invalid NAICS value stored in recompete_opportunities');
    expect(JSON.stringify(body)).toContain('invalid NAICS value');
  });
});

it('limits follow-on searches and resumes the remaining hidden rows on the next run', async () => {
  const { GET } = await import('./route');
  h.targets = [];
  h.parents = Array.from({ length: 7 }, (_, index) => ({ contract_id: String(index), quality_flag: null }));
  const execute = () => GET(new NextRequest('http://localhost/api/cron/sync-recompete-contracts?mode=execute'));

  expect((await execute()).status).toBe(200);
  expect(h.lookedUp).toEqual(['0', '1', '2', '3', '4']);
  expect(h.parents.map(({ quality_flag }) => quality_flag)).toEqual([
    'expired', 'expired', 'expired', 'expired', 'expired',
    'expired_followon_pending', 'expired_followon_pending',
  ]);

  expect((await execute()).status).toBe(200);
  expect(h.lookedUp).toEqual(['0', '1', '2', '3', '4', '5', '6']);
  expect(h.parents.every(({ quality_flag }) => quality_flag === 'expired')).toBe(true);
});

it('stops starting follow-on attempts when fewer than eight seconds remain in the batch', async () => {
  const { GET } = await import('./route');
  h.targets = [];
  h.parents = Array.from({ length: 2 }, (_, index) => ({ contract_id: String(index), quality_flag: null }));
  let elapsed = 0;
  const realNow = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow + elapsed);
  h.beforeLookup = () => { elapsed = 253_000; };
  try {
    const res = await GET(new NextRequest('http://localhost/api/cron/sync-recompete-contracts?mode=execute'));
    expect(res.status).toBe(200);
    expect(h.lookedUp).toEqual(['0']);
    expect(h.parents[1].quality_flag).toBe('expired_followon_pending');
  } finally {
    clock.mockRestore();
  }
});

it('retries a failed lookup twice without blocking later parents, then retires it as failed', async () => {
  const { GET } = await import('./route');
  h.targets = [];
  h.parents = ['stuck', 'other'].map((contract_id) => ({ contract_id, quality_flag: null }));
  h.stuck.add('stuck');
  const execute = () => GET(new NextRequest('http://localhost/api/cron/sync-recompete-contracts?mode=execute'));
  for (const expected of ['expired_followon_pending_1', 'expired_followon_pending_2', 'expired']) {
    const res = await execute();
    expect(await res.json()).toMatchObject({ followOnLookupsFailed: 1 });
    expect(h.parents.map((row) => row.quality_flag)).toEqual([expected, 'expired']);
  }
  await execute();
  expect(h.lookedUp).toEqual(['stuck', 'other', 'stuck', 'stuck']);
});
