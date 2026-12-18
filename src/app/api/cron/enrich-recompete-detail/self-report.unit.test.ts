/**
 * enrich-recompete-detail is fire-and-forgotten by the dispatcher (`dispatched`, http null at ~12s), so it must
 * report its own terminal outcome. Drives the real route with Supabase / the detail fetch / the reporter mocked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { enrichOutcome } from '@/lib/recompete/detail-enrich';

const h = vi.hoisted(() => ({
  rows: [] as Array<{ contract_id: string; potential_total_value?: number | null }>,
  kv: new Map<string, unknown>(),
  orFilter: null as null | string,
  enriched: [] as string[],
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
      h.enriched.push(id);
      return { psc_code: 'R499', psc_description: 'x', description: 'y' };
    }),
  };
});
vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async (k: string) => h.kv.get(k) ?? null),
    set: vi.fn(async (k: string, v: unknown) => { h.kv.set(k, v); return 'OK'; }),
  },
}));
type Row = { contract_id: string; potential_total_value?: number | null };
/** Evaluates the two keyset shapes afterCursorFilter emits, so the fake honours the cursor the route sends. */
function afterCursor(filter: string | null, r: Row): boolean {
  if (!filter) return true;
  const v = r.potential_total_value ?? null;
  const nullOnly = /^and\(potential_total_value\.is\.null,contract_id\.gt\."(.*)"\)$/.exec(filter);
  if (nullOnly) return v === null && r.contract_id > nullOnly[1];
  const m = /^potential_total_value\.lt\.([^,]+),and\(potential_total_value\.eq\.[^,]+,contract_id\.gt\."(.*)"\),potential_total_value\.is\.null$/.exec(filter);
  if (!m) throw new Error(`unexpected filter ${filter}`);
  const cv = Number(m[1]);
  return v === null || v < cv || (v === cv && r.contract_id > m[2]);
}
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      const chain = () => q;
      let filter: string | null = null;
      Object.assign(q, {
        select: chain, is: chain, not: chain, order: chain,
        or: (f: string) => { filter = f; h.orFilter = f; return q; },
        limit: async (n: number) => ({
          data: h.claimError ? null : h.rows
            .filter((r) => !h.enriched.includes(r.contract_id))
            .filter((r) => afterCursor(filter, r))
            .sort((a, b) => ((b.potential_total_value ?? -Infinity) - (a.potential_total_value ?? -Infinity)) || (a.contract_id < b.contract_id ? -1 : 1))
            .slice(0, n),
          error: h.claimError,
        }),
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
  h.kv = new Map(); h.orFilter = null; h.enriched = [];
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
  it('40 unresolved shared PIIDs ahead of a resolvable row never block it: it is enriched within a bounded number of runs (Codex on #3471)', async () => {
    const unresolved = Array.from({ length: 40 }, (_, i) => ({ contract_id: `U${String(i).padStart(2, '0')}`, potential_total_value: 1_000_000 - i }));
    h.rows = [...unresolved, { contract_id: 'R1', potential_total_value: 10 }];
    h.unresolvedIds = new Set(unresolved.map((r) => r.contract_id));
    const tick = async () => {
      const { GET } = await import('./route');
      return (await GET(new NextRequest('http://localhost/api/cron/enrich-recompete-detail?mode=execute&delayMs=0&limit=40'))).json();
    };
    const first = await tick();
    expect(first).toMatchObject({ processed: 0, unresolved: 40, cursor: { v: 999_961, id: 'U39' } });
    const second = await tick();
    expect(h.orFilter).toContain('U39');
    expect(second).toMatchObject({ processed: 1, unresolved: 0 });
    expect(h.enriched).toEqual(['R1']);
    // The short claim reached the end of the queue: the next tick wraps to the top and retries the unresolved rows.
    expect(second.cursor).toBeNull();
    h.orFilter = null;
    expect(await tick()).toMatchObject({ processed: 0, unresolved: 40 });
    expect(h.orFilter).toBeNull();
  });
  it('a value-less cursor continues among the NULL-value rows', async () => {
    const { afterCursorFilter } = await import('@/lib/recompete/detail-enrich');
    expect(afterCursorFilter({ v: null, id: 'X1' })).toBe('and(potential_total_value.is.null,contract_id.gt."X1")');
    expect(afterCursor(afterCursorFilter({ v: null, id: 'X1' }), { contract_id: 'X2', potential_total_value: null })).toBe(true);
    expect(afterCursor(afterCursorFilter({ v: 5, id: 'X1' }), { contract_id: 'X0', potential_total_value: 5 })).toBe(false);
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
