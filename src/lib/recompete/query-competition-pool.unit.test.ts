/**
 * Search depth (Agent 4 / Eric, 2026-11-29): with competitionPool, queryExpiringContracts ranks EVERY row matching the
 * filters (paged under PostgREST's 1,000-row cap), not the first `limit` rows by end date, and brings the top rows in.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ rows: [] as Row[], calls: [] as Array<{ columns: string; range?: [number, number]; ids?: string[] }>, failPage: -1 }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const st: { columns: string; count: boolean; f: Array<(r: Row) => boolean>; order?: { k: string; asc: boolean }; limit?: number; range?: [number, number]; ids?: string[] } = { columns: '', count: false, f: [] };
      const b = {
        select(columns: string, opts?: { count?: string }) { st.columns = columns; st.count = !!opts?.count; return b; },
        lte(k: string, v: string) { st.f.push((r) => String(r[k]) <= v); return b; },
        gt(k: string, v: string) { st.f.push((r) => String(r[k]) > v); return b; },
        gte(k: string, v: number) { st.f.push((r) => Number(r[k]) >= v); return b; },
        eq(k: string, v: unknown) { st.f.push((r) => r[k] === v); return b; },
        is(k: string, v: unknown) { st.f.push((r) => (r[k] ?? null) === v); return b; },
        like() { return b; },
        or() { return b; },
        in(k: string, vs: unknown[]) { if (k === 'contract_id') st.ids = vs as string[]; st.f.push((r) => vs.includes(r[k])); return b; },
        order(k: string, o: { ascending: boolean }) { st.order = { k, asc: o.ascending }; return b; },
        limit(n: number) { st.limit = n; return b; },
        range(a: number, z: number) { st.range = [a, z]; return b; },
        then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) {
          db.calls.push({ columns: st.columns, range: st.range, ids: st.ids });
          const page = st.range ? st.range[0] / 1000 : -2;
          if (page === db.failPage) return Promise.resolve({ data: null, error: { message: 'boom' }, count: null }).then(res, rej);
          let out = db.rows.filter((r) => st.f.every((fn) => fn(r)));
          const count = out.length;
          if (st.order) { const { k, asc } = st.order; out = [...out].sort((a, z) => (String(a[k]) < String(z[k]) ? -1 : String(a[k]) > String(z[k]) ? 1 : 0) * (asc ? 1 : -1)); }
          if (st.range) out = out.slice(st.range[0], st.range[1] + 1);
          if (st.limit !== undefined) out = out.slice(0, st.limit);
          return Promise.resolve({ data: out, error: null, count: st.count ? count : null }).then(res, rej);
        },
      };
      return b;
    },
  }),
}));

import { queryExpiringContracts, type PoolRow } from './query';

const NOW = new Date('2026-11-29T15:00:00Z');
const mk = (i: number, extra: Row = {}): Row => ({
  contract_id: `C${String(i).padStart(5, '0')}`, piid: `P${i}`, incumbent_name: 'X', awarding_agency: 'VA', naics_code: '238220',
  period_of_performance_current_end: `2027-0${1 + (i % 9)}-15`, total_obligation: 1000 + i, potential_total_value: null,
  set_aside_type: null, set_aside_enriched: 'Full & Open', number_of_offers: null, competition_type: null, quality_flag: null,
  place_of_performance_state: 'FL', ...extra,
});
/** Same order the tool uses (set-aside group, low recorded offers, value), enough for these tests. */
const rank = (rows: PoolRow[]) => [...rows].sort((a, b) => {
  const g = (r: PoolRow) => (r.set_aside_type && !/full/i.test(r.set_aside_type) ? 0 : 1);
  const o = (r: PoolRow) => (r.number_of_offers != null && r.number_of_offers <= 2 ? 0 : 1);
  return g(a) - g(b) || o(a) - o(b) || Number(b.total_obligation) - Number(a.total_obligation);
}).map((r) => r.contract_id);

beforeEach(() => { db.rows = []; db.calls = []; db.failPage = -1; });

