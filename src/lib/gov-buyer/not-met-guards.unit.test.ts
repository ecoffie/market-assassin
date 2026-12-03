/**
 * The guards behind a 'not_met' Rule-of-Two (gov-buyer audit 2026-11-30, PR B: #3, #4, #12). 'not_met' is an absence
 * finding a contracting officer files; it must never come from a truncated or failed size read, another request's
 * degraded flag, or a sample that did not score every eligible firm.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { countSizeStatus } from './market-research';

type Filter = [string, unknown];
function fakeSb(counts: Record<string, number | null>, opts: { errorOn?: string } = {}) {
  const calls: Array<{ filters: Filter[]; head: boolean }> = [];
  const make = () => {
    const filters: Filter[] = [];
    let head = false;
    const q: Record<string, unknown> = {
      select: (_c: string, o?: { head?: boolean }) => { head = !!o?.head; return q; },
      contains: (col: string, v: unknown) => { filters.push([`cs:${col}`, v]); return q; },
      eq: (col: string, v: unknown) => { filters.push([`eq:${col}`, v]); return q; },
      or: (v: string) => { filters.push(['or', v]); return q; },
      range: () => { throw new Error('a capped row read is not allowed here'); },
      then: (res: (v: unknown) => unknown) => {
        calls.push({ filters, head });
        const status = filters.find(([k]) => k === 'cs:naics_small_business')?.[1] as Record<string, string> | undefined;
        const key = status ? Object.values(status)[0] : 'total';
        if (opts.errorOn === key) return Promise.resolve({ count: null, error: { message: 'boom' } }).then(res);
        return Promise.resolve({ count: counts[key], error: null }).then(res);
      },
    };
    return q;
  };
  return { sb: { from: () => make() }, calls };
}
const active = <Q extends { eq: (c: string, v: unknown) => Q }>(q: Q) => q.eq('registration_status', 'Active');

describe('countSizeStatus: exact head counts, never a capped read (#3)', () => {
  it('counts Y / N / E exactly and derives unknown; every count is a head count with the pool filters', async () => {
    const { sb, calls } = fakeSb({ total: 5000, Y: 1200, N: 300, E: 3000 });
    const r = await countSizeStatus(sb, '541330', 'va', active);
    expect(r).toEqual({ y: 1200, n: 300, exception: 3000, unknown: 500 });
    expect(calls).toHaveLength(4);
    for (const c of calls) {
      expect(c.head).toBe(true);
      expect(c.filters).toContainEqual(['eq:physical_state', 'VA']); // the state filter the old read ignored
      expect(c.filters).toContainEqual(['eq:exclusion_flag', false]);
      expect(c.filters).toContainEqual(['eq:registration_status', 'Active']);
    }
  });
  it('a failed count makes the composition UNKNOWN (null), never full coverage', async () => {
    const { sb } = fakeSb({ total: 10, Y: 5, N: 5, E: 0 }, { errorOn: 'E' });
    expect(await countSizeStatus(sb, '541330', null, active)).toBeNull();
  });
});

describe('source guards (#3, #4, #12)', () => {
  const src = readFileSync(join(process.cwd(), 'src/lib/gov-buyer/market-research.ts'), 'utf8');
  it('#4: no module-level degraded flag; fetchActivity returns this request\'s own degraded value', () => {
    expect(src).not.toMatch(/^let lastActivityDegraded/m);
    expect(src).toMatch(/Promise<\{ map: Map<string, Activity>; degraded: boolean \}>/);
  });
  it('#3: an unreadable size composition forces undetermined (coverage 0, unresolved)', () => {
    expect(src).toMatch(/const unresolvedExceptions = sizeComposition === null \|\| sizeCounts\.exception > 0;/);
    expect(src).not.toMatch(/\.range\(0, 4999\)\s*;/); // code, not the comment that quotes it
  });
  it('#12: exhaustive requires every eligible firm to have been scored', () => {
    expect(src).toMatch(/sampleSize >= eligiblePopulation/);
  });
});
