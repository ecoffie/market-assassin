/**
 * Q5 Market Research math gaps regression tests (2026-12-06):
 * 1. Buyers outside the top-100-by-total that appear in the set-aside category pass must get a
 *    rollup row (with measured setAsideSpending and null/unknown totalSpending, never $0) so
 *    Set-Aside lens crowns the right buyer and SB mix includes all measured set-aside spend.
 * 2. Coverage flag (`set_aside_complete`) must travel with each row response (AgencyTable and
 *    bootstrap separately) so smallBusinessMix certifies the exact population shown in chartRows.
 * 3. SAT fallback must suppress a `coveredByRollup` office ONLY when its matching rollup with
 *    established SAT is present in the same sum (never dropping offices when the rollup was cut
 *    by Free top-10 or when the SAT category pass failed).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';

const sb = vi.hoisted(() => ({ calls: [] as Array<[string, unknown[]]> }));
vi.mock('@supabase/supabase-js', () => {
  const result = { data: [], error: null, count: 0 };
  const make = (name: string): unknown => new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === 'then') return (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
      if (prop === 'maybeSingle' || prop === 'single') return async () => ({ data: null, error: null });
      return make(String(prop));
    },
    apply(_t, _this, args) { sb.calls.push([name, args]); return make(name); },
  });
  return { createClient: () => make('client') };
});
vi.mock('@/lib/api-auth', () => ({
  verifyClaimedIdentity: vi.fn(async () => ({ status: 'verified', email: 'pro@example.com' })),
  verifyMIAccess: vi.fn(async () => ({ tier: 'pro', isStaff: false })),
  identityFailureResponse: vi.fn(),
}));

import { POST } from './route';
import { pickTopSpending, smallBusinessMix } from '@/components/app/panels/market-research-top-spending';
import { rollupChartBuyers } from '@/components/app/panels/MarketResearchPanel';

const EMPTY_OK = { success: true, agencies: [], upstream_failed: false, totalSpending: 0 };

function stubUpstreams(plan: {
  primary?: Record<string, unknown>;
  unrestricted?: Record<string, unknown>;
  roster?: Array<Record<string, unknown>>;
  department?: Array<Record<string, unknown>>;
  setAside?: Array<Record<string, unknown>>;
  sat?: Array<Record<string, unknown>> | 'fail';
}) {
  const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const body = JSON.parse(String(init?.body || '{}'));
    if (u.includes('/api/usaspending/find-agencies')) {
      return ok(body.businessType ? (plan.primary ?? EMPTY_OK) : (plan.unrestricted ?? EMPTY_OK));
    }
    if (u.includes('spending_by_category')) {
      if (body.category === 'awarding_subagency') {
        if (body.filters?.set_aside_type_codes) {
          return ok({ results: plan.setAside ?? [] });
        }
        if (body.filters?.award_amounts) {
          if (plan.sat === 'fail') return new Response('down', { status: 503 });
          return ok({ results: plan.sat ?? [] });
        }
        return ok({ results: plan.roster ?? [] });
      }
      if (body.category === 'awarding_agency') {
        return ok({ results: plan.department ?? [] });
      }
      return ok({ results: [] });
    }
    if (u.includes('spending_by_award_count')) return ok({ results: { contracts: 3 } });
    return ok({ results: [] });
  }));
}

const call = async (extra: Record<string, unknown> = {}) => {
  const res = await POST(new NextRequest('https://getmindy.ai/api/app/target-market-research', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'pro@example.com',
      naicsCode: '484230',
      businessType: 'Small Business',
      veteranStatus: 'Not Applicable',
      ...extra,
    }),
  }));
  return res.json();
};

beforeEach(() => {
  sb.calls.length = 0;
  vi.stubEnv('TWO_FACTOR_SECRET', 'test-secret');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Q5 Gap 1: set-aside buyers outside the top-100-by-total get a rollup row', () => {
  it('appends a sub-agency found only in the set-aside pass so Set-Aside lens & SB mix include it without fabricating a total', async () => {
    stubUpstreams({
      roster: [{ name: 'Veterans Health Administration', amount: 50_000_000, agency_name: 'Department of Veterans Affairs' }],
      department: [{ name: 'Department of Veterans Affairs', amount: 50_000_000 }],
      setAside: [
        { name: 'Veterans Health Administration', amount: 500_000, agency_name: 'Department of Veterans Affairs' },
        // Outside top-100-by-total, yet the #1 set-aside buyer in this market.
        { name: 'Indian Health Service', amount: 4_200_000, agency_name: 'Department of Health and Human Services' },
      ],
    });
    const json = await call();
    expect(json.success).toBe(true);
    const ihs = json.agencies.find((a: { name: string }) => a.name === 'Indian Health Service');
    expect(ihs).toBeTruthy();
    expect(ihs.id).toBe('cat:INDIAN HEALTH SERVICE');
    expect(ihs.parentAgency).toBe('Department of Health and Human Services');
    expect(ihs.setAsideSpending).toBe(4_200_000);
    expect(ihs.metric_top_spending).toBe(4_200_000);
    // All-contracts total was NOT in the top-100 total pass: unknown (null), never fabricated $0.
    expect(ihs.totalSpending).toBeNull();
    expect(ihs.savedTotalSpending).toBeNull();
    // Set-Aside lens crowns IHS ($4.2M), not VHA ($500K).
    expect(pickTopSpending(json.agencies)?.name).toBe('Indian Health Service');
    // Total-spending chart excludes set-aside-only rows (never plots set-aside $ as all-contracts total).
    expect(rollupChartBuyers(json.agencies).map((b) => b.subAgency)).not.toContain('Indian Health Service');
    // Small Business Mix looks up SBA Goaling shares by parent department first — IHS matches HHS.
    const parentShares: Record<string, number> = {
      'Department of Health and Human Services': 0.25,
      'Department of Veterans Affairs': 0.35,
    };
    const mix = smallBusinessMix(
      json.agencies,
      (row: { parentAgency: string; subAgency: string; name: string }) =>
        parentShares[row.parentAgency] ?? parentShares[row.subAgency] ?? parentShares[row.name] ?? null,
      { fullCoverage: json.set_aside_complete === true },
    );
    expect(mix.base).toBe(4_700_000);
    expect(mix.weighted).toBeCloseTo(4_200_000 * 0.25 + 500_000 * 0.35, 2);
  });

  it('respects Exclude DoD when appending set-aside-only sub-agencies', async () => {
    stubUpstreams({
      roster: [{ name: 'Forest Service', amount: 10_000_000, agency_name: 'Department of Agriculture' }],
      department: [{ name: 'Department of Agriculture', amount: 10_000_000 }],
      setAside: [
        { name: 'Forest Service', amount: 500_000, agency_name: 'Department of Agriculture' },
        { name: 'USTRANSCOM', amount: 9_000_000, agency_abbreviation: 'DOD', agency_name: 'Department of Defense' },
      ],
    });
    const json = await call({ excludeDOD: true });
    const names = json.agencies.map((a: { name: string }) => a.name);
    expect(names).toContain('Forest Service');
    expect(names).not.toContain('USTRANSCOM');
  });
});

describe('Q5 Gap 2: coverage flag travels with each row response (AgencyTable vs bootstrap)', () => {
  it('AgencyTable passes its own set_aside_complete coverage through onRowsChange and the panel pairs chartRows with its matching flag', () => {
    const panel = readFileSync(
      join(__dirname, '../../../../components/app/panels/MarketResearchPanel.tsx'),
      'utf8',
    );
    // AgencyTable must compute coverage from its OWN response (not leave the parent reading bootstrap's flag).
    expect(panel).toMatch(/onRowsChange\?\.\(nextRows,\s*requestKey,\s*\{\s*setAsideFullCoverage:/);
    // Parent must select chartRows AND fullCoverage from the same row source.
    expect(panel).toMatch(/selectChartRowSource\(/);
  });
});

describe('Q5 Gap 3: SAT provenance on rollups so SAT fallback only suppresses offices when an established rollup is in the same sum', () => {
  it('marks cat: rollup satEstablished=false when the SAT category pass fails, and true when it succeeds', async () => {
    stubUpstreams({
      roster: [{ name: 'Veterans Health Administration', amount: 50_000_000 }],
      department: [{ name: 'Department of Veterans Affairs', amount: 50_000_000 }],
      sat: 'fail',
    });
    const failedJson = await call();
    const failedRow = failedJson.agencies.find((a: { name: string }) => a.name === 'Veterans Health Administration');
    expect(failedRow).toBeTruthy();
    expect(failedRow.satEstablished).toBe(false);
    expect(failedRow.isRollup).toBe(true);

    stubUpstreams({
      roster: [{ name: 'Veterans Health Administration', amount: 50_000_000 }],
      department: [{ name: 'Department of Veterans Affairs', amount: 50_000_000 }],
      sat: [{ name: 'Veterans Health Administration', amount: 1_200_000 }],
    });
    const okJson = await call();
    const okRow = okJson.agencies.find((a: { name: string }) => a.name === 'Veterans Health Administration');
    expect(okRow).toBeTruthy();
    expect(okRow.satEstablished).toBe(true);
    expect(okRow.satSpending).toBe(1_200_000);
    expect(okRow.isRollup).toBe(true);
  });
});
