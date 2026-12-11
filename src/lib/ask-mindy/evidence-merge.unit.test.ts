import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mergeStateEvidence } from './evidence-merge';
import type { MarketReportResult } from '@/mcp/tools/market-report';
import { renderMarketReportHtml } from '@/lib/market/market-report-html';

const ev = (state: string, recs: Array<{ contract_id: string }>, agencies: Array<{ name: string; amount: number }>, pub = 'publish') => ({
  subject: 'x', generated_for: null, basis: null, reconciliation: null,
  summary: { total_market: 100, total_market_basis: { state_scoped: false, requested_state: state } },
  sections: {
    market_size: null, top_agencies: agencies, top_agencies_total: agencies.length,
    competition: { contractors: [{ recipient_uei: 'U1', recipient_name: 'Acme', total_obligated: 5 }], count: 1 },
    recompetes: { contracts: recs, count: recs.length }, forecasts: { forecasts: [], count: 0 },
    contacts: { people: [{ office_code: 'A1', name: 'P', email: 'e' }], office_codes: ['A1'] }, agency_detail: null, set_aside_gap: null,
  },
  deliverable: { html: '', url: null, report_id: null },
  _meta: { publication_state: pub },
}) as unknown as MarketReportResult;

describe('mergeStateEvidence', () => {
  const m = mergeStateEvidence([
    ev('VA', [{ contract_id: 'c1' }, { contract_id: 'c2' }], [{ name: 'DOT', amount: 10 }]),
    ev('MD', [{ contract_id: 'c2' }, { contract_id: 'c3' }], [{ name: 'DOT', amount: 5 }, { name: 'NAVY', amount: 20 }]),
  ], ['VA', 'MD']);
  it('dedupes contracts across states', () => {
    expect((m.sections.recompetes.contracts as Array<{ contract_id: string }>).map((r) => r.contract_id)).toEqual(['c1', 'c2', 'c3']);
  });
  it('sums agencies and competitors and re-ranks', () => {
    expect(m.sections.top_agencies).toEqual([{ name: 'NAVY', amount: 20 }, { name: 'DOT', amount: 15 }]);
    expect((m.sections.competition.contractors as Array<{ total_obligated: number }>)[0].total_obligated).toBe(10);
  });
  it('dedupes contacts and names every requested state on the headline basis', () => {
    expect((m.sections.contacts as unknown as { people: unknown[] }).people).toHaveLength(1);
    expect((m.summary.total_market_basis as { requested_state: string }).requested_state).toBe('VA, MD');
  });
  it('ignores a state whose measurement failed; all failed returns the failure', () => {
    const onlyMd = mergeStateEvidence([ev('VA', [{ contract_id: 'v' }], [], 'measurement_failure'), ev('MD', [{ contract_id: 'm' }], [])], ['VA', 'MD']);
    expect((onlyMd.sections.recompetes.contracts as Array<{ contract_id: string }>).map((r) => r.contract_id)).toEqual(['m']);
    expect(mergeStateEvidence([ev('VA', [], [], 'measurement_failure'), ev('MD', [], [], 'measurement_failure')], ['VA', 'MD'])._meta.publication_state).toBe('measurement_failure');
  });
});

describe('mergeStateEvidence — section statuses reconcile across every state (#3179 Codex P2)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-10T00:00:00.000Z')); });
  afterEach(() => { vi.useRealTimers(); });

  type Status = { name: string; status: string; required: boolean; reason?: string };
  const withForecasts = (state: string, forecasts: Array<{ forecast_id: string; title: string }>, status: Status) => {
    const e = ev(state, [], []) as unknown as {
      sections: { forecasts: unknown }; summary: Record<string, unknown>; _meta: Record<string, unknown>;
    };
    const failed = status.status !== 'ok' && status.status !== 'empty';
    e.sections.forecasts = { forecasts, count: failed ? null : forecasts.length };
    e.summary.forecasts = failed ? null : forecasts.length;
    e._meta.section_status = [status];
    if (failed) e._meta.sections_failed = [status.name];
    return e as unknown as MarketReportResult;
  };
  const FAILED: Status = { name: 'forecasts', status: 'failed', required: false, reason: 'Upstream lookup failed; count is unknown, not zero.' };
  const OK: Status = { name: 'forecasts', status: 'ok', required: false };
  const EMPTY: Status = { name: 'forecasts', status: 'empty', required: false };
  const rows = [{ forecast_id: 'f1', title: 'Forecast One' }, { forecast_id: 'f2', title: 'Forecast Two' }];
  const statusOf = (r: MarketReportResult) => r._meta.section_status?.find((x) => x.name === 'forecasts');
  const render = (r: MarketReportResult) => renderMarketReportHtml({ ...r, generated_at: '2026-12-10T00:00:00.000Z' } as never);
  const forecastKpi = (html: string) => html.match(/<div class="stat"><div class="stat-v">([^<]*)<\/div>(?:<div class="stat-sub"[^>]*>([^<]*)<\/div>)?<div class="stat-l">Forecasts<\/div>/);

  it('failed in one state, rows in the other: combined count with a partial note, in BOTH state orders', () => {
    for (const order of [['VA', 'MD'], ['MD', 'VA']]) {
      const byState: Record<string, MarketReportResult> = {
        VA: withForecasts('VA', [], FAILED),
        MD: withForecasts('MD', rows, OK),
      };
      const merged = mergeStateEvidence(order.map((o) => byState[o]), order);
      expect(merged.summary.forecasts).toBe(2);
      expect(statusOf(merged)?.status).toBe('ok');
      expect(statusOf(merged)?.reason).toMatch(/Partial.*VA.*MD/);
      const kpi = forecastKpi(render(merged));
      expect(kpi?.[1]).toBe('2');
      expect(kpi?.[2]).toMatch(/Partial lookup/);
      expect(render(merged)).toContain('Forecast One');
      expect(merged._meta.sections_failed).toEqual(['forecasts']);
    }
  });

  it('failed in one state, nothing in the other: Unknown, never 0, in BOTH state orders', () => {
    for (const order of [['VA', 'MD'], ['MD', 'VA']]) {
      const byState: Record<string, MarketReportResult> = {
        VA: withForecasts('VA', [], FAILED),
        MD: withForecasts('MD', [], EMPTY),
      };
      const merged = mergeStateEvidence(order.map((o) => byState[o]), order);
      expect(statusOf(merged)?.status).toBe('failed');
      expect(forecastKpi(render(merged))?.[1]).toBe('Unknown');
    }
  });

  it('measured in every state keeps a plain measured status with no partial note', () => {
    const merged = mergeStateEvidence([withForecasts('VA', [], EMPTY), withForecasts('MD', rows, OK)], ['VA', 'MD']);
    expect(statusOf(merged)).toEqual({ name: 'forecasts', status: 'ok', required: false });
    expect(render(merged)).not.toContain('Partial lookup');
  });

  it('measured empty in every state stays empty (a real zero)', () => {
    const merged = mergeStateEvidence([withForecasts('VA', [], EMPTY), withForecasts('MD', [], EMPTY)], ['VA', 'MD']);
    expect(statusOf(merged)?.status).toBe('empty');
    expect(forecastKpi(render(merged))?.[1]).toBe('0');
  });
});