describe('competitionPool: rank the whole filtered set on stored signals', () => {
  it('ranks all 2,500 matching rows across 3 pages; a far-down SDVOSB 1-offer row leads and is brought in past the limit', async () => {
    db.rows = Array.from({ length: 2500 }, (_, i) => mk(i));
    // Last by end date and smallest value: never in the first 50 by end date.
    db.rows.push(mk(99999, { period_of_performance_current_end: '2028-04-30', total_obligation: 10, set_aside_enriched: 'SDVOSB', number_of_offers: 1 }));
    const r = await queryExpiringContracts({ now: NOW, limit: 50, competitionPool: { rank, top: 5 } });
    expect(r.pool).toMatchObject({ ranked: 2501, truncated: false, degraded: false });
    expect(r.pool!.top_ids[0]).toBe('C99999');
    expect(r.contracts.map((c) => c.contract_id)).toContain('C99999');
    expect(r.contracts.find((c) => c.contract_id === 'C99999')!.set_aside_type).toBe('SDVOSB');
    // The primary page is also a range read now (offset paging); pool pages read stored-signal columns only.
    const pages = db.calls.filter((c) => c.range && !/incumbent_name/.test(c.columns));
    expect(pages.map((c) => c.range![0])).toEqual([0, 1000, 2000]);
    expect(db.calls.filter((c) => c.range && /incumbent_name/.test(c.columns)).map((c) => c.range)).toEqual([[0, 74]]); // limit 50 + dedupe headroom 25
    expect(pages.every((c) => !/description|incumbent_name/.test(c.columns))).toBe(true); // stored-signal columns only
  });
  it('pooled rows join page 1 only and never count toward the page (paging stays exact)', async () => {
    db.rows = Array.from({ length: 2500 }, (_, i) => mk(i));
    db.rows.push(mk(99999, { period_of_performance_current_end: '2028-04-30', total_obligation: 10, set_aside_enriched: 'SDVOSB', number_of_offers: 1 }));
    const p1 = await queryExpiringContracts({ now: NOW, limit: 25, competitionPool: { rank, top: 5 } });
    expect(p1.contracts.map((c) => c.contract_id)).toContain('C99999');
    expect(p1.page_returned).toBe(25);
    expect(p1.contracts.length).toBeGreaterThan(25);
    db.calls = [];
    const p2 = await queryExpiringContracts({ now: NOW, limit: 25, offset: 25, competitionPool: { rank, top: 5 } });
    expect(p2.pool).toBeUndefined();
    expect(p2.page_returned).toBe(25);
    expect(p2.contracts).toHaveLength(25);
    expect(p2.contracts.map((c) => c.contract_id)).not.toContain('C99999');
    expect(db.calls.filter((c) => c.range && !/incumbent_name/.test(c.columns))).toHaveLength(0); // no pool reads
  });
  it('stops at maxRows and says the ranking was truncated', async () => {
    db.rows = Array.from({ length: 2500 }, (_, i) => mk(i));
    const r = await queryExpiringContracts({ now: NOW, competitionPool: { rank, top: 5, maxRows: 1000 } });
    expect(r.pool).toMatchObject({ ranked: 1000, truncated: true });
  });
  it('a failed pool page degrades the pool, never the list', async () => {
    db.rows = Array.from({ length: 1500 }, (_, i) => mk(i));
    db.failPage = 1;
    const r = await queryExpiringContracts({ now: NOW, limit: 20, competitionPool: { rank, top: 5 } });
    expect(r.pool).toMatchObject({ degraded: true, ranked: 0, top_ids: [] });
    expect(r.contracts).toHaveLength(20);
    expect(r.degraded).toBe(false);
  });
  it('without competitionPool: one query, no pool (every other caller unchanged)', async () => {
    db.rows = Array.from({ length: 30 }, (_, i) => mk(i));
    const r = await queryExpiringContracts({ now: NOW, limit: 10 });
    expect(r.pool).toBeUndefined();
    expect(db.calls).toHaveLength(1);
    expect(r.contracts).toHaveLength(10);
  });
  it('the pool honours the same filters as the list (state)', async () => {
    db.rows = [...Array.from({ length: 10 }, (_, i) => mk(i)), mk(500, { place_of_performance_state: 'TX', set_aside_enriched: 'SDVOSB', number_of_offers: 1 })];
    const r = await queryExpiringContracts({ now: NOW, states: ['FL'], competitionPool: { rank, top: 3 } });
    expect(r.pool!.top_ids).not.toContain('C00500');
    expect(r.pool!.ranked).toBe(10);
  });
});

describe('truncation is measured against the exact match count', () => {
  it('exactly maxRows matching rows is not truncated', async () => {
    db.rows = Array.from({ length: 1000 }, (_, i) => mk(i));
    const r = await queryExpiringContracts({ now: NOW, competitionPool: { rank, top: 5, maxRows: 1000 } });
    expect(r.pool).toMatchObject({ ranked: 1000, truncated: false });
  });
});
