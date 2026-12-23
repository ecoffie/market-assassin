import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newerVersionTexts } from '@/lib/sam/latest-notice-text';

type Row = { notice_id: string; solicitation_number: string | null; posted_date: string | null; description: string | null };

/** Records the filters and returns `rows` (or an error). */
function client(rows: Row[], opts: { error?: boolean; throws?: boolean; failFromBatch?: number } = {}) {
  const calls: Array<[string, unknown]> = [];
  let batch = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q: any = {
    select: (c: string) => { calls.push(['select', c]); return q; },
    in: (c: string, v: unknown) => { calls.push([`in:${c}`, v]); return q; },
    gte: (c: string, v: unknown) => { calls.push([`gte:${c}`, v]); return q; },
    order: (c: string, o: unknown) => { calls.push([`order:${c}`, o]); return q; },
    limit: async () => {
      batch += 1;
      if (opts.failFromBatch && batch >= opts.failFromBatch) return { data: null, error: { message: 'timeout' } };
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

  it('a mixed batch of dated and undated rows has no date floor: a dated newer version of the undated row is kept', async () => {
    const UNDATED = 'W912EP27RA009';
    const { db, calls } = client([
      { notice_id: 'b-new', solicitation_number: UNDATED, posted_date: '2026-12-10T00:00:00Z', description: 'This solicitation has been cancelled.' },
    ]);
    const r = await newerVersionTexts(db, [
      { notice_id: 'a', solicitation_number: SOL, posted_date: '2026-12-18T00:00:00Z' },
      { notice_id: 'b', solicitation_number: UNDATED, posted_date: null },
    ]);
    expect(calls.some(([n]) => n === 'gte:posted_date')).toBe(false);
    expect(r.byNotice.get('b')?.text.withdrawn).toBe(true);
  });

  it('a later batch that fails leaves the read unchecked, but what earlier batches read still decides', async () => {
    const newer = { notice_id: 'new', solicitation_number: SOL, posted_date: '2026-12-11T00:00:00Z', description: 'This posting is no long valid.' };
    const others = Array.from({ length: 150 }, (_, i) => ({ notice_id: `o${i}`, solicitation_number: `OTHER27R${String(i).padStart(4, '0')}`, posted_date: '2026-11-01T00:00:00Z' }));
    const res = await newerVersionTexts(client([newer], { failFromBatch: 2 }).db, [shown, ...others]);
    expect(res.checked).toBe(false);
    expect(res.byNotice.get('old')?.text.withdrawn).toBe(true);
  });

  it('a failed or thrown read is unchecked (unknown), never "no newer version"', async () => {
    expect((await newerVersionTexts(client([], { error: true }).db, [shown])).checked).toBe(false);
    expect((await newerVersionTexts(client([], { throws: true }).db, [shown])).checked).toBe(false);
  });

  // Same order as selectCanonicalVersion (resolve-solicitation.ts): posted_date, then notice_id, descending.
  it('equal posted_date: the greater notice_id is the later version, as in the canonical resolver', async () => {
    const at = '2026-12-11T00:00:00Z';
    const { db } = client([
      { notice_id: 'aaa', solicitation_number: SOL, posted_date: at, description: 'Request for proposals.' },
      { notice_id: 'bbb', solicitation_number: SOL, posted_date: at, description: 'This posting is no long valid.' },
      { notice_id: 'ccc', solicitation_number: SOL, posted_date: at, description: 'Amendment 0002.' },
    ]);
    const lower = await newerVersionTexts(db, [{ notice_id: 'aaa', solicitation_number: SOL, posted_date: at }]);
    expect(lower.byNotice.get('aaa')?.notice_id).toBe('ccc');
    const top = await newerVersionTexts(db, [{ notice_id: 'ccc', solicitation_number: SOL, posted_date: at }]);
    expect(top.byNotice.size).toBe(0);
  });

  it('a batch that returns the row cap is unchecked, never a silent truncation', async () => {
    const rows: Row[] = Array.from({ length: 1000 }, (_, i) => ({
      notice_id: `n${String(i).padStart(4, '0')}`, solicitation_number: SOL, posted_date: '2026-12-11T00:00:00Z', description: 'Amendment.',
    }));
    const r = await newerVersionTexts(client(rows).db, [shown]);
    expect(r.checked).toBe(false);
    expect(r.byNotice.get('old')).toBeDefined();
    expect((await newerVersionTexts(client(rows.slice(0, 999)).db, [shown])).checked).toBe(true);
  });

  // Codex round 9 on #3607: a cut at the row cap must keep the canonical tie (posted_date, then notice_id, descending).
  it('orders the capped read by posted_date then notice_id, both descending', async () => {
    const { db, calls } = client([]);
    await newerVersionTexts(db, [shown]);
    expect(calls.filter(([k]) => k.startsWith('order:'))).toEqual([
      ['order:posted_date', { ascending: false }],
      ['order:notice_id', { ascending: false }],
    ]);
  });
});
