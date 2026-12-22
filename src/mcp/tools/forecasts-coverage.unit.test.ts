/**
 * get_agency_forecasts states plainly when Mindy holds no forecast data for the requested agency
 * (Ask Mindy Backend Spec, Nov 21 2026: "add DLA and NGA or state plainly that coverage doesn't exist").
 *
 * Reproduced 2026-11-21: agency "DLA" or "SOCOM" resolves to a known identity with no feed, so the query
 * filtered `source_agency.is.null` (matches nothing) and the tool answered "No forecasts matched. Broaden
 * the NAICS prefix" — a zero for an agency we do not cover. Same rule as find_opportunities' Coming soon.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const q = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock('@/lib/forecasts/query', () => ({
  queryForecastsWithFallback: vi.fn(async (input: Record<string, unknown>) => {
    q.calls.push(input);
    return { forecasts: [], total: 0, degraded: false, sources: [], served_from: 'live', snapshot_at: null };
  }),
}));

const gapLog = vi.hoisted(() => ({ served: [] as Array<number | null | undefined> }));
vi.mock('@/lib/coverage/log-gap', async (orig) => ({
  ...(await orig<typeof import('@/lib/coverage/log-gap')>()),
  logCoverageGaps: vi.fn(async (_d: unknown, _s: unknown, _g: unknown, _c: unknown, served?: number | null) => { gapLog.served.push(served); }),
}));

const { agencyForecasts, forecastAgencyCoverage } = await import('./forecasts');
const { queryForecastsWithFallback } = await import('@/lib/forecasts/query');
const { annotateResultContract } = await import('@/lib/mcp/result-contract');
const { toolParameters } = await import('@/lib/mcp/tool-registry');

beforeEach(() => { q.calls.length = 0; gapLog.served.length = 0; });

describe('an agency with no forecast feed is unavailable, never zero', () => {
  it.each(['DLA', 'Defense Logistics Agency', 'SOCOM'])('%s → unavailable, the query is not run', async (agency) => {
    const r = await agencyForecasts({ agency });
    expect(q.calls).toHaveLength(0);
    expect(r._meta).toMatchObject({ grounded: false, total: null, coverage: 'unestablished', result_state: 'unavailable' });
    expect(r._meta.coverage_gaps![0]).toMatchObject({ reason: 'publisher_without_forecasts' });
    annotateResultContract(r as never, { agency }, toolParameters('get_agency_forecasts'));
    expect((r._meta as { result_state: string }).result_state).toBe('unavailable');
  });

  it('DLA names the parent and the dataset that does cover it', async () => {
    const r = await agencyForecasts({ agency: 'DLA' });
    expect(r._meta.coverage_gaps).toEqual([expect.objectContaining({ label: 'Defense Logistics Agency', parentWithData: 'DOD', note: expect.stringMatching(/DIBBS/) })]);
  });

  it('an agency that resolves to no forecast publisher at all (NGA) is unavailable too', async () => {
    const r = await agencyForecasts({ agency: 'NGA' });
    expect(q.calls).toHaveLength(0);
    expect(r._meta.coverage_gaps).toEqual([{ requested: 'NGA', reason: 'unresolved_publisher' }]);
  });
});

describe('covered agencies still run', () => {
  it('Navy → coverage ok, the query runs, a real zero stays a zero', async () => {
    const r = await agencyForecasts({ agency: 'Navy' });
    expect(q.calls).toHaveLength(1);
    expect(r._meta).toMatchObject({ coverage: 'ok', total: 0 });
    expect(r._meta.coverage_gaps).toBeUndefined();
  });

  it('no agency asked → ok', async () => {
    await agencyForecasts({ naics: '561720' });
    expect(q.calls).toHaveLength(1);
    expect(forecastAgencyCoverage(undefined)).toEqual({ coverage: 'ok', gaps: [] });
  });

  it('a covered + uncovered list → partial: runs, and names the gap', async () => {
    const r = await agencyForecasts({ agency: 'NAVY,DLA' });
    expect(q.calls).toHaveLength(1);
    expect(r._meta.coverage).toBe('partial');
    expect(r._meta.coverage_gaps!.map((g) => g.label ?? g.requested)).toEqual(['Defense Logistics Agency']);
  });
});

describe('demand logging never records a failed lookup as an empty answer (Reviewer B P2)', () => {
  it('error with no last-good snapshot → served rows unknown (null), not 0', async () => {
    vi.mocked(queryForecastsWithFallback).mockResolvedValueOnce({ forecasts: [], total: 0, degraded: true } as never);
    await agencyForecasts({ agency: 'Navy' });
    expect(gapLog.served).toEqual([null]);
  });
  it('a real empty answer is still logged as 0', async () => {
    await agencyForecasts({ agency: 'Navy' });
    expect(gapLog.served).toEqual([0]);
  });
  it('a last-good snapshot logs the rows it served', async () => {
    vi.mocked(queryForecastsWithFallback).mockResolvedValueOnce({ forecasts: [{ id: 'f1' }], total: 1, degraded: true, served_from: 'last_good', snapshot_at: '2025-06-01T00:00:00Z' } as never);
    await agencyForecasts({ agency: 'Navy' });
    expect(gapLog.served).toEqual([1]);
  });
});
