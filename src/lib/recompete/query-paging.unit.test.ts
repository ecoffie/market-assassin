/**
 * Paging for the shared recompete query (get_expiring_contracts result-size fix, Ask Mindy Backend Spec).
 * Records every builder call so the DATABASE request is what is asserted:
 *   - a page is a `.range(offset, offset + limit + headroom - 1)`, never a bare `.limit()`;
 *   - rows are ordered with `contract_id` as the tie-break, so pages never repeat or skip a row;
 *   - anchored rows (a company's own vehicles) join page 1 only, never every page.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Call = [string, unknown[]];
const db = vi.hoisted(() => ({ calls: [] as Array<{ table: string; calls: Call[] }>, rows: [] as unknown[] }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      const rec = { table, calls: [] as Call[] };
      db.calls.push(rec);
      const done = () => Promise.resolve({ data: db.rows, count: db.rows.length, error: null });
      const b: Record<string, unknown> = new Proxy({}, {
        get(_t, prop: string) {
          if (prop === 'then') return undefined;
          return (...a: unknown[]) => {
            rec.calls.push([prop, a]);
            return prop === 'range' || prop === 'limit' ? done() : b;
          };
        },
      });
      return b;
    },
  }),
}));

const { queryExpiringContracts } = await import('./query');
const NOW = new Date('2026-11-21T15:00:00Z');

beforeEach(() => { db.calls.length = 0; db.rows = []; });

describe('queryExpiringContracts paging', () => {
  it('page 1: range from 0, contract_id tie-break after the end-date order', async () => {
    await queryExpiringContracts({ naics: '561320', limit: 25, now: NOW });
    const q = db.calls[0].calls;
    const orders = q.filter(([m]) => m === 'order').map(([, a]) => a[0]);
    expect(orders).toEqual(['period_of_performance_current_end', 'contract_id']);
    const range = q.find(([m]) => m === 'range')!;
    expect(range[1][0]).toBe(0);
    expect(Number(range[1][1])).toBeGreaterThanOrEqual(24);
    expect(q.some(([m]) => m === 'limit')).toBe(false);
  });

  it('offset moves the window; the page end moves by the offset and the start looks back for split twins', async () => {
    await queryExpiringContracts({ naics: '561320', limit: 25, now: NOW });
    const first = db.calls[0].calls.find(([m]) => m === 'range')![1] as number[];
    db.calls.length = 0;
    await queryExpiringContracts({ naics: '561320', limit: 25, offset: 50, now: NOW });
    const second = db.calls[0].calls.find(([m]) => m === 'range')![1] as number[];
    // Reviewer B (#2245): a look-back of the dedupe headroom lets a twin whose sibling was on page 1 be dropped.
    expect(second[0]).toBeLessThan(50);
    expect(second[0]).toBeGreaterThanOrEqual(0);
    expect(second[1]).toBe(first[1] + 50);
  });

  it('value order keeps the same tie-break', async () => {
    await queryExpiringContracts({ naics: '561320', limit: 10, orderBy: 'value', now: NOW });
    const orders = db.calls[0].calls.filter(([m]) => m === 'order').map(([, a]) => a[0]);
    expect(orders).toEqual(['total_obligation', 'contract_id']);
  });

  it('anchored vehicles are looked up on page 1 only', async () => {
    await queryExpiringContracts({ naics: '236220', limit: 25, anchorPiidPrefixes: ['FA4610'], now: NOW });
    expect(db.calls).toHaveLength(2);
    db.calls.length = 0;
    await queryExpiringContracts({ naics: '236220', limit: 25, offset: 25, anchorPiidPrefixes: ['FA4610'], now: NOW });
    expect(db.calls).toHaveLength(1);
  });
});

describe('near-term split has no gap at month end (Codex pre-check on #2305)', () => {
  it('on Jan 31, the list lower bound (3 months out) equals the near-term count upper bound — no day in neither', async () => {
    const JAN31 = new Date('2027-01-31T15:00:00Z');
    await queryExpiringContracts({ naics: '561110', minMonthsWindow: 3, limit: 25, now: JAN31 });
    const listGte = db.calls[0].calls.find(([m, a]) => m === 'gte' && a[0] === 'period_of_performance_current_end')![1][1];
    db.calls.length = 0;
    await queryExpiringContracts({ naics: '561110', monthsWindow: 3, upperExclusive: true, limit: 1, now: JAN31 });
    const countLt = db.calls[0].calls.find(([m, a]) => m === 'lt' && a[0] === 'period_of_performance_current_end')![1][1];
    expect(listGte).toBe(countLt); // list: end >= X; count: end < X — contiguous, no overlap
  });
});

describe('the exact-3-month day is LISTED, not counted near-term (#3045 item 4; alerts list lead >= 3 months)', () => {
  it('with a positive minMonthsWindow the list lower bound is inclusive (gte), never gt', async () => {
    await queryExpiringContracts({ naics: '561110', minMonthsWindow: 3, limit: 25, now: NOW });
    const q = db.calls[0].calls.filter(([, a]) => a[0] === 'period_of_performance_current_end');
    expect(q.find(([m]) => m === 'gte')?.[1][1]).toBe('2027-02-21');
    expect(q.some(([m]) => m === 'gt')).toBe(false);
  });
  it('without a minimum, contracts ending today stay out (gt today), as before', async () => {
    await queryExpiringContracts({ naics: '561110', limit: 25, now: NOW });
    const q = db.calls[0].calls.filter(([, a]) => a[0] === 'period_of_performance_current_end');
    expect(q.find(([m]) => m === 'gt')?.[1][1]).toBe('2026-11-21');
    expect(q.some(([m]) => m === 'gte')).toBe(false);
  });
  it('the near-term count window is (today, today+3mo): upper bound exclusive', async () => {
    await queryExpiringContracts({ naics: '561110', monthsWindow: 3, upperExclusive: true, limit: 1, now: NOW });
    const q = db.calls[0].calls.filter(([, a]) => a[0] === 'period_of_performance_current_end');
    expect(q.find(([m]) => m === 'lt')?.[1][1]).toBe('2027-02-21');
    expect(q.some(([m]) => m === 'lte')).toBe(false);
  });
});
