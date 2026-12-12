/**
 * THE MAP-TRUTH CONTRACT must hold for ALL THREE HORIZONS, not just Open.
 *
 * THE BUG THIS GUARDS (browser-verified on prod 2026-09-12): the merged pill read
 *   "3,122 of 135,054 opportunities · 477 not shown on map"
 * 135,054 is the SUM of all three horizons (Open 9,341 + Awarded 106,965 + Forecast 18,748),
 * but 477 counted OPEN ONLY. Awarded carries 45,069 unmapped rows and Forecast 14,939 — none
 * of them disclosed. So the numerator and denominator were denominated differently and the
 * figure UNDER-REPORTED what the map was hiding, which is the precise failure this contract
 * exists to prevent. Under-disclosure is worse than no disclosure: it looks like an answer.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { mapsRecompeteRequest, mapsRecompeteSurfaceOps } from '@/lib/recompete/maps-recompete-discovery';

const openSrc = readFileSync(join(__dirname, '../api/app/opportunity-map/route.ts'), 'utf8');
// Since Phase C2 the Awarded filter contract (incl. the parameterised map_lat bound) lives in the
// adapter the route calls; the invariant is checked across both files.
const recompeteSrc = readFileSync(join(__dirname, '../api/app/recompete-map/route.ts'), 'utf8')
  + readFileSync(join(__dirname, '../../lib/recompete/maps-recompete-discovery.ts'), 'utf8')
  // Since Recompete Gate 2 the route's reads live in recompete-map-paths.ts (readOld verbatim + readNew).
  + readFileSync(join(__dirname, '../../lib/recompete/recompete-map-paths.ts'), 'utf8');
const forecastSrc = readFileSync(join(__dirname, '../api/app/forecast-map/route.ts'), 'utf8');
const clientSrc = readFileSync(join(__dirname, 'route.ts'), 'utf8');

describe('every horizon reports what it cannot draw', () => {
  it('Open reports unmappedForFilters', () => {
    expect(openSrc).toContain('unmappedForFilters');
    // Since 2026-10-25 Open tallies mapped vs locationless LISTINGS in one walk (open-market-count.ts).
    const lib = readFileSync(join(__dirname, '../../lib/opportunities/open-market-count.ts'), 'utf8');
    expect(lib).toContain('if (r.map_lat != null) mapped.add(key);');
    expect(lib).toContain('unmapped: all.size - mapped.size');
  });
  it('Awarded reports unmappedForFilters (33,127 rows were invisible)', () => {
    expect(recompeteSrc).toContain('unmappedForFilters');
    // Since Recompete Gate 2 the mapped bound is part of the shared surface spec (both appliers read it).
    const surface = mapsRecompeteRequest(() => null).surface;
    expect(mapsRecompeteSurfaceOps(surface, 'none')).toContainEqual({ op: 'isnull', col: 'map_lat' });
  });

  it('Awarded\'s unmapped query is NOT self-contradictory', () => {
    // THE BUG THIS PINS (caught in review of this very PR, proven against prod):
    // applyFilters hardcoded `.not('map_lat','is',null)`, so an unmapped count layered on top
    // asked for `map_lat IS NOT NULL AND map_lat IS NULL` and ALWAYS RETURNED 0 — silently
    // contributing nothing for a horizon holding 33,127 unmapped rows. Measured: the old query
    // returned 0, the fixed one 33,127. No error, just a plausible zero — the same failure class
    // the disclosure exists to prevent, reproduced inside the fix for it.
    //
    // The bound must therefore be PARAMETERISED, never appended by the caller.
    expect(recompeteSrc).toContain("mapped: 'only' | 'none' | 'any'");
    // Behavior, not text (Gate 2 made the bound data): 'only' and 'none' each carry exactly ONE bound,
    // they are opposite, and 'any' (market truth) carries none — never both at once.
    const surface = mapsRecompeteRequest(() => null).surface;
    const bound = (m: 'only' | 'none' | 'any') => mapsRecompeteSurfaceOps(surface, m).filter((o) => o.col === 'map_lat');
    expect(bound('only')).toEqual([{ op: 'notnull', col: 'map_lat' }]);
    expect(bound('none')).toEqual([{ op: 'isnull', col: 'map_lat' }]);
    expect(bound('any')).toEqual([]);
    // And the unmapped head must REQUEST 'none' rather than post-filtering a mapped-only query.
    const head = recompeteSrc.slice(recompeteSrc.indexOf('const unmappedHead'));
    expect(head.slice(0, 220)).toContain("'none'");
    expect(head.slice(0, 220)).not.toContain(".is('map_lat', null)");
  });
  it('Forecast reports unmappedForFilters (14,939 rows were invisible)', () => {
    expect(forecastSrc).toContain('unmappedForFilters');
    expect(forecastSrc).toContain("is('map_lat', null)");
  });
  it('each treats an unestablished count as UNKNOWN, never 0', () => {
    for (const src of [openSrc, recompeteSrc, forecastSrc]) {
      expect(src).toMatch(/unmappedForFilters[^\n]*null|unmappedForFilters = uc \?\? null/);
    }
  });
});

describe('Forecast counts unconditionally', () => {
  it('the COUNT is not gated behind includeUnplaced (only the ROWS are)', () => {
    // It used to sit inside `if (hasSearchKey && includeUnplaced==='1')`, so an unfiltered view
    // reported 0 unmapped forecasts when the truth was ~14,939.
    // Maps P0 (2026-09-24): the reads run concurrently, so "before the gate" is now "not inside it".
    // The unmapped count is gated ONLY on counts=0 (the client already holds it for this intent) —
    // never on includeUnplaced / a search key.
    const i = forecastSrc.indexOf('const unmappedP = withCounts');
    const end = forecastSrc.indexOf('const unplacedP');
    expect(i).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(i);
    const def = forecastSrc.slice(i, end);
    expect(def).toContain(".is('map_lat', null)");
    expect(def).not.toContain('includeUnplaced');
    expect(def).not.toContain('hasSearchKey');
  });
});

describe('client aggregation', () => {
  it('sums unmapped across horizons, matching the summed denominator', () => {
    expect(clientSrc).toContain('unmappedTot+=');
  });
  it('does NOT double-count forecast rows already surfaced in the list', () => {
    // forecast `unplaced` rows are concat'd into OPPS and counted in TOTAL; counting them again
    // as "not shown on map" would report the same rows twice.
    // #1701: an unknown unplaced total (null) subtracts the rows actually listed, never 0.
    expect(clientSrc).toContain("unmappedTot+=Math.max(0,(p.unmappedTotal||0)-(typeof p.unplacedTotal==='number'?p.unplacedTotal:(p.unplaced?p.unplaced.length:0)))");
  });
  it('one UNKNOWN horizon makes the whole figure unknown (never silently 0)', () => {
    expect(clientSrc).toContain('unmappedUnknown=true');
  });
});
