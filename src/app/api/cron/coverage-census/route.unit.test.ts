import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
process.env.CRON_SECRET = 'test-cron-secret';

const state = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; source_agency: string; bureau: string | null }>,
  pageError: null as { message: string } | null,
  inserts: [] as unknown[],
  insertError: null as { message: string } | null,
  outcomes: [] as unknown[][],
  purgeError: null as { message: string } | null,
}));
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: vi.fn(async (...a: unknown[]) => { state.outcomes.push(a); }) }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: async (fn: string) => (fn === 'purge_coverage_gaps' ? { data: 7, error: state.purgeError } : { data: null, error: { message: 'unknown rpc' } }),
    from: (table: string) => {
      if (table === 'data_coverage_census') return { insert: async (rows: unknown) => { state.inserts.push(rows); return { error: state.insertError }; } };
      let after: string | null = null;
      let lim = 1000;
      const q: Record<string, unknown> = {
        select: () => q, order: () => q,
        limit: (n: number) => { lim = n; return q; },
        gt: (_c: string, v: string) => { after = v; return q; },
        then: (resolve: (v: unknown) => unknown) => {
          if (state.pageError) return resolve({ data: null, error: state.pageError });
          const start = after ? state.rows.findIndex((r) => r.id === after) + 1 : 0;
          return resolve({ data: state.rows.slice(start, start + lim), error: null });
        },
      };
      return q;
    },
  }),
}));

const { GET } = await import('./route');
const call = (headers: Record<string, string> = { authorization: 'Bearer test-cron-secret', 'x-cron-dispatch': '1' }, qs = '') =>
  GET(new NextRequest(`http://localhost/api/cron/coverage-census${qs}`, { headers }));

beforeEach(() => {
  state.rows = [
    { id: 'a1', source_agency: 'HHS', bureau: 'HHS CDC' }, { id: 'a2', source_agency: 'HHS', bureau: 'HHS CDC' },
    { id: 'a3', source_agency: 'DOJ', bureau: 'FBI-1549' },
  ];
  state.pageError = null; state.inserts = []; state.insertError = null; state.outcomes = []; state.purgeError = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('/api/cron/coverage-census', () => {
  it('refuses without the cron bearer (x-vercel-cron alone is NOT auth)', async () => {
    expect((await call({ 'x-vercel-cron': '1' })).status).toBe(401);
    expect((await call({ authorization: 'Bearer wrong' })).status).toBe(401);
    expect(state.inserts).toEqual([]);
  });

  it('the dispatcher (Bearer CRON_SECRET + x-cron-dispatch) writes ONE snapshot with one shared taken_at', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(state.inserts).toHaveLength(1);
    const rows = state.inserts[0] as Array<Record<string, unknown>>;
    expect(rows.map((r) => [r.source_agency, r.bureau, r.rows, r.domain])).toEqual([['DOJ', 'FBI-1549', 1, 'forecast'], ['HHS', 'HHS CDC', 2, 'forecast']]);
    expect(new Set(rows.map((r) => r.taken_at)).size).toBe(1);
    expect(state.outcomes).toEqual([['coverage-census', 'success']]);
  });

  it('after the snapshot it runs the 90-day purge and reports how many rows went', async () => {
    const body = await (await call()).json();
    expect(body.purged).toBe(7);
  });

  it('a failed purge keeps the snapshot and reports a PARTIAL run (seen, not silent)', async () => {
    state.purgeError = { message: 'function purge_coverage_gaps does not exist' };
    const res = await call();
    expect(res.status).toBe(200);
    expect(state.inserts).toHaveLength(1);
    expect(state.outcomes[0].slice(0, 2)).toEqual(['coverage-census', 'partial']);
  });

  it('dry=1 measures and writes nothing', async () => {
    const body = await (await call(undefined, '?dry=1')).json();
    expect(body).toMatchObject({ success: true, dry: true, total: 3, groups: 2 });
    expect(state.inserts).toEqual([]);
  });

  it('a failed read writes NOTHING and reports error (no partial census)', async () => {
    state.pageError = { message: 'canceling statement due to statement timeout' };
    const res = await call();
    expect(res.status).toBe(500);
    expect(state.inserts).toEqual([]);
    expect(state.outcomes[0].slice(0, 2)).toEqual(['coverage-census', 'error']);
  });

  it('a missing table (migration not applied) is a reported error, not a silent success', async () => {
    state.insertError = { message: 'relation "data_coverage_census" does not exist' };
    const res = await call();
    expect(res.status).toBe(500);
    expect(state.outcomes[0][1]).toBe('error');
  });
});
