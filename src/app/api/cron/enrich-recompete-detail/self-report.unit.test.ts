/**
 * enrich-recompete-detail is fire-and-forgotten by the dispatcher (`dispatched`, http null at ~12s), so it must
 * report its own terminal outcome. Drives the real route with Supabase / the detail fetch / the reporter mocked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { enrichOutcome } from '@/lib/recompete/detail-enrich';

const h = vi.hoisted(() => ({
  rows: [] as Array<{ contract_id: string }>,
  failIds: new Set<string>(),
  unresolvedIds: new Set<string>(),
  claimError: null as null | { message: string },
  reports: [] as Array<{ job: string; outcome: string; msg?: string }>,
}));

vi.mock('@/lib/cron/cron-request-auth', () => ({ authorizeCronRequest: async () => ({ ok: true }) }));
vi.mock('@/lib/cron-self-report', () => ({
  reportCronOutcome: vi.fn(async (job: string, outcome: string, msg?: string) => { h.reports.push({ job, outcome, msg }); }),
}));
vi.mock('@/lib/recompete/detail-enrich', async (orig) => {
  const real = await orig<typeof import('@/lib/recompete/detail-enrich')>();
  return {
    ...real,
    resolveRecompeteDetail: vi.fn(async (id: string) => {
      if (h.failIds.has(id)) throw new real.DetailFetchError('throttled');
      if (h.unresolvedIds.has(id)) throw new real.DetailUnresolvedError(id);
      return { psc_code: 'R499', psc_description: 'x', description: 'y' };
    }),
  };
});
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      const chain = () => q;
      Object.assign(q, {
        select: chain, is: chain, not: chain, order: chain,
        limit: async () => ({ data: h.claimError ? null : h.rows, error: h.claimError }),
        update: () => ({ eq: async () => ({ error: null }) }),
        then: (res: (v: unknown) => unknown) => res({ count: h.rows.length, error: null }),
      });
      return q;
    },
  }),
}));

const run = async () => {
  const { GET } = await import('./route');
  return GET(new NextRequest('http://localhost/api/cron/enrich-recompete-detail?mode=execute&delayMs=0&limit=10'));
};

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://sb.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  h.rows = [{ contract_id: 'C1' }, { contract_id: 'C2' }];
  h.failIds = new Set(); h.unresolvedIds = new Set(); h.claimError = null; h.reports = [];
});

describe('enrich-recompete-detail reports its own outcome', () => {
  it('all rows enriched → success', async () => {
    await run();
    expect(h.reports).toEqual([{ job: 'enrich-recompete-detail', outcome: 'success', msg: undefined }]);
  });
  it('some rows failed → partial, with the counts', async () => {
    h.failIds = new Set(['C2']);
    await run();
    expect(h.reports[0]).toMatchObject({ outcome: 'partial', msg: '1 of 2 rows failed (stamped 1)' });
  });
  it('every attempted row failed → error, never success', async () => {
    h.failIds = new Set(['C1', 'C2']);
    await run();
    expect(h.reports[0]).toMatchObject({ outcome: 'error' });
  });
  it('shared PIIDs the incumbent could not pick are unresolved, not failures: they never push the job to partial or error (Reviewer A on #3471)', async () => {
    h.unresolvedIds = new Set(['C1']);
    const res = await run();
    expect(h.reports[0]).toMatchObject({ outcome: 'success' });
    expect(await res.json()).toMatchObject({ failed: 0, unresolved: 1, processed: 1 });
    h.reports = []; h.unresolvedIds = new Set(['C1', 'C2']);
    await run();
    expect(h.reports[0]?.outcome).not.toBe('error');
  });
  it('a failed claim → error', async () => {
    h.claimError = { message: 'boom' };
    await run();
    expect(h.reports[0]).toMatchObject({ outcome: 'error', msg: 'claim failed: boom' });
  });
  it('preview mode reports nothing', async () => {
    const { GET } = await import('./route');
    await GET(new NextRequest('http://localhost/api/cron/enrich-recompete-detail'));
    expect(h.reports).toEqual([]);
  });
});

describe('enrichOutcome', () => {
  it.each([
    [{ attempted: 0, stamped: 0, failed: 0 }, 'success'],
    [{ attempted: 3, stamped: 3, failed: 0 }, 'success'],
    [{ attempted: 3, stamped: 2, failed: 1 }, 'partial'],
    [{ attempted: 3, stamped: 0, failed: 3 }, 'error'],
  ])('%j -> %s', (r, out) => expect(enrichOutcome(r)).toBe(out));
});
