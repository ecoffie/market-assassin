import { describe, expect, it } from 'vitest';
import { dueCutoff, isClosedStatus, isPastDue, splitByDue } from './split-by-due';

// Fixed clock: 3 Dec 2026, 10:30 local time. Every date below is relative to it.
const NOW = new Date('2026-12-03T10:30:00'); // no offset → local time

type Row = { id: string; due?: string | null; status?: string | boolean | null };
const ids = (rows: Row[]) => rows.map((r) => r.id);
const split = (rows: Row[]) => splitByDue(rows, (r) => r.due, (r) => r.status, NOW);

describe('splitByDue', () => {
  it('a date-only deadline due TODAY stays in the main list all day', () => {
    const { upcoming, closed } = split([{ id: 'today', due: '2026-12-03' }]);
    expect(ids(upcoming)).toEqual(['today']);
    expect(closed).toEqual([]);
    // Still open one millisecond before midnight.
    expect(isPastDue('2026-12-03', new Date(2026, 11, 3, 23, 59, 59, 999))).toBe(false);
    expect(isPastDue('2026-12-03', new Date(2026, 11, 4, 0, 0, 0, 0))).toBe(true);
  });

  it('a date-only deadline due YESTERDAY is past due', () => {
    const { upcoming, closed } = split([{ id: 'yday', due: '2026-12-02' }]);
    expect(upcoming).toEqual([]);
    expect(ids(closed)).toEqual(['yday']);
  });

  it('US-style and written dates are date-only too', () => {
    expect(isPastDue('12/03/2026', NOW)).toBe(false);
    expect(isPastDue('12/02/2026', NOW)).toBe(true);
    expect(isPastDue('Dec 3, 2026', NOW)).toBe(false);
    expect(isPastDue('Dec 2, 2026', NOW)).toBe(true);
  });

  it('a deadline with a time is compared as that exact instant', () => {
    const earlier = new Date(NOW.getTime() - 60_000).toISOString();
    const later = new Date(NOW.getTime() + 60_000).toISOString();
    expect(isPastDue(earlier, NOW)).toBe(true);
    expect(isPastDue(later, NOW)).toBe(false);
  });

  it('NO date stays in the main list — unknown is never past due', () => {
    const { upcoming, closed } = split([
      { id: 'undef' },
      { id: 'null', due: null },
      { id: 'empty', due: '' },
      { id: 'blank', due: '   ' },
    ]);
    expect(ids(upcoming)).toEqual(['undef', 'null', 'empty', 'blank']);
    expect(closed).toEqual([]);
  });

  it('a BAD date stays in the main list', () => {
    const { upcoming, closed } = split([
      { id: 'garbage', due: 'TBD' },
      { id: 'rollover', due: '2026-02-31' },
      { id: 'us-rollover', due: '13/45/2026' },
    ]);
    expect(ids(upcoming)).toEqual(['garbage', 'rollover', 'us-rollover']);
    expect(closed).toEqual([]);
    expect(dueCutoff('TBD')).toBeNull();
  });

  it('a CLOSED status moves the row even when its date is in the future', () => {
    const { upcoming, closed } = split([
      { id: 'open-future', due: '2027-01-15', status: 'posted' },
      { id: 'closed-future', due: '2027-01-15', status: 'closed' },
      { id: 'won', due: '2027-01-15', status: 'won' },
      { id: 'archived-nodate', status: 'Archived' },
      { id: 'flag', due: '2027-01-15', status: true },
    ]);
    expect(ids(upcoming)).toEqual(['open-future']);
    expect(ids(closed)).toEqual(['closed-future', 'won', 'archived-nodate', 'flag']);
  });

  it('only real closed values count — active stages and unknown values do not', () => {
    for (const s of ['tracking', 'pursuing', 'bidding', 'submitted', 'posted', 'forecasted', 'active', '', null, undefined, false]) {
      expect(isClosedStatus(s as never)).toBe(false);
    }
    for (const s of ['closed', 'archived', 'inactive', 'expired', 'cancelled', 'canceled', 'awarded', 'won', 'lost', 'no_bid', ' LOST ']) {
      expect(isClosedStatus(s)).toBe(true);
    }
  });

  it('keeps the caller order in both halves and drops nothing', () => {
    const rows: Row[] = [
      { id: 'a', due: '2026-12-01' },
      { id: 'b', due: '2026-12-10' },
      { id: 'c' },
      { id: 'd', due: '2026-11-01' },
      { id: 'e', due: '2026-12-03' },
    ];
    const { upcoming, closed } = split(rows);
    expect(ids(upcoming)).toEqual(['b', 'c', 'e']);
    expect(ids(closed)).toEqual(['a', 'd']);
    expect(upcoming.length + closed.length).toBe(rows.length);
  });

  it('works without a status getter', () => {
    const { closed } = splitByDue([{ due: '2026-12-01' }], (r) => r.due, undefined, NOW);
    expect(closed).toHaveLength(1);
  });
});
