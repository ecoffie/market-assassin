/**
 * Codex round 4: the WITH-set-aside find-agencies pass can return no agencies while
 * the unrestricted pass and the category roster find buyers (a keyword market with
 * no set-aside awards). TMR used to return "No matching agencies" off the primary
 * pass alone — and with empty_confirmed that became "Agencies to review: 0".
 *
 * Supabase, auth and USAspending are faked; the real route logic runs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// Any Supabase chain resolves to an empty, error-free result (cache miss, no SAM rows).
// Every method call is recorded so the cache key and cache writes can be asserted.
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
const cacheKeysRead = () => sb.calls.filter(([n, a]) => n === 'eq' && a[0] === 'naics_code').map(([, a]) => String(a[1]));
const cacheWrites = () => sb.calls.filter(([n, a]) => n === 'upsert' && (a[0] as { agencies?: unknown })?.agencies !== undefined);
vi.mock('@/lib/api-auth', () => ({
  verifyClaimedIdentity: vi.fn(async () => ({ status: 'anonymous' })),
  verifyMIAccess: vi.fn(async () => ({ tier: 'free', isStaff: false })),
  identityFailureResponse: vi.fn(),
}));

import { POST } from './route';

type Plan = {
  primary: Record<string, unknown>;
  unrestricted: Record<string, unknown>;
  roster: Array<Record<string, unknown>> | 'fail' | 'malformed';
  /** Department aggregate rows (default: $5M at USDA). */
  department?: Array<Record<string, unknown>>;
};

function stubUpstreams(plan: Plan) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const body = JSON.parse(String(init?.body || '{}'));
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.includes('/api/usaspending/find-agencies')) {
      return ok(body.businessType ? plan.primary : plan.unrestricted);
    }
    if (u.includes('spending_by_category')) {
      if (body.category === 'awarding_subagency') {
        if (plan.roster === 'fail') return new Response('down', { status: 503 });
        if (plan.roster === 'malformed') return ok({ results: null });
        return ok({ results: plan.roster });
      }
      if (body.category === 'awarding_agency') return ok({ results: plan.department ?? [{ name: 'Department of Agriculture', amount: 5e6 }] });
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
    body: JSON.stringify({ email: 'anon@example.com', naicsCode: '484230', businessType: 'Small Business', veteranStatus: 'Not Applicable', ...extra }),
  }));
  return res.json();
};

const EMPTY_OK = { success: true, agencies: [], upstream_failed: false, totalSpending: 0 };

