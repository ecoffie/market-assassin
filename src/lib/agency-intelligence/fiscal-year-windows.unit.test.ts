/**
 * Agency-intelligence fiscal years (Agent 4 / Eric, 2026-11-28; tasks/agency-intel-fiscal-year-dry-run-2026-11-28.md):
 * spending PATTERN windows use the latest COMPLETE federal FY; labels use the CURRENT federal FY; the briefing
 * read window stays tolerant so rows labelled under the old calendar-year default never drop out.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { currentFederalFiscalYear, lastCompleteFederalFiscalYear } from '@/lib/contractor/award-history-shape';
import { fetchNAICSSpending, fetchAgencySpendingPatterns } from './fetchers/usaspending';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('federal fiscal-year helpers', () => {
  it('November 2026: current FY2027, last complete FY2025', () => {
    const nov = new Date('2026-11-28T12:00:00Z');
    expect(currentFederalFiscalYear(nov)).toBe(2027);
    expect(lastCompleteFederalFiscalYear(nov)).toBe(2025);
  });
  it('June 2026: current FY2026 (partial), last complete FY2025', () => {
    const jun = new Date('2026-06-15T12:00:00Z');
    expect(currentFederalFiscalYear(jun)).toBe(2026);
    expect(lastCompleteFederalFiscalYear(jun)).toBe(2025);
  });
});

describe('NAICS spending window = the latest COMPLETE federal FY', () => {
  for (const [label, now, start, end] of [
    ['November', '2026-11-28T12:00:00Z', '2024-10-01', '2025-09-30'],
    ['June', '2026-06-15T12:00:00Z', '2024-10-01', '2025-09-30'],
  ] as const) {
    it(`${label}: queries ${start}..${end}, never the current partial FY`, async () => {
      vi.useFakeTimers(); vi.setSystemTime(new Date(now));
      const bodies: unknown[] = [];
      vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: { body?: string }) => {
        if (init?.body) bodies.push(JSON.parse(init.body));
        return { ok: true, json: async () => ({ results: [] }) };
      }));
      await fetchNAICSSpending('541512');
      const tp = (bodies[0] as { filters: { time_period: Array<{ start_date: string; end_date: string }> } }).filters.time_period[0];
      expect(tp).toEqual({ start_date: start, end_date: end });
    });
  }
});

describe('toptier spending label = the CURRENT federal FY', () => {
  it('November 2026 rows are named FY2027 (the endpoint reports USAspending\'s current FY)', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-28T12:00:00Z'));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ results: [{ agency_name: 'Department of Energy', abbreviation: 'DOE', toptier_code: '089', obligated_amount: 1e9, budget_authority_amount: 2e9, current_total_budget_authority_amount: 3e11, outlay_amount: 1e9, percentage_of_total_budget_authority: 0.01 }] }) })));
    const rows = await fetchAgencySpendingPatterns({ limit: 1 });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].fiscal_year).toBe(2027);
    expect(rows[0].title).toMatch(/^FY2027 /);
  });
});
