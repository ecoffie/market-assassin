/**
 * #1701: an in-view count that did not come back is UNKNOWN (null), never the number of pins returned, and an unknown
 * in-view count never reads as "not capped". (The market total already went null in #1692.)
 */
import { describe, it, expect } from 'vitest';
import { mapsRecompeteRequest } from './maps-recompete-discovery';
import { buildRecompeteMapBody, MAX_PINS, type MarketRead } from './recompete-map-paths';

const req = mapsRecompeteRequest((k) => (k === 'naics' ? '541512' : null));
const row = (id: string) => ({ contract_id: id, period_of_performance_current_end: '2025-06-01', piid: id, map_lat: 38, map_lng: -77 });
const read = (over: Partial<MarketRead>): MarketRead => ({ total: 3, unmapped: 1, inView: 2, pins: [row('A'), row('B')], followOns: [], ms: 1, ...over });

describe('recompete map body: unknown in-view (#1701)', () => {
  it('a known in-view count passes through', () => {
    const b = buildRecompeteMapBody(req, read({ inView: 2 })) as Record<string, unknown>;
    expect(b.totalInView).toBe(2);
    expect(b.capped).toBe(false);
  });

  it('an unknown in-view count is null, not the number of pins returned', () => {
    const b = buildRecompeteMapBody(req, read({ inView: null })) as Record<string, unknown>;
    expect(b.totalInView).toBeNull();
    expect(b.capped).toBe(false);
  });

  it('unknown in-view with a full page reads as capped, never "not capped" by default', () => {
    const full = Array.from({ length: MAX_PINS }, (_, i) => row(`P${i}`));
    const b = buildRecompeteMapBody(req, read({ inView: null, pins: full })) as Record<string, unknown>;
    expect(b.capped).toBe(true);
  });
});
