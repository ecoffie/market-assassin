/**
 * Paging across collapsed twins (Reviewer B, #2245). The shared query fetches RAW rows with
 * .range() and collapses same-award twins (dedupe-orders.ts), so the next page must start at the
 * RAW rows this page consumed, and a twin whose sibling was already shown must not appear again.
 * The mock serves an ordered table and honours .range(from, to) like PostgREST.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({ table: [] as Array<Record<string, unknown>> }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const b: Record<string, unknown> = new Proxy({}, {
        get(_t, prop: string) {
          if (prop === 'then') return undefined;
          return (...a: unknown[]) => {
            if (prop === 'range') {
              const [from, to] = a as [number, number];
              return Promise.resolve({ data: db.table.slice(from, to + 1), count: db.table.length, error: null });
            }
            if (prop === 'limit') return Promise.resolve({ data: db.table.slice(0, a[0] as number), count: db.table.length, error: null });
            return b;
          };
        },
      });
      return b;
    },
  }),
}));

const { queryExpiringContracts } = await import('./query');
const NOW = new Date('2026-11-21T15:00:00Z'); // date-ok: injected fixed now (expires 2027-12-31)

/** One table row; twins share piid/uei/end/value/agency and differ in contract_id. */
function row(id: string, award: string, end: string, synced = '2026-11-01T00:00:00Z') {
  return {
    contract_id: id, piid: `PIID-${award}`, incumbent_uei: `UEI${award}`, incumbent_name: `Co ${award}`,
    period_of_performance_current_end: end, total_obligation: 1000, awarding_agency: 'Dept', last_synced_at: synced,
    naics_code: '561320',
  };
}

async function pageThrough(limit: number) {
  const seen: string[] = [];
  const awards: string[] = [];
  let offset = 0;
  for (let i = 0; i < 10; i++) {
    const res = await queryExpiringContracts({ naics: '561320', limit, offset, now: NOW });
    for (const c of res.contracts) { seen.push(String(c.contract_id)); awards.push(String(c.piid)); }
    const consumed = (res as { page_consumed?: number }).page_consumed ?? res.page_returned ?? res.contracts.length;
    offset += consumed;
    if (offset >= res.total || consumed === 0) break;
  }
  return { seen, awards };
}

beforeEach(() => { db.table = []; });

describe('paging advances by raw rows consumed (collapsed twins)', () => {
  it('a twin collapsed inside page 1 does not make page 2 repeat a row', async () => {
    // A and A' are twins inside page 1 (raw 1, 2). limit 4: page 1 shows r0, A, r3, r4 and consumed raw 0..4.
    db.table = [
      row('r0', '0', '2027-01-01'), row('A', 'A', '2027-01-02'), row('A2', 'A', '2027-01-02', '2026-10-01T00:00:00Z'),
      row('r3', '3', '2027-01-03'), row('r4', '4', '2027-01-04'), row('r5', '5', '2027-01-05'),
      row('r6', '6', '2027-01-06'), row('r7', '7', '2027-01-07'),
    ];
    const { awards } = await pageThrough(4);
    expect(new Set(awards).size).toBe(awards.length);
    expect(awards).toEqual(['PIID-0', 'PIID-A', 'PIID-3', 'PIID-4', 'PIID-5', 'PIID-6', 'PIID-7']);
  });

  it('a twin pair straddling the page boundary appears once, and nothing is skipped', async () => {
    // B (raw 3) is page 1's last row; its twin B' (raw 5) is past what page 1 consumed.
    db.table = [
      row('r0', '0', '2027-01-01'), row('r1', '1', '2027-01-02'), row('r2', '2', '2027-01-03'),
      row('B', 'B', '2027-01-04'), row('r4', '4', '2027-01-04'), row('B2', 'B', '2027-01-04', '2026-10-01T00:00:00Z'),
      row('r6', '6', '2027-01-05'), row('r7', '7', '2027-01-06'),
    ];
    const { awards } = await pageThrough(4);
    expect(new Set(awards).size).toBe(awards.length);
    expect(awards).toEqual(['PIID-0', 'PIID-1', 'PIID-2', 'PIID-B', 'PIID-4', 'PIID-6', 'PIID-7']);
  });
});