describe('target-market-research — an empty set-aside sample is not an empty market', () => {
  beforeEach(() => {
    sb.calls.length = 0;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('primary empty + unrestricted has buyers → rows come from the roster, never confirmed-empty', async () => {
    stubUpstreams({
      primary: EMPTY_OK,
      unrestricted: { success: true, agencies: [{ name: 'Forest Service', subAgency: 'Forest Service', parentAgency: 'Department of Agriculture', officeId: 'fs', setAsideSpending: 0, totalSpending: 4e6 }], upstream_failed: false, totalSpending: 4e6 },
      roster: [{ name: 'Forest Service', amount: 4e6 }],
    });
    const json = await call();
    expect(json.empty_confirmed).not.toBe(true);
    expect(json.success).toBe(true);
    expect(json.agencies.map((a: { name: string }) => a.name)).toContain('Forest Service');
  });

  it('primary empty + unrestricted has buyers + roster unknown → unknown, not 0', async () => {
    stubUpstreams({
      primary: EMPTY_OK,
      unrestricted: { success: true, agencies: [{ name: 'Forest Service' }], upstream_failed: false },
      roster: 'fail',
    });
    const json = await call();
    expect(json.empty_confirmed).toBe(false);
    expect(json.total_count).toBeNull();
  });

  it('every source answered and empty → confirmed empty (a real 0)', async () => {
    stubUpstreams({ primary: EMPTY_OK, unrestricted: EMPTY_OK, roster: [], department: [] });
    const json = await call();
    expect(json.empty_confirmed).toBe(true);
    expect(json.total_count).toBe(0);
  });

  it('department aggregate reports spend, everything else empty → not confirmed', async () => {
    stubUpstreams({ primary: EMPTY_OK, unrestricted: EMPTY_OK, roster: [], department: [{ name: 'Department of Agriculture', amount: 5e6 }] });
    const json = await call();
    expect(json.empty_confirmed).toBe(false);
    expect(json.total_count).toBeNull();
  });

  it('a 200 roster response without a results array is not a confirmed-empty roster', async () => {
    stubUpstreams({ primary: EMPTY_OK, unrestricted: EMPTY_OK, roster: 'malformed', department: [] });
    const json = await call();
    expect(json.empty_confirmed).toBe(false);
    expect(json.total_count).toBeNull();
  });

  // Measured USAspending shapes (2026-12-05): DoD components carry the parent fields.
  const ARMY = { name: 'Department of the Army', code: 'USA', agency_abbreviation: 'DOD', agency_name: 'Department of Defense', agency_slug: 'department-of-defense', amount: 113e6 };
  const TRANSCOM = { name: 'USTRANSCOM', code: null, agency_abbreviation: 'DOD', agency_name: 'Department of Defense', agency_slug: 'department-of-defense', amount: 55e6 };
  const DOD_DEPT = { name: 'Department of Defense', code: 'DOD', agency_slug: 'department-of-defense', amount: 177e6 };

  it('Exclude DoD + a DoD-only market: no DoD rows come back from the roster, and the non-DoD evidence decides', async () => {
    // find-agencies already removed DoD from both samples, so they answer empty.
    stubUpstreams({ primary: EMPTY_OK, unrestricted: EMPTY_OK, roster: [ARMY, TRANSCOM], department: [DOD_DEPT] });
    const json = await call({ excludeDOD: true });
    expect(json.agencies).toEqual([]);
    // Every non-DoD source answered and is empty: an honest, confirmed empty for the selected market.
    expect(json.empty_confirmed).toBe(true);
    expect(json.total_count).toBe(0);
  });

  it('Exclude DoD + a mixed roster: the civilian buyer stays, the DoD buyers do not', async () => {
    stubUpstreams({
      primary: EMPTY_OK,
      unrestricted: EMPTY_OK,
      roster: [ARMY, TRANSCOM, { name: 'Forest Service', agency_abbreviation: 'USDA', agency_slug: 'department-of-agriculture', amount: 4e6 }],
      department: [DOD_DEPT, { name: 'Department of Agriculture', code: 'USDA', agency_slug: 'department-of-agriculture', amount: 4e6 }],
    });
    const json = await call({ excludeDOD: true });
    const names = json.agencies.map((a: { name: string }) => a.name);
    expect(names).toContain('Forest Service');
    expect(names).not.toContain('Department of the Army');
    expect(names).not.toContain('USTRANSCOM');
  });

  it('without Exclude DoD the DoD roster rows are kept', async () => {
    stubUpstreams({ primary: EMPTY_OK, unrestricted: EMPTY_OK, roster: [ARMY], department: [DOD_DEPT] });
    const json = await call();
    expect(json.agencies.map((a: { name: string }) => a.name)).toContain('Department of the Army');
  });

  const BUYERS = {
    primary: EMPTY_OK,
    unrestricted: EMPTY_OK,
    roster: [{ name: 'Forest Service', agency_abbreviation: 'USDA', agency_slug: 'department-of-agriculture', amount: 4e6 }],
  };

  it('Exclude DoD is part of the cache key (an Exclude-DoD search never serves the unrestricted one)', async () => {
    stubUpstreams(BUYERS);
    await call();
    const plain = cacheKeysRead();
    sb.calls.length = 0;
    await call({ excludeDOD: true });
    const xdod = cacheKeysRead();
    expect(plain.length).toBeGreaterThan(0);
    expect(xdod.length).toBeGreaterThan(0);
    expect(xdod[0]).not.toBe(plain[0]);
    expect(xdod[0]).toContain('|xdod');
    expect(plain[0]).toMatch(/\|sv13$/);
  });

  it('a healthy result is cached (control for the next case)', async () => {
    stubUpstreams(BUYERS);
    const json = await call();
    expect(json.success).toBe(true);
    expect(cacheWrites()).toHaveLength(1);
  });

  it('category-only rows built after a sample reported upstream_failed are served live but NOT cached', async () => {
    stubUpstreams({ ...BUYERS, primary: { success: true, agencies: [], upstream_failed: true } });
    const json = await call();
    expect(json.success).toBe(true);
    expect(json.agencies.map((a: { name: string }) => a.name)).toContain('Forest Service');
    expect(cacheWrites()).toHaveLength(0);

    sb.calls.length = 0;
    stubUpstreams({ ...BUYERS, unrestricted: { success: true, agencies: [], upstream_failed: true } });
    await call();
    expect(cacheWrites()).toHaveLength(0);

    // Unrestricted call failed outright (e.g. 504 → success:false, no upstream_failed flag).
    sb.calls.length = 0;
    stubUpstreams({ ...BUYERS, primary: { success: true, agencies: [], upstream_failed: false }, unrestricted: { success: false, error: 'HTTP 504' } });
    await call();
    expect(cacheWrites()).toHaveLength(0);
  });
});
