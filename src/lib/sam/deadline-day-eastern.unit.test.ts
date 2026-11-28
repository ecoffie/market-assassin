/**
 * deadlineDay reads the US Eastern calendar day of an instant (29 Palms, N6247327R0011, 2026-11-28):
 * response_deadline 2026-12-17T01:00Z is 8:00 PM ET on Dec 16; the UTC date (Dec 17) raised a false conflict.
 */
import { describe, it, expect } from 'vitest';
import { deadlineDay, deadlinesConflict, lotDeadlinesConflict } from './notice-identity';

describe('deadlineDay — Eastern calendar day', () => {
  it('2026-12-17T01:00Z is Dec 16 in ET (every stored spelling)', () => {
    for (const v of ['2026-12-17T01:00:00Z', '2026-12-17T01:00:00.000Z', '2026-12-17T01:00:00+00:00', '2026-12-17 01:00:00+00', '2026-12-17 01:00Z']) {
      expect(deadlineDay(v), v).toBe('2026-12-16');
    }
  });
  it('an afternoon deadline is the same day in UTC and ET', () => {
    expect(deadlineDay('2026-06-15T21:00:00.000Z')).toBe('2026-06-15');
    expect(deadlineDay('2026-06-15T17:00:00-04:00')).toBe('2026-06-15');
  });
  it('honours DST: 04:30Z is the previous ET day in winter and summer', () => {
    expect(deadlineDay('2026-01-10T04:30:00Z')).toBe('2026-01-09'); // EST, UTC-5
    expect(deadlineDay('2026-07-10T03:30:00Z')).toBe('2026-07-09'); // EDT, UTC-4
    expect(deadlineDay('2026-07-10T04:30:00Z')).toBe('2026-07-10'); // 00:30 EDT
  });
  it('date-only and zone-less times are taken as written; garbage is null', () => {
    expect(deadlineDay('2026-12-17')).toBe('2026-12-17');
    expect(deadlineDay('2026-12-17T01:00:00')).toBe('2026-12-17');
    expect(deadlineDay('')).toBeNull();
    expect(deadlineDay(null)).toBeNull();
    expect(deadlineDay('not a date')).toBeNull();
  });
  it('a written date in another format stays the written date (no zone shift in either direction)', () => {
    expect(deadlineDay('December 17, 2026')).toBe('2026-12-17');
    expect(deadlineDay('12/17/2026')).toBe('2026-12-17');
    expect(deadlinesConflict('December 17, 2026', '2026-12-17')).toBe(false);
  });
});

describe('the 29 Palms false conflict is gone', () => {
  it('a sibling or lot date of Dec 16 no longer conflicts with 2026-12-17T01:00Z', () => {
    expect(deadlinesConflict('2026-12-17T01:00:00Z', '2026-12-16')).toBe(false);
    expect(deadlinesConflict('2026-12-17T01:00:00Z', '2026-12-16T20:00:00-05:00')).toBe(false);
    expect(lotDeadlinesConflict('2026-12-17T01:00:00Z', [{ lot: 'Lot 1', date: '2026-12-16', excerpt: '16 December 2026' }])).toBe(false);
  });
  it('a real different day still conflicts', () => {
    expect(deadlinesConflict('2026-12-17T01:00:00Z', '2026-12-17')).toBe(true);
    expect(deadlinesConflict('2026-12-17T20:00:00Z', '2026-12-16')).toBe(true);
  });
});
