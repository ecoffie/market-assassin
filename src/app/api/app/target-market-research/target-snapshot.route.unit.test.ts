/**
 * TMR issues a signed target_snapshot per row at RESPONSE time (2026-12-05). A cache hit signs with the
 * scope STORED with the cached totals (never the newly resolved one); an entry without a stored scope
 * yields no saved total. Snapshots are never written into the cache. Anonymous callers get none.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const sb = vi.hoisted(() => ({ calls: [] as Array<[string, unknown[]]>, cacheRow: null as unknown }));
vi.mock('@supabase/supabase-js', () => {
  const result = { data: [], error: null, count: 0 };
  const make = (name: string): unknown => new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === 'then') return (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
      if (prop === 'maybeSingle' || prop === 'single') return async () => ({ data: sb.cacheRow, error: null });
      return make(String(prop));
    },
    apply(_t, _this, args) { sb.calls.push([name, args]); return make(name); },
  });
  return { createClient: () => make('client') };
});
const auth = vi.hoisted(() => ({ verified: true }));
vi.mock('@/lib/api-auth', () => ({
  verifyClaimedIdentity: vi.fn(async () => (auth.verified ? { status: 'verified', email: 'pro@example.com' } : { status: 'anonymous' })),
  verifyMIAccess: vi.fn(async () => ({ tier: 'pro', isStaff: false })),
  identityFailureResponse: vi.fn(),
}));

import { POST } from './route';

const WINDOW = 'FY2023–2025 (3 fiscal years)';
const decode = (t: string) => JSON.parse(Buffer.from(t.split('.')[0], 'base64url').toString('utf8'));
const cachedRow = {
  id: 'cat:VETERANS HEALTH ADMINISTRATION', name: 'Veterans Health Administration',
  contractingOffice: 'Veterans Health Administration', subAgency: 'Veterans Health Administration', parentAgency: '',
  officeId: '', location: '', setAsideSpending: null, totalSpending: 9_000_000, savedTotalSpending: 9_000_000,
  totalSpendingBasis: 'agency_category', totalSpendingWindow: WINDOW,
  topPrimes: [{ name: 'SAIC', matched_level: 'sub_agency', matched_name: 'Veterans Health Administration' }],
};
const call = async (extra: Record<string, unknown> = {}) => (await POST(new NextRequest('https://getmindy.ai/api/app/target-market-research', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'pro@example.com', naicsCode: '484230', businessType: '', veteranStatus: 'Not Applicable', ...extra }),
}))).json();

/** Fresh-compute upstreams: find-agencies returns `agencies`; the sub-agency roster returns `roster`. */
function stubFresh(
  agencies: Array<Record<string, unknown>>,
  roster: Array<{ name: string; amount: number }>,
  department: Array<{ name: string; amount: number }> = [{ name: 'Department of Veterans Affairs', amount: 9e6 }],
) {
  const catBodies: Array<Record<string, unknown>> = [];
  const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const body = JSON.parse(String(init?.body || '{}'));
    if (u.includes('/api/usaspending/find-agencies')) return ok({ success: true, agencies, upstream_failed: false, totalSpending: 0 });
    if (u.includes('spending_by_category')) {
      catBodies.push(body);
      if (body.category === 'awarding_subagency') return ok({ results: roster });
      if (body.category === 'awarding_agency') return ok({ results: department });
      return ok({ results: [] });
    }
    if (u.includes('spending_by_award_count')) return ok({ results: { contracts: 3 } });
    return ok({ results: [] });
  }));
  return catBodies;
}

