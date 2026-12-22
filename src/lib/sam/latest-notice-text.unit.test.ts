import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newerVersionTexts } from '@/lib/sam/latest-notice-text';

type Row = { notice_id: string; solicitation_number: string | null; posted_date: string | null; description: string | null };

/** Records the filters and returns `rows` (or an error). */
function client(rows: Row[], opts: { error?: boolean; throws?: boolean } = {}) {
  const calls: Array<[string, unknown]> = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q: any = {
    select: (c: string) => { calls.push(['select', c]); return q; },
    in: (c: string, v: unknown) => { calls.push([`in:${c}`, v]); return q; },
    gte: (c: string, v: unknown) => { calls.push([`gte:${c}`, v]); return q; },
    order: () => q,
    limit: async () => {
      if (opts.throws) throw new Error('network');
      return opts.error ? { data: null, error: { message: 'timeout' } } : { data: rows, error: null };
    },
  };
  return { db: { from: () => q }, calls };
}

const SOL = 'FA251827RCNECTS';
const shown = { notice_id: 'old', solicitation_number: SOL, posted_date: '2026-11-01T00:00:00Z' };

describe('newerVersionTexts', () => {
  // Fixed clock: the day the regression case was confirmed (fixture dates are relative to it).
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-20T12:00:00Z')); });
  afterAll(() => { vi.useRealTimers(); });
  it('reads the newest LATER version of a shown solicitation, unfiltered by the search, bounded by the oldest shown date', async () => {
    const { db, calls } = client([
      { notice_id: 'old', solicitation_number: SOL, posted_date: '2026-11-01T00:00:00Z', description: 'Request for proposals.' },
      { notice_id: 'mid', solicitation_number: SOL, posted_date: '2026-12-01T00:00:00Z', description: 'Amendment 0001.' },
      { notice_id: 'new', solicitation_number: SOL, posted_date: '2026-12-11T00:00:00Z', description: 'This posting is no long valid.' },
    ]);
    const r = await newerVersionTexts(db, [shown]);
    expect(r.checked).toBe(true);
    expect(r.byNotice.get('old')?.notice_id).toBe('new');
    expect(r.byNotice.get('old')?.text.withdrawn).toBe(true);
    expect(calls).toContainEqual(['in:solicitation_number', [SOL]]);
    expect(calls).toContainEqual(['gte:posted_date', '2026-11-01T00:00:00.000Z']);
  });

  it('no newer version (only the row itself or older ones) → nothing to override', async () => {
    const { db } = client([
      { notice_id: 'old', solicitation_number: SOL, posted_date: '2026-11-01T00:00:00Z', description: 'x' },
      { notice_id: 'older', solicitation_number: SOL, posted_date: '2026-10-01T00:00:00Z', description: 'This posting is no long valid.' },
      { notice_id: 'undated', solicitation_number: SOL, posted_date: null, description: 'This posting is no long valid.' },
    ]);
    expect((await newerVersionTexts(db, [shown])).byNotice.size).toBe(0);
  });

  it('rows without a solicitation number are not queried', async () => {
    const { db, calls } = client([]);
    const r = await newerVersionTexts(db, [{ notice_id: 'x', solicitation_number: null, posted_date: null }]);
    expect(r).toEqual({ checked: true, byNotice: new Map() });
    expect(calls).toEqual([]);
  });

  it('no dated shown row → no date bound', async () => {
    const { db, calls } = client([]);
    await newerVersionTexts(db, [{ notice_id: 'x', solicitation_number: SOL, posted_date: null }]);
    expect(calls.some(([n]) => n === 'gte:posted_date')).toBe(false);
  });

  it('a read that fills the 1,000-row window is unchecked, but what it read still decides', async () => {
    const newer = { notice_id: 'new', solicitation_number: SOL, posted_date: '2026-12-11T00:00:00Z', description: 'This posting is no long valid.' };
    const filler = Array.from({ length: 999 }, (_, i) => ({ notice_id: `f${i}`, solicitation_number: 'OTHER27R0001', posted_date: '2026-12-01T00:00:00Z', description: 'x' }));
    const res = await newerVersionTexts(client([newer, ...filler]).db, [shown]);
    expect(res.checked).toBe(false);
    expect(res.byNotice.get('old')?.text.withdrawn).toBe(true);
  });

  it('a failed or thrown read is unchecked (unknown), never "no newer version"', async () => {
    expect((await newerVersionTexts(client([], { error: true }).db, [shown])).checked).toBe(false);
    expect((await newerVersionTexts(client([], { throws: true }).db, [shown])).checked).toBe(false);
  });
});
