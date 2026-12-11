/**
 * Issue #3173 (Q3b) backend computation regression tests on real-shaped fixtures:
 *   1. Formula-estimated DoD commands (`isEstimated: true`) carry unverified provenance so
 *      the pop-up never labels them "Sampled from awards".
 *   2. When set-aside spend exceeds its parent total (either authoritative tier total or
 *      the row's displayed award sample), the inconsistency is logged and resolved as
 *      unknown (`null`), never clamped to 100% and never returned larger than the total.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
import { displayTotalSpending, resolveTmrSetAside } from '@/lib/market/tmr-set-aside';
import { totalSpendingHint } from '@/components/app/panels/MarketResearchPanel';

const EMPTY_OK = { success: true, agencies: [], upstream_failed: false, totalSpending: 0 };

function stubUpstreams(plan: {
  primary?: Record<string, unknown>;
  unrestricted?: Record<string, unknown>;
  roster?: Array<Record<string, unknown>>;
  department?: Array<Record<string, unknown>>;
  setAside?: Array<Record<string, unknown>>;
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
        if (body.filters?.set_aside_type_codes) return ok({ results: plan.setAside ?? [] });
        if (body.filters?.award_amounts) return ok({ results: [] });
        return ok({ results: plan.roster ?? [] });
      }
      if (body.category === 'awarding_agency') return ok({ results: plan.department ?? [] });
      return ok({ results: [] });
    }
    if (u.includes('spending_by_award_count')) return ok({ results: { contracts: 3 } });
    return ok({ results: [] });
  }));
}

const call = async () => {
  const res = await POST(new NextRequest('https://getmindy.ai/api/app/target-market-research', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'pro@example.com',
      naicsCode: '484230',
      businessType: 'Small Business',
      veteranStatus: 'Not Applicable',
    }),
  }));
  return res.json();
};

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  sb.calls.length = 0;
  vi.stubEnv('TWO_FACTOR_SECRET', 'test-secret');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Issue #3173: backend set-aside > parent total is unknown (null) and logged', () => {
  const energySubRow = {
    id: 'energy-sub',
    name: 'Energy',
    contractingOffice: 'Energy',
    subAgency: 'Energy',
    parentAgency: 'Department of Energy',
    officeId: 'EN',
    setAsideSpending: 1_000_000,
    totalSpending: 1_000_000,
    contractCount: 3,
  };

  it('resolveTmrSetAside returns null (unknown) and logs when categorySetAside exceeds parent total', () => {
    const out = resolveTmrSetAside({
      isOfficeLevel: false,
      totalSpending: 2_000_000,
      categorySetAside: 5_000_000,
      passEstablished: true,
      passComplete: true,
      keyIsCategoryKey: true,
    });
    expect(out).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('authoritative tier total ($2M) < category set-aside ($5M) → setAsideSpending is null (unknown) and logged', async () => {
    stubUpstreams({
      primary: { success: true, agencies: [energySubRow], upstream_failed: false, totalSpending: 1_000_000 },
      unrestricted: { success: true, agencies: [{ ...energySubRow, setAsideSpending: 1_500_000 }], upstream_failed: false, totalSpending: 1_500_000 },
      roster: [{ name: 'Energy', amount: 2_000_000, agency_name: 'Department of Energy' }],
      department: [{ name: 'Department of Energy', amount: 50_000_000 }],
      setAside: [{ name: 'Energy', amount: 5_000_000, agency_name: 'Department of Energy' }],
    });
    const json = await call();
    const row = json.agencies.find((a: { id: string }) => a.id === 'energy-sub');
    expect(row).toBeTruthy();
    expect(displayTotalSpending(row)).toBe(2_000_000);
    // Inconsistent ($5M set-aside > $2M total): must be unknown (null), never clamped to $2M or left at $5M.
    expect(row.setAsideSpending).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('rejected tier check (displayed sample $1.5M) vs category set-aside ($5M) → setAsideSpending is null (unknown) and logged', async () => {
    stubUpstreams({
      primary: { success: true, agencies: [energySubRow], upstream_failed: false, totalSpending: 1_000_000 },
      unrestricted: { success: true, agencies: [{ ...energySubRow, setAsideSpending: 1_500_000 }], upstream_failed: false, totalSpending: 1_500_000 },
      roster: [{ name: 'Energy', amount: 7_000_000, agency_name: 'Department of the Interior' }],
      department: [{ name: 'Department of Energy', amount: 50_000_000 }],
      setAside: [{ name: 'Energy', amount: 5_000_000, agency_name: 'Department of Energy' }],
    });
    const json = await call();
    const row = json.agencies.find((a: { id: string }) => a.id === 'energy-sub');
    expect(row).toBeTruthy();
    expect(displayTotalSpending(row)).toBe(1_500_000);
    // Must NEVER return $5M set-aside alongside $1.5M displayed total.
    expect(row.setAsideSpending).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('cat: roster row with total ($2M) < set-aside ($5M) → setAsideSpending is null (unknown) and logged', async () => {
    stubUpstreams({
      roster: [{ name: 'Forest Service', amount: 2_000_000, agency_name: 'Department of Agriculture' }],
      department: [{ name: 'Department of Agriculture', amount: 20_000_000 }],
      setAside: [{ name: 'Forest Service', amount: 5_000_000, agency_name: 'Department of Agriculture' }],
    });
    const json = await call();
    const row = json.agencies.find((a: { id: string }) => a.id === 'cat:FOREST SERVICE');
    expect(row).toBeTruthy();
    expect(displayTotalSpending(row)).toBe(2_000_000);
    expect(row.setAsideSpending).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('formula-estimated DoD command (isEstimated: true) is NOT labeled as a sample in totalSpendingHint', async () => {
    const estimatedCmd = {
      id: 'navy-NAVFAC',
      name: 'Naval Facilities Engineering Systems Command',
      contractingOffice: 'Naval Facilities Engineering Systems Command',
      subAgency: 'Department of the Navy',
      parentAgency: 'Department of Defense',
      officeId: '',
      setAsideSpending: 4_000_000,
      totalSpending: 4_000_000,
      contractCount: 10,
      hasSpecificOffice: true,
      isEstimated: true,
    };
    stubUpstreams({
      primary: { success: true, agencies: [estimatedCmd], upstream_failed: false, totalSpending: 4_000_000 },
      unrestricted: { success: true, agencies: [estimatedCmd], upstream_failed: false, totalSpending: 4_000_000 },
      department: [{ name: 'Department of Defense', amount: 100_000_000 }],
    });
    const json = await call();
    const row = json.agencies.find((a: { id: string }) => a.id === 'navy-NAVFAC');
    expect(row).toBeTruthy();
    expect(row.isEstimated).toBe(true);
    const hint = totalSpendingHint(row);
    expect(hint).not.toMatch(/Sampled from awards|All contracts/i);
    expect(hint).toMatch(/Unverified|Not established/i);
  });

  it('unsampled rollup with tierTotal=null and accurateTotal ($2M) < set-aside ($5M) → setAsideSpending is null and logged', async () => {
    const zeroSampleRow = {
      ...energySubRow,
      setAsideSpending: 0,
      totalSpending: 0,
    };
    stubUpstreams({
      primary: { success: true, agencies: [zeroSampleRow], upstream_failed: false, totalSpending: 0 },
      unrestricted: { success: true, agencies: [zeroSampleRow], upstream_failed: false, totalSpending: 0 },
      roster: [{ name: 'Energy', amount: 2_000_000, agency_name: 'Department of the Interior' }],
      department: [],
      setAside: [{ name: 'Energy', amount: 5_000_000, agency_name: 'Department of Energy' }],
    });
    const json = await call();
    const row = json.agencies.find((a: { id: string }) => a.id === 'energy-sub');
    expect(row).toBeTruthy();
    expect(row.totalSpending).toBe(2_000_000);
    expect(row.setAsideSpending).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
  });
});
