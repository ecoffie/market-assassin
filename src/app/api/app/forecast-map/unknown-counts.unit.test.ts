/**
 * #1701: the forecast map never turns an unknown count into a number.
 * - a failed market count is totalForFilters null (it used to fall back to the number of pins in view);
 * - the location-less total is null when the list was requested but its read or the unmapped count failed;
 * - when the list was not requested at all, 0 is the honest value (nothing location-less is listed).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

const state = vi.hoisted(() => ({
  pins: [] as unknown[], unplacedRows: [] as unknown[], unplacedFail: false,
  total: { count: 5 as number | null, error: null as { message: string } | null },
  unmapped: { count: 3 as number | null, error: null as { message: string } | null },
}));
vi.mock('@/lib/opportunities/map-data', async (orig) => ({
  ...(await orig<typeof import('@/lib/opportunities/map-data')>()),
  getForecastViewportPins: vi.fn(async () => state.pins),
  getUnplacedForecastRows: vi.fn(async () => { if (state.unplacedFail) throw new Error('unplaced down'); return state.unplacedRows; }),
}));
// Head-count builder: the `.not('map_lat', …)` query is the market total; `.is('map_lat', null)` is the unmapped count.
function builder() {
  let kind: 'total' | 'unmapped' = 'total';
  const b: Record<string, unknown> = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (resolve: (v: unknown) => unknown) => resolve(kind === 'total' ? state.total : state.unmapped);
      if (prop === 'is') return () => { kind = 'unmapped'; return b; };
      return () => b;
    },
  });
  return b;
}
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => builder() }) }));

const { GET } = await import('./route');
const get = async (qs: string) => (await GET(new NextRequest(`http://localhost/api/app/forecast-map?bbox=-125,24,-66,50&${qs}`))).json();

beforeEach(() => {
  state.pins = [{ id: 'f1' }, { id: 'f2' }]; state.unplacedRows = [{ id: 'u1' }]; state.unplacedFail = false;
  state.total = { count: 5, error: null }; state.unmapped = { count: 3, error: null };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('/api/app/forecast-map unknown counts (#1701)', () => {
  it('a failed market count is null, never the in-view pin count', async () => {
    state.total = { count: null, error: { message: 'canceling statement due to statement timeout' } };
    const b = await get('naics=541512');
    expect(b.totalForFilters).toBeNull();
  });

  it('a count that came back with no number is null too', async () => {
    state.total = { count: null, error: null };
    expect((await get('naics=541512')).totalForFilters).toBeNull();
  });

  it('known counts pass through; the unplaced total is the unmapped count when the list was fetched', async () => {
    const b = await get('naics=541512&includeUnplaced=1');
    expect(b.totalForFilters).toBe(5);
    expect(b.unmappedForFilters).toBe(3);
    expect(b.unplacedTotal).toBe(3);
  });

  it('list requested but its read failed: unplacedTotal is null, never 0', async () => {
    state.unplacedFail = true;
    expect((await get('naics=541512&includeUnplaced=1')).unplacedTotal).toBeNull();
  });

  it('list requested but the unmapped count failed: unplacedTotal is null, never 0', async () => {
    state.unmapped = { count: null, error: { message: 'timeout' } };
    const b = await get('naics=541512&includeUnplaced=1');
    expect(b.unmappedForFilters).toBeNull();
    expect(b.unplacedTotal).toBeNull();
  });

  it('list not requested: 0, nothing location-less is listed', async () => {
    expect((await get('naics=541512')).unplacedTotal).toBe(0);
  });
});
