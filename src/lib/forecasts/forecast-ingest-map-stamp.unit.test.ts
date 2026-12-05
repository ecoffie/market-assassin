/**
 * Daily forecast ingesters stamp map coords at write time with the shared helper (Reviewer A, #1018
 * follow-up). DOJ's write payloads are asserted behaviourally in doj-ingest-untitled.unit.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { forecastMapPatch } from './map-stamp';

describe('forecastMapPatch (update path)', () => {
  it('a patch that leaves the place alone touches no map column', () => {
    expect(forecastMapPatch({ pop_city: 'Norfolk', pop_state: 'VA' }, { title: 'New title' }, 'X-1')).toEqual({});
  });
  it('a place change re-stamps from the held row with the patch applied', () => {
    const c = forecastMapPatch({ pop_city: 'Norfolk', pop_state: 'VA' }, { pop_city: null, pop_state: 'TX' }, 'X-2');
    expect(c.map_loc_source).toBe('state');
    expect(typeof c.map_lat).toBe('number');
  });
  it('a place changed to something unresolvable clears the pin (never a stale coordinate)', () => {
    expect(forecastMapPatch({ pop_state: 'VA' }, { pop_state: 'Nationwide' }, 'X-3'))
      .toEqual({ map_lat: null, map_lng: null, map_loc_source: null });
  });
});

describe('every daily agency_forecasts ingester stamps inserts and place-changing updates', () => {
  it.each(['doj', 'hhs', 'nasa', 'ssa'])('%s-ingest', (name) => {
    const src = readFileSync(join(process.cwd(), `src/lib/forecasts/${name}-ingest.ts`), 'utf8');
    expect(src).toMatch(/import \{ forecastMapCoords, forecastMapPatch \} from '\.\/map-stamp'/);
    expect(src).toMatch(/\.\.\.forecastMapCoords\(/);   // insert rows
    expect(src).toMatch(/\.update\(\{ \.\.\.(u\.)?patch, \.\.\.forecastMapPatch\(/);   // update patches
  });
});
