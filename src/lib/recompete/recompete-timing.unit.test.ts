import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { recompeteTiming, RECOMPETE_TIMING_PURE_JS, RECOMPETE_TIMING_JS } from './recompete-timing';

// Fixed clock: NOW is injected into every call, and Date is frozen too (scripts/audit-test-clock.mjs).
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-11T15:30:00Z')); });
afterEach(() => { vi.useRealTimers(); });
const NOW = Date.parse('2026-12-11T15:30:00Z');
const plus = (d: number) => new Date(Date.parse('2026-12-11T00:00:00Z') + d * 86400000).toISOString().slice(0, 10);

describe('recompeteTiming — evidence bands (T6, 82 hand-confirmed recompetes)', () => {
  it('unknown end date is null, never a guess', () => {
    expect(recompeteTiming(null, NOW)).toBeNull();
    expect(recompeteTiming(undefined, NOW)).toBeNull();
    expect(recompeteTiming('', NOW)).toBeNull();
    expect(recompeteTiming('not a date', NOW)).toBeNull();
    expect(recompeteTiming('2026-13-45', NOW)).toBeNull();
  });

  it('a passed end date makes no follow-on claim', () => {
    const t = recompeteTiming(plus(-1), NOW)!;
    expect(t.band).toBe('ended');
    expect(t.days_to_end).toBe(-1);
    expect([t.window_start, t.window_end, t.short, t.note, t.basis]).toEqual([null, null, null, null, null]);
  });

  it('inside 90 days, the recorded end date is the time (83%)', () => {
    for (const d of [0, 1, 45, 90]) {
      const t = recompeteTiming(plus(d), NOW)!;
      expect(t.band).toBe('near');
      expect(t.days_to_end).toBe(d);
      expect(t.window_start).toBe(plus(d));
      expect(t.window_end).toBe(plus(d));
      expect(t.likely_extended).toBe(false);
      expect(t.note).toContain('83%');
      expect(t.short).toMatch(/^Around [A-Z][a-z]{2} \d{4}$/);
    }
  });

  it('91–270 days: a ±90-day window, "may be extended" (29% later, median +32)', () => {
    for (const d of [91, 180, 270]) {
      const t = recompeteTiming(plus(d), NOW)!;
      expect(t.band).toBe('window');
      expect(t.window_start).toBe(plus(d - 90));
      expect(t.window_end).toBe(plus(d + 90));
      expect(t.likely_extended).toBe(false);
      expect(t.short).toMatch(/^[A-Z][a-z]{2} \d{4} \u2013 [A-Z][a-z]{2} \d{4}$/);
      expect(t.note).toMatch(/^May be extended/);
      expect(t.note).toContain('29%');
      expect(t.note).toContain('32 days');
    }
  });

  it('beyond 270 days: open-ended window, "likely to be extended" (63% later, median +154)', () => {
    const t = recompeteTiming(plus(400), NOW)!;
    expect(t.band).toBe('likely_extended');
    expect(t.window_start).toBe(plus(310));
    expect(t.window_end).toBeNull();
    expect(t.likely_extended).toBe(true);
    expect(t.short).toMatch(/^[A-Z][a-z]{2} \d{4} or later$/);
    expect(t.note).toMatch(/^Likely to be extended/);
    expect(t.note).toContain('63%');
    expect(t.note).toContain('154 days');
  });

  it('states the sample with every claim, and never a "random sample"', () => {
    for (const d of [10, 200, 500]) {
      const t = recompeteTiming(plus(d), NOW)!;
      expect(t.basis).toContain('82 hand-confirmed recompetes');
      expect(t.basis).toContain('not a random sample');
    }
  });

  it('copy never calls the window a solicitation or re-bid date', () => {
    for (const d of [10, 200, 500]) {
      const t = recompeteTiming(plus(d), NOW)!;
      const all = `${t.short} ${t.note} ${t.basis}`.toLowerCase();
      expect(all).not.toMatch(/solicit|re-?bid/);
    }
  });

  it('the row value stays short enough for the two-column drawer grid at phone width', () => {
    for (const d of [10, 200, 500]) expect(recompeteTiming(plus(d), NOW)!.short!.length).toBeLessThanOrEqual(19);
  });

  it('accepts a timestamp end date and uses the UTC day', () => {
    expect(recompeteTiming(`${plus(30)}T23:59:59Z`, NOW)!.days_to_end).toBe(30);
  });

  it('the browser script exposes the same function', () => {
    expect(RECOMPETE_TIMING_JS).toContain('window.__recompeteTiming=recompeteTiming');
    const win: Record<string, unknown> = {};
    new Function('window', `${RECOMPETE_TIMING_PURE_JS}; window.__recompeteTiming=recompeteTiming;`)(win);
    const browser = win.__recompeteTiming as typeof recompeteTiming;
    for (const d of [-5, 0, 90, 91, 270, 271, 900]) {
      expect(browser(plus(d), NOW)).toEqual(recompeteTiming(plus(d), NOW));
    }
  });
});
