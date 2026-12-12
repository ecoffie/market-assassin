/**
 * #1673: the forecast list (/api/forecasts) keeps "unavailable" and "unknown" distinct from a measured 0.
 * - discovery carries the canonical Forecast coverage (the same block Maps Forecast and MCP read), so a buyer with no
 *   forecast publisher (NOAA, FAA, ...) reads as a coverage gap, not "0 forecasts match";
 * - a count that did not come back is pagination.total null, never 0.
 * The rows are unchanged (additive fields only).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

vi.mock('@/lib/two-factor-session', () => ({ requireMIAuthSession: vi.fn(() => ({ ok: true, email: 'user@example.com' })) }));
vi.mock('@/lib/resilience/last-good', () => ({
  saveSnapshot: vi.fn(async () => undefined), readSnapshot: vi.fn(async () => null),
  freshMeta: () => ({}), degradedMeta: () => ({}), isUpstreamOutage: () => false,
}));
vi.mock('@/lib/market/vocabulary', () => ({ getVocabulary: vi.fn(async () => []) }));
vi.mock('@/lib/gov-contacts/dodaac-directory', () => ({ loadDodaacNames: vi.fn(async () => new Map()) }));

const state = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, count: 0 as number | null }));
function builder() {
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'or', 'eq', 'ilike', 'like', 'in', 'gte', 'lte', 'not', 'neq', 'order', 'range', 'limit']) b[m] = () => b;
  b.then = (resolve: (v: unknown) => unknown) => resolve({ data: state.rows, count: state.count, error: null });
  return b;
}
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => builder() }) }));

const { GET } = await import('./route');
import { mapsForecastRequest, mapsForecastDiscoveryMeta } from '@/lib/opportunities/maps-forecast-discovery';

const get = async (qs: string) => (await GET(new NextRequest(`http://localhost/api/forecasts?${qs}`))).json();
const row = { id: 'f1', title: 'Cloud support', source_agency: 'DHS', naics_code: '541512', fiscal_year: 'FY2027' };

beforeEach(() => { state.rows = []; state.count = 0; });

describe('/api/forecasts list: coverage and unknown counts (#1673)', () => {
  it('a buyer with no forecast publisher reads as unestablished coverage, not a measured zero', async () => {
    const body = await get('agency=NOAA&naics=541512');
    expect(body.success).toBe(true);
    expect(body.discovery.coverage).toBe('unestablished');
    expect(body.discovery.coverage_gaps[0]).toMatchObject({ requested: 'NOAA', reason: 'unresolved_publisher' });
  });

  it('discovery is the SAME canonical block Maps Forecast reads, for the same params', async () => {
    const qs = 'agency=FAA&naics=541512&search=cloud';
    const body = await get(qs);
    const p = new URLSearchParams(qs);
    expect(body.discovery).toEqual(mapsForecastDiscoveryMeta(mapsForecastRequest((k) => p.get(k)).plan));
    expect(body.discovery.coverage).toBe('unestablished');
  });

  it('an unestablished buyer whose count query SUCCEEDS with 0 still reads total null (production check on #3258)', async () => {
    state.rows = []; state.count = 0; // what production returned for NOAA on 2026-12-12
    const body = await get('agency=NOAA&limit=5');
    expect(body.discovery.coverage).toBe('unestablished');
    expect(body.pagination.total).toBeNull();
    expect(body.pagination.hasMore).toBe(false);
    expect(body.forecasts).toEqual([]);
  });

  it('a covered buyer whose count is a real 0 keeps 0 (a measurement)', async () => {
    state.rows = []; state.count = 0;
    const body = await get('agency=DHS&naics=999999');
    expect(body.discovery.coverage).toBe('ok');
    expect(body.pagination.total).toBe(0);
  });

  it('a covered buyer keeps its measured total', async () => {
    state.rows = [row]; state.count = 1;
    const body = await get('agency=DHS&naics=541512');
    expect(body.discovery.coverage).toBe('ok');
    expect(body.pagination.total).toBe(1);
  });

  it('a count that did not come back is null, never 0', async () => {
    state.rows = [row]; state.count = null;
    const body = await get('agency=DHS&naics=541512');
    expect(body.pagination.total).toBeNull();
    expect(body.pagination.hasMore).toBe(false);
  });
});
