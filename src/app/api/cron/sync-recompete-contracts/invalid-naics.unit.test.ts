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
}));

vi.mock('@/lib/cron/cron-request-auth', () => ({ hasValidCronSecret: () => true }));
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: vi.fn(async () => undefined) }));
vi.mock('@/lib/recompete/find-followon-any', () => ({ findFollowOnAnyWinner: vi.fn(async () => ({ status: 'ok', outcome: 'unknown', award: null })), followOnRow: vi.fn(() => null) }));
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
      Object.assign(q, {
        select: chain, eq: chain, is: chain, lt: chain, not: chain, in: chain, limit: chain, order: chain,
        upsert: (row: Record<string, unknown>) => {
          if (table === 'recompete_naics_sync') h.attempts.push(row);
          return Promise.resolve({ error: null });
        },
        update: () => ({ is: () => ({ lt: async () => ({ count: 0, error: null }) }) }),
        then: (res: (v: unknown) => unknown) => res({ data: [], error: null, count: 0 }),
      });
      return q;
    },
  }),
}));

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://sb.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  h.fetched = []; h.attempts = [];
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