beforeEach(() => {
  sb.calls.length = 0; sb.cacheRow = null; auth.verified = true;
  vi.stubEnv('TWO_FACTOR_SECRET', 'test-secret');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('TMR target_snapshot on cache hits', () => {
  it('signs with the STORED scope, not the newly resolved one', async () => {
    sb.cacheRow = { generated_at: new Date().toISOString(), agencies: [cachedRow], total_spending: 9e6,
      source_versions: { spend_scope: { kind: 'naics', label: 'NAICS 621111' } } };
    const json = await call();
    expect(json.cached).toBe(true);
    const p = decode(json.agencies[0].target_snapshot);
    expect(p).toMatchObject({ email: 'pro@example.com', total_spending: 9_000_000, total_spending_window: WINDOW, total_spending_scope: 'NAICS 621111' });
    expect(json.spend_scope).toEqual({ kind: 'naics', label: 'NAICS 621111' });
  });

  it('an entry without a stored scope → snapshot total is NULL', async () => {
    sb.cacheRow = { generated_at: new Date().toISOString(), agencies: [cachedRow], total_spending: 9e6, source_versions: {} };
    const p = decode((await call()).agencies[0].target_snapshot);
    expect([p.total_spending, p.total_spending_window, p.total_spending_scope]).toEqual([null, null, null]);
    expect(p.incumbents).toHaveLength(1); // incumbents still travel; they carry their own match label
  });

  it('an anonymous caller gets no snapshot', async () => {
    auth.verified = false;
    sb.cacheRow = { generated_at: new Date().toISOString(), agencies: [cachedRow], total_spending: 9e6,
      source_versions: { spend_scope: { kind: 'naics', label: 'NAICS 621111' } } };
    expect((await call()).agencies[0].target_snapshot).toBeNull();
  });
});

describe('TMR target_snapshot on a fresh compute', () => {
  it('stores the scope in the cache entry and never stores a snapshot', async () => {
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      const body = JSON.parse(String(init?.body || '{}'));
      if (u.includes('/api/usaspending/find-agencies')) return ok({ success: true, agencies: [], upstream_failed: false, totalSpending: 0 });
      if (u.includes('spending_by_category')) {
        if (body.category === 'awarding_subagency') return ok({ results: [{ name: 'Veterans Health Administration', amount: 9e6 }] });
        if (body.category === 'awarding_agency') return ok({ results: [{ name: 'Department of Veterans Affairs', amount: 9e6 }] });
        return ok({ results: [] });
      }
      if (u.includes('spending_by_award_count')) return ok({ results: { contracts: 3 } });
      return ok({ results: [] });
    }));
    const json = await call();
    expect(json.cached).toBe(false);
    const row = json.agencies.find((a: { name: string }) => a.name === 'Veterans Health Administration');
    expect(row).toBeTruthy();
    expect(decode(row.target_snapshot)).toMatchObject({ total_spending: 9e6, total_spending_scope: 'NAICS 484230', basis: 'agency_category' });
    const write = sb.calls.find(([n, a]) => n === 'upsert' && (a[0] as { agencies?: unknown })?.agencies !== undefined);
    expect(write).toBeTruthy();
    const payload = write![1][0] as { agencies: Array<Record<string, unknown>>; source_versions: Record<string, unknown> };
    expect(payload.source_versions.spend_scope).toEqual({ kind: 'naics', label: 'NAICS 484230' });
    expect(payload.agencies.every((a) => !('target_snapshot' in a))).toBe(true);
  });
});

