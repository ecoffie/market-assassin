/**
 * Write-time map stamping for agency_forecasts (#1018, Reviewer B). The helper is pure; these pin
 * the placement rules and that BOTH the daily sync route and the one-time drain call it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { forecastMapCoords, stampForecastMapCoords } from './map-stamp';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const NONE = { map_lat: null, map_lng: null, map_loc_source: null };

describe('forecastMapCoords', () => {
  it('a real city + state pins at city precision', () => {
    const c = forecastMapCoords({ external_id: 'F-1', pop_city: 'Norfolk', pop_state: 'VA' });
    expect(c.map_loc_source).toBe('city');
    // Norfolk, within the per-row jitter
    expect(Math.abs((c.map_lat as number) - 36.85)).toBeLessThan(0.3);
    expect(Math.abs((c.map_lng as number) + 76.25)).toBeLessThan(0.3);
  });
  it('a state alone pins at state precision', () => {
    const c = forecastMapCoords({ external_id: 'F-2', pop_state: 'VA' });
    expect(c.map_loc_source).toBe('state');
    expect(c.map_lat).not.toBeNull();
  });
  it('Navy installation shorthand in the state column resolves through the gazetteer', () => {
    const c = forecastMapCoords({ external_id: 'F-3', pop_state: 'NORFOLK' });
    expect(c.map_loc_source).toBe('city');
    expect(Math.abs((c.map_lat as number) - 36.85)).toBeLessThan(0.3);
  });
  it.each(['Nationwide', 'TBD', '', null])('no resolvable place (%s) gives no keys a value: never a guessed coordinate', (st) => {
    expect(forecastMapCoords({ external_id: 'F-4', pop_state: st })).toEqual(NONE);
  });
  it('the jitter seed is external_id: the same forecast lands in the same place whatever else the row carries', () => {
    const a = forecastMapCoords({ external_id: 'SEED-1', pop_state: 'VA' });
    const b = forecastMapCoords({ external_id: 'SEED-1', pop_state: 'VA', id: 'db-uuid-only-the-drain-has' } as never);
    expect(b).toEqual(a);
  });
});

describe('stampForecastMapCoords', () => {
  it('gives EVERY row all three keys (null when unresolvable) so an upsert batch never mixes key shapes', () => {
    const rows: Array<Record<string, unknown>> = [
      { external_id: 'R1', pop_city: 'Norfolk', pop_state: 'VA' },
      { external_id: 'R2', pop_state: 'Nationwide' },
    ];
    expect(stampForecastMapCoords(rows)).toBe(1);
    for (const r of rows) expect(Object.keys(r)).toEqual(expect.arrayContaining(['map_lat', 'map_lng', 'map_loc_source']));
    expect(rows[1]).toMatchObject(NONE);
  });
});

describe('both writers use the one helper', () => {
  it('the daily sync route stamps every deduped row before the upsert', () => {
    const src = read('src/app/api/cron/sync-forecasts/route.ts');
    expect(src).toMatch(/import \{ stampForecastMapCoords \} from '@\/lib\/forecasts\/map-stamp'/);
    const stamp = src.indexOf('stampForecastMapCoords(deduped)');
    expect(stamp).toBeGreaterThan(0);
    expect(stamp).toBeLessThan(src.indexOf(".upsert(batch, { onConflict: 'source_agency,external_id' })"));
    expect(src).not.toMatch(/=\s*resolvePinCoord\(/);
  });
  it('the drain uses the same helper and selects external_id for the seed', () => {
    const src = read('scripts/backfill-forecast-latlng.ts');
    expect(src).toMatch(/import \{ forecastMapCoords \} from '..\/src\/lib\/forecasts\/map-stamp'/);
    expect(src).toMatch(/const SELECT = 'id, external_id,/);
    expect(src).not.toMatch(/resolvePinCoord\(\{ notice_id: r\.id/);
  });
});
