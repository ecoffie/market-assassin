/**
 * Phase 1 PR-B (docs/PLAN-data-coverage-loop.md): every forecast surface that reports a coverage gap records it once,
 * and a logger failure can never change or break the customer response.
 *
 * Behavioural for MCP get_agency_forecasts, /api/forecasts and /api/app/forecast-map (real handlers, mocked DB);
 * source-contract for FIND's Coming-soon horizon (no full-run harness exists for it).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

const log = vi.hoisted(() => ({ calls: [] as unknown[][], mode: 'ok' as 'ok' | 'throw' }));
const unhandled: unknown[] = [];
process.on('unhandledRejection', (r) => { unhandled.push(r); });
// Failure mode runs the REAL logger against a database client that rejects, so the test exercises the true
// boundary (the logger swallows its own failures and never rejects) instead of faking a rejection the real
// logger can never produce — a faked one would also leak as an unhandled rejection (Codex, #3306).
vi.mock('@/lib/coverage/log-gap', async (orig) => {
  const real = await orig<typeof import('@/lib/coverage/log-gap')>();
  const failingDb = { rpc: () => Promise.reject(new Error('database down')) };
  return {
    ...real,
    logCoverageGaps: vi.fn((...args: Parameters<typeof real.logCoverageGaps>) => {
      log.calls.push(args);
      if (log.mode === 'throw') return real.logCoverageGaps(args[0], args[1], args[2], failingDb as never);
      return Promise.resolve();
    }),
  };
});
vi.mock('@/lib/forecasts/query', () => ({
  queryForecastsWithFallback: vi.fn(async () => ({ forecasts: [], total: 0, degraded: false, sources: [], served_from: 'live', snapshot_at: null })),
}));
vi.mock('@/lib/two-factor-session', () => ({ requireMIAuthSession: vi.fn(() => ({ ok: true, email: 'user@example.com' })) }));
vi.mock('@/lib/resilience/last-good', () => ({
  saveSnapshot: vi.fn(async () => undefined), readSnapshot: vi.fn(async () => null),
  freshMeta: () => ({}), degradedMeta: () => ({}), isUpstreamOutage: () => false,
}));
vi.mock('@/lib/market/vocabulary', () => ({ getVocabulary: vi.fn(async () => []) }));
vi.mock('@/lib/gov-contacts/dodaac-directory', () => ({ loadDodaacNames: vi.fn(async () => new Map()) }));
vi.mock('@/lib/opportunities/map-data', async (orig) => ({
  ...(await orig<typeof import('@/lib/opportunities/map-data')>()),
  getForecastViewportPins: vi.fn(async () => []),
  getUnplacedForecastRows: vi.fn(async () => []),
}));
function builder() {
  const b: Record<string, unknown> = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (resolve: (v: unknown) => unknown) => resolve({ data: [], count: 0, error: null });
      return () => b;
    },
  });
  return b;
}
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => builder(), rpc: async () => ({ error: null }) }) }));

const { agencyForecasts } = await import('@/mcp/tools/forecasts');
const { GET: listGET } = await import('@/app/api/forecasts/route');
const { GET: mapGET } = await import('@/app/api/app/forecast-map/route');

const gapsOf = (call: unknown[]) => (call[2] as Array<{ requested: string }> | undefined ?? []).map((g) => g.requested);

beforeEach(() => { log.calls.length = 0; log.mode = 'ok'; vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('MCP get_agency_forecasts', () => {
  it('records the gap once, surface mcp', async () => {
    await agencyForecasts({ agency: 'NOAA' });
    expect(log.calls).toHaveLength(1);
    expect(log.calls[0].slice(0, 2)).toEqual(['forecast', 'mcp']);
    expect(gapsOf(log.calls[0])).toEqual(['NOAA']);
  });
  it('a covered agency records nothing', async () => {
    await agencyForecasts({ agency: 'DHS' });
    expect(log.calls.flatMap(gapsOf)).toEqual([]);
  });
  it('a logger failure does not change the answer', async () => {
    const ok = await agencyForecasts({ agency: 'NOAA' });
    log.mode = 'throw';
    const failed = await agencyForecasts({ agency: 'NOAA' });
    expect(failed).toEqual(ok);
  });
});

describe('/api/forecasts list', () => {
  const get = (qs: string) => listGET(new NextRequest(`http://localhost/api/forecasts?${qs}`));
  it('records the gap once, surface api_forecasts', async () => {
    const res = await get('agency=NOAA');
    expect(res.status).toBe(200);
    expect(log.calls).toHaveLength(1);
    expect(log.calls[0].slice(0, 2)).toEqual(['forecast', 'api_forecasts']);
    expect(gapsOf(log.calls[0])).toEqual(['NOAA']);
  });
  it('a second page records NOTHING — paging one search is one hit (Max, #3306)', async () => {
    await get('agency=NOAA&offset=50');
    expect(log.calls).toHaveLength(0);
  });
  it('a logger failure does not change the response', async () => {
    const ok = await (await get('agency=NOAA')).json();
    log.mode = 'throw';
    const failed = await (await get('agency=NOAA')).json();
    expect({ ...failed, timing: undefined, meta: undefined }).toEqual({ ...ok, timing: undefined, meta: undefined }); // timing is wall-clock
  });
});

describe('/api/app/forecast-map', () => {
  const get = (qs: string) => mapGET(new NextRequest(`http://localhost/api/app/forecast-map?bbox=-125,24,-66,50&${qs}`));
  it('records the gap on the counted response, surface maps', async () => {
    await get('agency=NOAA');
    expect(log.calls).toHaveLength(1);
    expect(log.calls[0].slice(0, 2)).toEqual(['forecast', 'maps']);
    expect(gapsOf(log.calls[0])).toEqual(['NOAA']);
  });
  it('a counts=0 pan records NOTHING — one search is one hit, not one per pan', async () => {
    await get('agency=NOAA&counts=0');
    expect(log.calls).toHaveLength(0);
  });
  it('a logger failure does not change the response', async () => {
    const ok = await (await get('agency=NOAA')).json();
    log.mode = 'throw';
    const failed = await (await get('agency=NOAA')).json();
    expect(failed).toEqual(ok);
  });
});

describe('a failing database never leaks an unhandled rejection', () => {
  it('after every failure-mode run above, nothing is left unhandled', async () => {
    await new Promise((r) => setTimeout(r, 0));
    expect(unhandled).toEqual([]);
  });
});

describe('FIND Coming-soon horizon (source contract)', () => {
  const src = readFileSync(join(process.cwd(), 'src/lib/opportunities/find-opportunities.ts'), 'utf8');
  it('logs the plan\'s forecast gaps inside queryComingSoon, fire-and-forget', () => {
    const body = src.slice(src.indexOf('async function queryComingSoon('), src.indexOf('async function queryComingSoon(') + 1500);
    expect(body).toMatch(/if \(offset === 0\) void logCoverageGaps\('forecast', 'find', gaps\)/);
  });
});

describe('every call site is fire-and-forget (never awaited)', () => {
  const files = [
    'src/mcp/tools/forecasts.ts', 'src/app/api/forecasts/route.ts',
    'src/app/api/app/forecast-map/route.ts', 'src/lib/opportunities/find-opportunities.ts',
  ];
  it.each(files)('%s', (f) => {
    const s = readFileSync(join(process.cwd(), f), 'utf8');
    expect(s).toMatch(/void logCoverageGaps\(/);
    expect(s).not.toMatch(/await logCoverageGaps\(/);
  });
});
