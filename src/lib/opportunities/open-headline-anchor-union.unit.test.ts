/**
 * Release Bay / Reviewer B (2026-12-06), reproduced on main: under a company anchor, a statement timeout re-runs the
 * PRIMARY Open query over fewer text columns, but the base (text-only) query still searches every column. Base rows the
 * narrowed primary cannot see join the union, while matched_count stays the narrowed primary's count, so the headline
 * printed a split larger than its total ("0 open now (… 2 related-market)").
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import entityFx from './__fixtures__/imi-find/imi-entity.json';
import noticesFx from './__fixtures__/imi-find/imi-notices.json';
import { transformEntity } from '@/lib/sam/entity-api';
import { findOpportunities } from './find-opportunities';
import type { SamEntityResult } from '@/mcp/tools/sam-entity';

type Row = Record<string, unknown>;
const UEI = 'M66AH329AJM6';
const entity = transformEntity(entityFx.data as Row);
const lookup = async () => ({ entity, matches: [], queried: { uei: UEI }, _meta: { grounded: true, degraded: false, match_count: 1, mode: 'uei', source: 'sam_live', lookup_status: 'found' } }) as unknown as SamEntityResult;
const notice = (sol: string): Row => {
  const rows = (noticesFx.data as Row[]).filter((r) => r.solicitation_number === sol);
  return { ...[...rows].sort((a, b) => String(b.posted_date).localeCompare(String(a.posted_date)))[0], response_deadline: '2099-01-01T00:00:00Z' };
};
const BASE_ROWS = [notice('FA480326B0006'), notice('W911KF-26-S-0023')];

/** sam_opportunities: the FIRST primary (count:'exact', not head) query times out; the narrowed retry matches 0; the
 * base query (no count option) returns BASE_ROWS. Every other table/count is empty. */
function client(opts: { timeout?: boolean; anchoredCount?: number; anchoredRows?: Row[]; baseRows?: Row[] } = {}) {
  const { timeout = true, anchoredCount = 0, anchoredRows = [], baseRows = BASE_ROWS } = opts;
  let primaryCalls = 0;
  const make = (table: string) => {
    let head = false; let counted = false;
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'or', 'eq', 'is', 'gt', 'lt', 'gte', 'lte', 'ilike', 'like', 'in', 'not', 'order', 'limit', 'range', 'neq', 'filter', 'contains', 'overlaps', 'match', 'textSearch', 'maybeSingle', 'single']) {
      b[m] = (...args: unknown[]) => {
        if (m === 'select') { const o = args[1] as { head?: boolean; count?: string } | undefined; head = !!o?.head; counted = o?.count === 'exact'; }
        return b;
      };
    }
    b.then = (resolve: (v: unknown) => unknown) => {
      if (table !== 'sam_opportunities' || head) return resolve({ data: head ? null : [], count: 0, error: null });
      if (counted) {
        primaryCalls++;
        return resolve(timeout && primaryCalls === 1
          ? { data: null, count: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }
          : { data: anchoredRows, count: anchoredCount, error: null });
      }
      return resolve({ data: baseRows, count: null, error: null });
    };
    return b;
  };
  return { from: (t: string) => make(t) } as never;
}

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2015-11-22T12:00:00Z')); });
afterAll(() => { vi.useRealTimers(); });

const run = (c: never) => findOpportunities({ query: 'industrial steel fabrication, machining, piping, rigging', uei: UEI, limit_per_horizon: 25 } as never, { client: c, entityLookup: lookup, companyAwardsLookup: async () => ({ status: 'checked', awards: [], note: 'none' }) as never });

