/** #1701 remainder (Maps Open): an unknown in-view count never reads as "not capped". */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openViewCapped } from './open-map-capped';

const base = { maxPins: 1000, dlaPinsReturned: 0, dlaTotal: 0 };

describe('openViewCapped', () => {
  it('a known in-view count decides: at/over the cap is capped, under is not', () => {
    expect(openViewCapped({ ...base, rawInView: 4200, rawRowsReturned: 1000 })).toBe(true);
    expect(openViewCapped({ ...base, rawInView: 1000, rawRowsReturned: 1000 })).toBe(true);
    expect(openViewCapped({ ...base, rawInView: 312, rawRowsReturned: 312 })).toBe(false);
  });
  it('an UNKNOWN in-view count (null) with a full page is capped — the old ?? 0 said "not capped"', () => {
    expect(openViewCapped({ ...base, rawInView: null, rawRowsReturned: 1000 })).toBe(true);
    // the pre-fix expression, for the record:
    const before = (rawInView: number | null) => (rawInView ?? 0) >= 1000;
    expect(before(null)).toBe(false);
  });
  it('an unknown in-view count with a partial page is not capped (everything in view came back)', () => {
    expect(openViewCapped({ ...base, rawInView: null, rawRowsReturned: 37 })).toBe(false);
  });
  it('DLA caps still apply either way', () => {
    expect(openViewCapped({ ...base, rawInView: 10, rawRowsReturned: 10, dlaPinsReturned: 1000 })).toBe(true);
    expect(openViewCapped({ ...base, rawInView: null, rawRowsReturned: 10, dlaPinsReturned: 40, dlaTotal: 90 })).toBe(true);
  });
  it('the Open map route uses it (no ?? 0 on the in-view count)', () => {
    const route = readFileSync(join(__dirname, '../../app/api/app/opportunity-map/route.ts'), 'utf8');
    expect(route).toContain('openViewCapped({');
    expect(route).not.toContain('(totalInView ?? 0) >= MAX_PINS');
  });
});
