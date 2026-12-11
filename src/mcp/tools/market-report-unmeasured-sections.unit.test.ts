/**
 * Issue #3179 — live probe `report-army-484230` (2026-12-09).
 *
 * `generate_market_report(naics="484230", agency="Department of the Army")` returned
 * `summary.total_market: 109890912.08` alongside `buying_agencies: 0`, `top_contractors: 0`,
 * `recompetes: 0`, `top_agencies: []`, `sections_grounded: 3/7`, `sections_failed: []`.
 *
 * Two coupled bugs:
 *   1. Data layer: `spend-query.ts` sent `Department of the Army` with `tier: 'toptier'`
 *      instead of `tier: 'subtier'` (`usaSpendingAwardingAgencyFilter`), so USASpending
 *      returned empty arrays for both `awarding_subagency` and `recipient`.
 *   2. Rule 5 ("Unknown is never zero"): failed / withheld / unmeasured sections still
 *      emitted `0` in `summary`, `sections`, `_ai_hint`, and hosted HTML instead of `null` /
 *      "Unknown" / "Not measured" with a reason.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  spendingMode: 'usaspending_schema' as 'usaspending_schema' | 'fail' | 'silent_empty',
  recompetesMode: 'empty_verified' as 'empty_verified' | 'degraded' | 'not_reported',
  forecastsMode: 'ok' as 'ok' | 'degraded',
  scopeFails: false,
  capturedSpendingFilters: [] as Array<{ category: string; filters: Record<string, unknown> }>,
}));

vi.mock('@/lib/market/keyword-coverage', async (orig) => ({
  ...(await orig<typeof import('@/lib/market/keyword-coverage')>()),
  keywordCoverage: vi.fn(async () => null),
  codeMarketSize: vi.fn(async () => ({
    totalMarket: 109_890_912.08,
    topPsc: { code: 'V112', name: 'TRANSPORTATION/TRAVEL/RELOCATION- TRANSPORTATION: MOTOR FREIGHT' },
    basis: 'naics' as const,
    windowKind: 'latest_complete_fy_live_api' as const,
    windowLabel: 'FY2025 (1 complete fiscal year · all awards coded NAICS 484230)',
    questionKind: 'code_pinned_fy_category_total' as const,
    fiscalYear: 2025,
  })),
}));

vi.mock('@/lib/market/undercount-signal', () => ({ detectUndercount: vi.fn(async () => null) }));

vi.mock('@/lib/market/spend-query', async (orig) => {
  const actual = await orig<typeof import('@/lib/market/spend-query')>();
  return {
    ...actual,
    resolveMarketScope: vi.fn(async (opts: Parameters<typeof actual.resolveMarketScope>[0]) => {
      if (state.scopeFails) throw new Error('scope lookup timeout');
      return actual.resolveMarketScope(opts);
    }),
    fetchSpendingCategory: vi.fn(async (category: string, filters: Record<string, unknown>, _limit: number, _tag?: string, opts?: { strict?: boolean }) => {
      state.capturedSpendingFilters.push({ category, filters });
      if (state.spendingMode === 'fail') {
        if (opts?.strict) throw new Error('HTTP 503');
        return [];
      }
      if (state.spendingMode === 'silent_empty') return [];

      // Emulate real USASpending schema: Department of the Army ONLY matches tier:'subtier'.
      const agencies = filters.agencies as Array<{ tier?: string; name?: string }> | undefined;
      if (agencies?.some((a) => a.name === 'Department of the Army' && a.tier === 'toptier')) {
        return [];
      }
      if (category === 'awarding_subagency') {
        return [{ name: 'Department of the Army', amount: 18_420_000, count: 0, rank: 1, uei: null }];
      }
      if (category === 'recipient') {
        return [
          { name: 'ACME FREIGHT SYSTEMS LLC', amount: 9_100_000, count: 0, rank: 1, uei: 'UEI111111111' },
          { name: 'BEACON LOGISTICS INC', amount: 4_300_000, count: 0, rank: 2, uei: 'UEI222222222' },
        ];
      }
      return [];
    }),
  };
});

vi.mock('@/mcp/tools/expiring-contracts', () => ({
  expiringContracts: vi.fn(async () => {
    if (state.recompetesMode === 'degraded') {
      return { contracts: [], _meta: { grounded: false, degraded: true, count: 0, total: null } };
    }
    if (state.recompetesMode === 'not_reported') {
      return { contracts: [], _meta: { grounded: false, degraded: false, count: 0, total: null, result_state: 'not_reported' } };
    }
    return { contracts: [], _meta: { grounded: false, degraded: false, count: 0, total: 0 } };
  }),
}));

vi.mock('@/mcp/tools/forecasts', () => ({
  agencyForecasts: vi.fn(async () => {
    if (state.forecastsMode === 'degraded') {
      return { queried: {}, forecasts: [], _meta: { grounded: false, degraded: true, count: 0, total: 0 } };
    }
    return {
      queried: {},
      forecasts: [{ id: 'f1', title: 'Specialized Freight Support', agency: 'Army', naics_code: '484230', fiscal_year: 'FY2027', set_aside_type: 'Small Business' }],
      _meta: { grounded: true, degraded: false, count: 1, total: 1 },
    };
  }),
}));

vi.mock('@/lib/gov-contacts/contact-roster', () => ({ queryFederalContacts: vi.fn(async () => ({ contacts: [], total: 0 })) }));
vi.mock('@/mcp/tools/agency-spending-detail', () => ({
  getAgencySpendingDetailTool: vi.fn(async () => ({
    agency: 'Department of the Army',
    total_obligated: 82_000_000_000,
    fiscal_year: 2025,
    sub_agencies: [],
    set_aside_breakdown: [],
    _meta: { grounded: true, degraded: false },
  })),
}));
vi.mock('@/mcp/tools/sba-goaling', () => ({
  getSbaGoalingShare: vi.fn(async () => ({
    agency: 'Department of Defense',
    _meta: { grounded: true, degraded: false },
  })),
}));
vi.mock('@/lib/market/report-store', () => ({
  saveMarketReport: vi.fn(async () => ({ id: 'report-army-484230-id', expires_at: '2031-02-20T00:00:00.000Z' })),
}));

import { generateMarketReport, buildHint } from './market-report';
import { renderStoredReportHtml } from '@/lib/market/stored-report-html';

const textOf = (html: string) =>
  html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

beforeEach(() => {
  state.spendingMode = 'usaspending_schema';
  state.recompetesMode = 'empty_verified';
  state.forecastsMode = 'ok';
  state.scopeFails = false;
  state.capturedSpendingFilters = [];
});

describe('#3179 — report-army-484230 root cause (subtier agency filter)', () => {
  it('queries Department of the Army as tier:subtier so buying_agencies and top_contractors populate instead of returning 0', async () => {
    const r = await generateMarketReport({ naics: '484230', agency: 'Department of the Army', userEmail: 'test@example.com' });

    expect(r.summary.total_market).toBe(109_890_912.08);
    expect(r.summary.buying_agencies).toBe(1);
    expect(r.summary.top_contractors).toBe(2);
    expect(r.sections.top_agencies).toEqual([expect.objectContaining({ name: 'Department of the Army', amount: 18_420_000 })]);
    expect(r.sections.competition.contractors).toHaveLength(2);
    expect(state.capturedSpendingFilters.length).toBeGreaterThanOrEqual(2);
    for (const call of state.capturedSpendingFilters) {
      expect(call.filters.agencies).toEqual([{ type: 'awarding', tier: 'subtier', name: 'Department of the Army' }]);
    }
  });
});

describe('#3179 — CLAUDE.md Rule 5: failed / unmeasured sections are null with a reason, never 0', () => {
  it('failed top_agencies, competition, and recompetes return null counts, list sections_failed with reasons, and render Unknown on the hosted page', async () => {
    state.spendingMode = 'fail';
    state.recompetesMode = 'degraded';
    const r = await generateMarketReport({ naics: '484230', agency: 'Department of the Army', userEmail: 'test@example.com' });

    expect(r.summary.total_market).toBe(109_890_912.08);
    expect(r.summary.buying_agencies).toBeNull();
    expect(r.summary.top_contractors).toBeNull();
    expect(r.summary.recompetes).toBeNull();
    expect(r.sections.top_agencies_total).toBeNull();
    expect(r.sections.competition.count).toBeNull();
    expect(r.sections.recompetes.count).toBeNull();
    expect(r._meta.sections_failed).toEqual(expect.arrayContaining(['top_agencies', 'competition', 'recompetes']));
    for (const name of ['top_agencies', 'competition', 'recompetes']) {
      const entry = r._meta.section_status?.find((s) => s.name === name);
      expect(entry?.status).toBe('failed');
      expect(entry?.reason).toBeTruthy();
    }

    const hint = buildHint(r).summary;
    expect(hint).not.toMatch(/\b0 top buying agencies\b|\b0 leading contractors\b|\b0 recompetes\b|\bnull\b/);

    // Hosted deliverable page (/reports/<id> uses renderStoredReportHtml on the stored payload).
    const hostedHtml = renderStoredReportHtml({
      id: 'report-army-484230-id',
      owner_email: 'test@example.com',
      subject: r.subject,
      client_name: null,
      params: {},
      payload: r as unknown as Record<string, unknown>,
      created_at: '2025-06-15T00:00:00.000Z',
      expires_at: null,
      revoked_at: null,
    });
    const hostedText = textOf(hostedHtml);
    expect(hostedText).toMatch(/Unknown Top agencies/);
    expect(hostedText).toMatch(/Unknown Leading contractors/);
    expect(hostedText).toMatch(/Unknown Recompetes/);
    expect(hostedText).not.toMatch(/\b0 Top agencies/);
    expect(hostedText).not.toMatch(/\b0 Leading contractors/);
    expect(hostedText).not.toMatch(/\b0 Recompetes/);
    expect(hostedText).not.toContain('Showing the top 0');
  });

  it('positive unfiltered NAICS total ($109.9M) with empty category response + not_reported recompetes are marked not_measured with null counts, never 0', async () => {
    state.spendingMode = 'silent_empty';
    state.recompetesMode = 'not_reported';
    const r = await generateMarketReport({ naics: '484230', userEmail: 'test@example.com' });

    expect(r.summary.total_market).toBe(109_890_912.08);
    expect(r.summary.buying_agencies).toBeNull();
    expect(r.summary.top_contractors).toBeNull();
    expect(r.summary.recompetes).toBeNull();
    expect(r._meta.sections_not_measured).toEqual(expect.arrayContaining(['top_agencies', 'competition', 'recompetes']));
    for (const name of ['top_agencies', 'competition', 'recompetes']) {
      const entry = r._meta.section_status?.find((s) => s.name === name);
      expect(entry?.status).toBe('not_measured');
      expect(entry?.reason).toBeTruthy();
    }

    const hostedText = textOf(r.deliverable.html);
    expect(hostedText).toMatch(/Not measured Top agencies/);
    expect(hostedText).toMatch(/Not measured Leading contractors/);
    expect(hostedText).toMatch(/Not measured Recompetes/);
    expect(hostedText).not.toMatch(/\b0 Top agencies/);
    expect(hostedText).not.toContain('Showing the top 0');
  });

  it('a failed resolveMarketScope marks top_agencies and competition as failed (null), not empty (0)', async () => {
    state.scopeFails = true;
    const r = await generateMarketReport({ naics: '484230', agency: 'Department of the Army' });

    expect(r.summary.buying_agencies).toBeNull();
    expect(r.summary.top_contractors).toBeNull();
    expect(r._meta.sections_failed).toEqual(expect.arrayContaining(['top_agencies', 'competition']));
    expect(r._meta.degraded).toBe(true);
  });

  it('app path parity: mergeStateEvidence preserves null unmeasured counts instead of coercing to 0', async () => {
    const { mergeStateEvidence } = await import('@/lib/ask-mindy/evidence-merge');
    state.spendingMode = 'fail';
    state.recompetesMode = 'degraded';
    const va = await generateMarketReport({ naics: '484230', agency: 'Department of the Army', state: 'VA' });
    const md = await generateMarketReport({ naics: '484230', agency: 'Department of the Army', state: 'MD' });
    const merged = mergeStateEvidence([va, md], ['VA', 'MD']);

    expect(merged.summary.buying_agencies).toBeNull();
    expect(merged.summary.top_contractors).toBeNull();
    expect(merged.summary.recompetes).toBeNull();
    expect(merged.sections.top_agencies_total).toBeNull();
    expect(merged.sections.competition.count).toBeNull();
    expect(merged.sections.recompetes.count).toBeNull();
  });
});