describe('Open headline under a company anchor never shows a split larger than its total', () => {
  it('a narrowed (timed-out) primary + full-column base rows: matched_count covers every row shown', async () => {
    const res = await run(client());
    const open = res.horizons.open_now;
    expect(open.items.length).toBe(2); // the base rows are shown
    expect(open.matched_count).not.toBeNull();
    expect(open.matched_count!).toBeGreaterThanOrEqual(open.items.length);
    const ev = open.evidence_counts!;
    expect(open.matched_count!).toBeGreaterThanOrEqual(ev.DIRECT_MATCH + ev.RELATED_MARKET_CANDIDATE + (ev.HOLDER_SIGNAL ?? 0));
    expect(res.summary.headline).not.toMatch(/^0 open now \(/);
  });
  it('rows outside the anchored count make the total a FLOOR, rendered "N+" (never a confident exact number)', async () => {
    const res = await run(client({ timeout: false, anchoredCount: 1000, anchoredRows: [], baseRows: BASE_ROWS }));
    expect(res.horizons.open_now.matched_count).toBe(1000);
    expect(res.horizons.open_now.matched_count_floor).toBe(true);
    expect(res.summary.headline).toMatch(/^1,000\+ open now/);
    expect(res.summary.open_now.matched_count_floor).toBe(true);
    const timed = await run(client());
    expect(timed.summary.headline).toMatch(/^2\+ open now/);
  });
  it('when every union row came from the anchored window the total stays exact (no "+")', async () => {
    const res = await run(client({ timeout: false, anchoredCount: 2, anchoredRows: BASE_ROWS, baseRows: BASE_ROWS }));
    expect(res.horizons.open_now.matched_count).toBe(2);
    expect(res.horizons.open_now.matched_count_floor).toBeUndefined();
    expect(res.summary.headline).toMatch(/^2 open now/);
  });
  it('the floor never changes find_shape (classified on the anchored count, as before)', async () => {
    const res = await run(client()); // narrowed anchored count 0 + 2 distant-deadline base rows
    expect(res._meta.find_shape).toBe('broad');
    expect('shape_count' in res.horizons.open_now).toBe(false); // internal, removed before output
  });
});

// #3083 [blocks flag flip]: with OPEN_EVIDENCE_GROUPS on, the headline's total and its split must cover the SAME row set
// (the union), or the split must be labelled as covering a different set. Exact scenario: 0 primary matches + 3 base rows.
describe('#3083: flag-on Open headline under a company anchor (0 primary + 3 base rows)', () => {
  const prev = process.env.OPEN_EVIDENCE_GROUPS;
  beforeAll(() => { process.env.OPEN_EVIDENCE_GROUPS = 'true'; });
  afterAll(() => { if (prev === undefined) delete process.env.OPEN_EVIDENCE_GROUPS; else process.env.OPEN_EVIDENCE_GROUPS = prev; });
  const THREE = [notice('FA480326B0006'), notice('W911KF-26-S-0023'), notice('FA8517-27-R-0056')];

  it('the total is a floor over the union and the split is labelled as the union rows reviewed; never "0 open now (…)"', async () => {
    const res = await run(client({ baseRows: THREE })); // primary times out, narrowed retry matches 0, base returns 3
    const open = res.horizons.open_now;
    expect(open.items.length).toBe(3);
    expect(open.matched_count).toBe(3);
    expect(open.matched_count_floor).toBe(true);
    const h = res.summary.headline;
    expect(h).not.toMatch(/^0 open now/);
    const m = h.match(/^(\d[\d,]*)\+ open now \(split over the (\d+) rows reviewed: (\d+) direct · (\d+) related-market\)/);
    expect(m, h).not.toBeNull();
    const [, total, reviewed, direct, related] = m!.map((x) => Number(String(x).replace(/,/g, '')));
    expect(reviewed).toBe(3); // the split covers exactly the union rows shown
    expect(total).toBeGreaterThanOrEqual(reviewed); // the total heads the same set, as a floor
    expect(direct + related).toBeLessThanOrEqual(total);
    // The structured summary agrees: union totals, never "complete" full-result groups.
    expect(res.summary.open_now.evidence_totals).toMatchObject({ complete: false, reason: 'company_union' });
  });

  it('the same scenario with exact union counts (every row from the anchored window) still never reads as complete groups', async () => {
    const res = await run(client({ timeout: false, anchoredCount: 3, anchoredRows: THREE, baseRows: THREE }));
    expect(res.horizons.open_now.matched_count_floor).toBeUndefined();
    expect(res.summary.headline).toMatch(/^3 open now \(split over the 3 rows reviewed: \d+ direct · \d+ related-market\)/);
  });
});