describe('TMR basis and scope provenance (Codex round 3)', () => {
  it('a row find-agencies flagged hasSpecificOffice is office_sampled even when its label equals its parent', async () => {
    stubFresh([{
      id: 'vaoffice', name: 'Department of Veterans Affairs', contractingOffice: 'Department of Veterans Affairs',
      subAgency: 'Department of Veterans Affairs', parentAgency: 'Department of Veterans Affairs',
      officeId: 'VA-OFF', hasSpecificOffice: true, setAsideSpending: 1e6, totalSpending: 2e6, contractCount: 4,
    }], [{ name: 'Department of Veterans Affairs', amount: 9e6 }]);
    const json = await call();
    const row = json.agencies.find((a: { officeId: string }) => a.officeId === 'VA-OFF');
    expect(row).toBeTruthy();
    expect(row.totalSpendingBasis).toBe('office_sampled');
    expect(decode(row.target_snapshot).total_spending).toBeNull();
    // The flagged office does not stand in for its agency: the separate category rollup row exists
    // and carries the authoritative total.
    const rollup = json.agencies.find((a: { id: string }) => String(a.id).startsWith('cat:'));
    expect(rollup).toBeTruthy();
    expect(rollup.name).toBe('Department of Veterans Affairs');
    expect(rollup.totalSpendingBasis).toBe('agency_category');
    // Bare tracking identity, as on origin/main (known limit: a same-named office and rollup share it).
    expect(rollup.contractingOffice).toBe('Department of Veterans Affairs');
    expect(rollup.trackingName).toBeUndefined();
    // The UI may promise "saved if you track it" only for the rollup, whose snapshot carries the total.
    expect(rollup.snapshot_has_total).toBe(true);
    expect(row.snapshot_has_total).toBe(false);
    expect(rollup.spend_scope_label).toBe('NAICS 484230');
    expect(decode(rollup.target_snapshot)).toMatchObject({ total_spending: 9e6, total_spending_scope: 'NAICS 484230' });
  });

  it('the spend_scope states are the states the category query actually used', async () => {
    const catBodies = stubFresh([], [{ name: 'Veterans Health Administration', amount: 9e6 }]);
    const json = await call({ locationStates: ['ga', 'FL', 'Florida'] });
    expect(json.spend_scope).toEqual({ kind: 'naics', label: 'NAICS 484230 · in FL, GA' });
    const sub = catBodies.find((b) => b.category === 'awarding_subagency') as { filters: { place_of_performance_locations?: Array<{ state: string }> } };
    expect(sub.filters.place_of_performance_locations?.map((l) => l.state)).toEqual(['FL', 'GA']);
    const row = json.agencies.find((a: { name: string }) => a.name === 'Veterans Health Administration');
    expect(decode(row.target_snapshot).total_spending_scope).toBe('NAICS 484230 · in FL, GA');
  });
});

describe('saved totals read only the row’s own tier (Codex round 4)', () => {
  // "Department of Energy" (awarding_agency) and "Energy" (awarding_subagency) share the key ENERGY.
  const subRow = {
    id: 'energy-sub', name: 'Energy', contractingOffice: 'Energy', subAgency: 'Energy', parentAgency: 'Department of Energy',
    officeId: 'EN', setAsideSpending: 1e6, totalSpending: 2e6, contractCount: 3,
  };
  const DEPT = [{ name: 'Department of Energy', amount: 50e6 }];

  it('a sub-agency rollup saves the sub-agency amount, never its department’s', async () => {
    stubFresh([subRow], [{ name: 'Energy', amount: 2e6, agency_name: 'Department of Energy' } as never], DEPT);
    const json = await call();
    const row = json.agencies.find((a: { id: string }) => a.id === 'energy-sub');
    expect(row.totalSpendingBasis).toBe('agency_category');
    const p = decode(row.target_snapshot);
    expect(p.total_spending).toBe(2e6);
    expect(p.total_spending).not.toBe(50e6);
    // The row carries the tier amount the drawer/modal display; the row key is the bare identity.
    expect(row.savedTotalSpending).toBe(2e6);
    expect(JSON.parse(p.rowKey)[0]).toBe('ENERGY');
  });

  it('no sub-agency tier entry → NULL, even though the department shares the key', async () => {
    stubFresh([subRow], [], DEPT);
    const json = await call();
    const row = json.agencies.find((a: { id: string }) => a.id === 'energy-sub');
    expect(row.totalSpendingBasis).toBe('agency_sampled');
    expect(decode(row.target_snapshot).total_spending).toBeNull();
  });

  it('a department rollup reads the awarding_agency tier only', async () => {
    stubFresh([{ ...subRow, id: 'energy-dept', name: 'Department of Energy', contractingOffice: 'Department of Energy', subAgency: 'Department of Energy' }],
      [{ name: 'Energy', amount: 2e6 }], DEPT);
    const json = await call();
    const row = json.agencies.find((a: { id: string }) => a.id === 'energy-dept');
    expect(decode(row.target_snapshot).total_spending).toBe(50e6);
  });
});

