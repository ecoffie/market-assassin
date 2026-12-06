import { describe, it, expect } from 'vitest';
import { watchBadgeLabel, WATCH_BADGE_LABEL_JS } from './badge-label';
import { readFileSync } from 'fs';
import { join } from 'path';

describe('Watchlist badge label (#3038): unknown is never 0 or an undercount', () => {
  it('every search known: the total, nothing for 0, 99+ cap', () => {
    expect(watchBadgeLabel({ success: true, count: 7, knownCount: 7, unknownSearches: 0 })).toBe('7');
    expect(watchBadgeLabel({ success: true, count: 0, knownCount: 0, unknownSearches: 0 })).toBeNull();
    expect(watchBadgeLabel({ success: true, count: 140 })).toBe('99+');
  });
  it('some searches unknown: a labelled floor "N+", never a bare total', () => {
    expect(watchBadgeLabel({ success: true, count: null, knownCount: 3, unknownSearches: 1 })).toBe('3+');
    expect(watchBadgeLabel({ success: true, count: null, knownCount: 250, unknownSearches: 2 })).toBe('99+');
  });
  it('nothing known (only unknown searches) or a failed call: no badge — never "0"', () => {
    expect(watchBadgeLabel({ success: true, count: null, knownCount: 0, unknownSearches: 1 })).toBeNull();
    expect(watchBadgeLabel({ success: false })).toBeNull();
    expect(watchBadgeLabel(null)).toBeNull();
  });
});

describe('the inline Map-page copy is the same rule (no drift)', () => {
  // eslint-disable-next-line no-new-func
  const js = new Function(`return (${WATCH_BADGE_LABEL_JS});`)() as (d: unknown) => string | null;
  const cases = [
    { success: true, count: 7 }, { success: true, count: 0 }, { success: true, count: 140 },
    { success: true, count: null, knownCount: 3, unknownSearches: 1 }, { success: true, count: null, knownCount: 250 },
    { success: true, count: null, knownCount: 0, unknownSearches: 1 }, { success: false }, null,
  ];
  for (const c of cases) it(JSON.stringify(c), () => expect(js(c)).toBe(watchBadgeLabel(c as never)));

  it('every page that fetches the badge renders it through the shared rule', () => {
    // The main Map page's script templates are checked WITHOUT ${} interpolation (check-drawer-js), so it carries a
    // verbatim copy of the rule instead; assert that copy is byte-identical.
    const mapSrc = readFileSync(join(process.cwd(), 'src/app/opportunity-map/route.ts'), 'utf8');
    expect(mapSrc).toContain(`var lbl=(${WATCH_BADGE_LABEL_JS})(d);`);
    for (const rel of ['src/app/opportunity-map/favorites/route.ts',
      'src/app/opportunity-map/pursuits/route.ts', 'src/app/opportunity-map/reports/route.ts']) {
      const src = readFileSync(join(process.cwd(), rel), 'utf8');
      expect(src, rel).toContain('(${WATCH_BADGE_LABEL_JS})(d)');
      expect(src, rel).not.toMatch(/d\.count\)\?d\.count:0|d\.success&&d\.count>0/);
    }
  });
});
