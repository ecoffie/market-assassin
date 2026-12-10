/**
 * Q3 + Q3b regression tests (2026-12-06):
 * - Q3: confirmed-empty must assess raw category results (unnamed spend, unparsed/missing
 *   amounts, and negative net obligations are never confirmed empty), and resolveTmrSetAside
 *   must distinguish a reported non-positive obligation from an absent result.
 * - Q3b: pop-up/drawer totals must never show a rejected merged category total labelled as
 *   sampled (show row sample or unknown), and set-aside spend must be capped against the
 *   reconciled displayed total rather than the larger merged total.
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
import { displayTotalSpending, totalSpendingHint } from '@/components/app/panels/MarketResearchPanel';
import { resolveTmrSetAside } from '@/lib/market/tmr-set-aside';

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
        if (body.filters?.set_aside_type_codes) {
          return ok({ results: plan.setAside ?? [] });
        }
        if (body.filters?.award_amounts) {
          return ok({ results: [] });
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

describe('Q3: confirmed-empty inspects raw category rows, never display-filtered rows', () => {
  it('unnamed sub-agency roster row with spend → unknown, NEVER confirmed empty', async () => {
    stubUpstreams({
      roster: [{ name: '', amount: 5_000_000 }],
      department: [],
    });
    const json = await call();
    expect(json.empty_confirmed).toBe(false);
    expect(json.total_count).toBeNull();
  });

  it('unparsed or missing-amount sub-agency roster row → unknown, NEVER confirmed empty', async () => {
    stubUpstreams({
      roster: [{ name: 'Forest Service', amount: null }],
      department: [],
    });
    const json1 = await call();
    expect(json1.empty_confirmed).toBe(false);
    expect(json1.total_count).toBeNull();

    stubUpstreams({
      roster: [{ name: 'Forest Service', amount: '5000000' }],
      department: [],
    });
    const json2 = await call();
    expect(json2.empty_confirmed).toBe(false);
    expect(json2.total_count).toBeNull();
  });

  it('negative net department obligations (deobligations) → unknown, NEVER confirmed empty', async () => {
    stubUpstreams({
      roster: [],
      department: [{ name: 'Department of Agriculture', amount: -250_000 }],
    });
    const json = await call();
    expect(json.empty_confirmed).toBe(false);
    expect(json.total_count).toBeNull();
  });

  it('negative net sub-agency roster obligations → unknown, NEVER confirmed empty', async () => {
    stubUpstreams({
      roster: [{ name: 'Forest Service', amount: -250_000 }],
      department: [],
    });
    const json = await call();
    expect(json.empty_confirmed).toBe(false);
    expect(json.total_count).toBeNull();
  });

  it('explicit finite $0 rows in roster and department still confirm empty', async () => {
    stubUpstreams({
      roster: [{ name: 'Forest Service', amount: 0 }],
      department: [{ name: 'Department of Agriculture', amount: 0 }],
    });
    const json = await call();
    expect(json.empty_confirmed).toBe(true);
    expect(json.total_count).toBe(0);
  });

  it('unusable unnamed/null-name roster or department rows with $0 → unknown, NEVER confirmed empty', async () => {
    stubUpstreams({
      roster: [{ name: '', amount: 0 }],
      department: [],
    });
    const json1 = await call();
    expect(json1.empty_confirmed).toBe(false);
    expect(json1.total_count).toBeNull();

    stubUpstreams({
      roster: [],
      department: [{ name: null, amount: 0 }],
    });
    const json2 = await call();
    expect(json2.empty_confirmed).toBe(false);
    expect(json2.total_count).toBeNull();
  });

  it('Exclude DoD: a malformed/unusable DoD-tagged roster row still makes the result unknown, NEVER confirmed empty', async () => {
    stubUpstreams({
      roster: [{ name: 'Department of the Army', agency_abbreviation: 'DOD', amount: null }],
      department: [],
    });
    const json = await call({ excludeDOD: true });
    expect(json.empty_confirmed).toBe(false);
    expect(json.total_count).toBeNull();
  });

  it('Exclude DoD: a truncated page-1 roster of DoD rows (hasNext: true) is NOT confirmed empty', async () => {
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const body = JSON.parse(String(init?.body || '{}'));
      if (u.includes('/api/usaspending/find-agencies')) return ok(EMPTY_OK);
      if (u.includes('spending_by_category')) {
        if (body.category === 'awarding_subagency' && !body.filters?.set_aside_type_codes && !body.filters?.award_amounts) {
          return ok({
            results: [{ name: 'Department of the Army', agency_abbreviation: 'DOD', amount: 5_000_000 }],
            page_metadata: { hasNext: true },
          });
        }
        return ok({ results: [], page_metadata: { hasNext: false } });
      }
      return ok({ results: [] });
    }));
    const json = await call({ excludeDOD: true });
    expect(json.empty_confirmed).toBe(false);
    expect(json.total_count).toBeNull();
  });
});

describe('Q3: resolveTmrSetAside distinguishes reported non-positive obligations from absence', () => {
  it('reported $0 or negative net obligation stays established ($0) even on truncated / non-category-keyed rows', () => {
    expect(resolveTmrSetAside({
      isOfficeLevel: false,
      totalSpending: 1_000_000,
      categorySetAside: 0,
      passEstablished: true,
      passComplete: false,
      keyIsCategoryKey: false,
    })).toBe(0);

    expect(resolveTmrSetAside({
      isOfficeLevel: false,
      totalSpending: 1_000_000,
      categorySetAside: -5_000,
      passEstablished: true,
      passComplete: false,
      keyIsCategoryKey: false,
    })).toBe(0);
  });

  it('absent result (undefined) remains unknown (null) when pass is incomplete or key is not category-keyed', () => {
    expect(resolveTmrSetAside({
      isOfficeLevel: false,
      totalSpending: 1_000_000,
      categorySetAside: undefined,
      passEstablished: true,
      passComplete: false,
      keyIsCategoryKey: true,
    })).toBeNull();

    expect(resolveTmrSetAside({
      isOfficeLevel: false,
      totalSpending: 1_000_000,
      categorySetAside: undefined,
      passEstablished: true,
      passComplete: true,
      keyIsCategoryKey: false,
    })).toBeNull();
  });
});

describe('Q3b: pop-up/drawer totals reconcile with their source and set-aside cap', () => {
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

  it('rejected tier/parent check shows the row’s own sample (never the merged category total labelled as sampled)', async () => {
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
    expect(row.savedTotalSpending).toBeNull();
    expect(row.totalSpendingBasis).toBe('agency_sampled');
    // Drawer must show the row's own sample ($1.5M), never the rejected $50M merged category total.
    expect(displayTotalSpending(row)).toBe(1_500_000);
    // Verified set-aside aggregate ($5M) stays intact for ranking rather than being truncated to the partial award sample.
    expect(row.setAsideSpending).toBe(5_000_000);
  });

  it('a same-named buyer under a different department in the set-aside pass never establishes $0 or spend for this row', async () => {
    stubUpstreams({
      primary: { success: true, agencies: [energySubRow], upstream_failed: false, totalSpending: 1_000_000 },
      unrestricted: { success: true, agencies: [{ ...energySubRow, setAsideSpending: 1_500_000 }], upstream_failed: false, totalSpending: 1_500_000 },
      roster: [{ name: 'Energy', amount: 2_000_000, agency_name: 'Department of Energy' }],
      department: [{ name: 'Department of Energy', amount: 50_000_000 }],
      // Same name "Energy", DIFFERENT parent department, reported $0: must NOT become $0 for DOE Energy.
      setAside: [{ name: 'Energy', amount: 0, agency_name: 'Department of the Interior' }],
    });
    const json = await call();
    const row = json.agencies.find((a: { id: string }) => a.id === 'energy-sub');
    expect(row).toBeTruthy();
    expect(row.setAsideSpending).toBeNull();
  });

  it('displayTotalSpending preserves unknown (null) when totalSpending is missing on office/legacy rows', () => {
    expect(displayTotalSpending({ totalSpending: undefined, savedTotalSpending: null })).toBeNull();
    expect(displayTotalSpending({ totalSpending: null, savedTotalSpending: null, totalSpendingBasis: 'office_sampled' })).toBeNull();
  });

  it('ambiguous cat: rollup with no award sample displays null (unknown "—"), never the ambiguous category total', async () => {
    stubUpstreams({
      roster: [
        { name: 'Energy', amount: 2_000_000, code: 'E1', agency_abbreviation: 'DOE' },
        { name: 'Energy', amount: 7_000_000, code: 'E2', agency_abbreviation: 'DOI' },
      ],
      department: [{ name: 'Department of Energy', amount: 50_000_000 }],
    });
    const json = await call();
    const row = json.agencies.find((a: { id: string }) => a.id === 'cat:ENERGY');
    expect(row).toBeTruthy();
    expect(row.savedTotalSpending).toBeNull();
    expect(row.totalSpendingBasis).toBe('agency_sampled');
    expect(displayTotalSpending(row)).toBeNull();
    expect(totalSpendingHint(row)).not.toMatch(/Sampled from awards|All contracts/);
  });

  it('set-aside on a tier-matched sub-agency rollup is capped at its tier-specific displayed total, never the merged department total', async () => {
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
    expect(row.savedTotalSpending).toBe(2_000_000);
    expect(displayTotalSpending(row)).toBe(2_000_000);
    // Set-aside ($5M raw) MUST be capped at the displayed tier total ($2M), never the merged $50M!
    expect(row.setAsideSpending).toBe(2_000_000);
    expect(row.setAsideSpending).toBeLessThanOrEqual(displayTotalSpending(row)!);
  });
});