describe('tier entries are keyed on identity, not the display name alone (Codex round 6)', () => {
  const subRow = {
    id: 'energy-sub', name: 'Energy', contractingOffice: 'Energy', subAgency: 'Energy', parentAgency: 'Department of Energy',
    officeId: 'EN', setAsideSpending: 1e6, totalSpending: 2e6, contractCount: 3,
  };
  it('two same-named buyers with different parents/codes → ambiguous → NULL saved total', async () => {
    stubFresh([subRow], [
      { name: 'Energy', amount: 2e6, code: 'E1', agency_abbreviation: 'DOE' } as never,
      { name: 'Energy', amount: 7e6, code: 'E2', agency_abbreviation: 'DOI' } as never,
    ], [{ name: 'Department of Energy', amount: 50e6 }]);
    const json = await call();
    const row = json.agencies.find((a: { id: string }) => a.id === 'energy-sub');
    expect(row.savedTotalSpending).toBeNull();
    expect(row.snapshot_has_total).toBe(false);
    expect(decode(row.target_snapshot).total_spending).toBeNull();
  });
  it('the same buyer listed twice with one identity and one amount stays established', async () => {
    stubFresh([subRow], [
      { name: 'Energy', amount: 2e6, code: 'E1', agency_abbreviation: 'DOE' } as never,
      { name: 'Energy', amount: 2e6, code: 'E1', agency_abbreviation: 'DOE' } as never,
    ], [{ name: 'Department of Energy', amount: 50e6 }]);
    const row = (await call()).agencies.find((a: { id: string }) => a.id === 'energy-sub');
    expect(row.savedTotalSpending).toBe(2e6);
  });
});

describe('a lone same-named entry must belong to the row’s parent (Codex round 7)', () => {
  const subRow = {
    id: 'energy-sub', name: 'Energy', contractingOffice: 'Energy', subAgency: 'Energy', parentAgency: 'Department of Energy',
    officeId: 'EN', setAsideSpending: 1e6, totalSpending: 2e6, contractCount: 3,
  };
  const DEPT = [{ name: 'Department of Energy', amount: 50e6 }];
  const savedFor = async (roster: Array<Record<string, unknown>>) => {
    stubFresh([subRow], roster as never, DEPT);
    return (await call()).agencies.find((a: { id: string }) => a.id === 'energy-sub');
  };

  it('a single same-named entry under a DIFFERENT parent → NULL (not this buyer)', async () => {
    const row = await savedFor([{ name: 'Energy', amount: 7e6, agency_name: 'Department of the Interior' }]);
    expect(row.savedTotalSpending).toBeNull();
    expect(row.snapshot_has_total).toBe(false);
  });
  it('parent given only as slug or abbreviation is resolved; a conflicting one → NULL', async () => {
    expect((await savedFor([{ name: 'Energy', amount: 2e6, agency_slug: 'department-of-energy' }])).savedTotalSpending).toBe(2e6);
    expect((await savedFor([{ name: 'Energy', amount: 2e6, agency_abbreviation: 'DOE' }])).savedTotalSpending).toBe(2e6);
    expect((await savedFor([{ name: 'Energy', amount: 2e6, agency_abbreviation: 'DHS' }])).savedTotalSpending).toBeNull();
  });
  it('an entry with no parent field while the row has one → NULL (unsure)', async () => {
    expect((await savedFor([{ name: 'Energy', amount: 2e6 }])).savedTotalSpending).toBeNull();
  });
});
