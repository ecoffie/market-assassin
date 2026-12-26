/** /api/entity-lookup reads `sam_entities` only: rows are dated, a miss is dated, an unreadable table is 503. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const t = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], error: null as { message: string } | null, calls: [] as string[] }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const step = (name: string) => (...a: unknown[]) => { t.calls.push(`${name}:${JSON.stringify(a)}`); return q; };
      const q: Record<string, unknown> = {
        then: (ok: (v: unknown) => unknown) => ok({ data: t.error ? null : t.rows, error: t.error }),
      };
      for (const m of ['select', 'eq', 'or', 'contains', 'ilike', 'filter', 'order', 'limit', 'in', 'abortSignal']) q[m] = step(m);
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}));
vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://db.test');
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test');

import { GET } from './route';

// Dates here are fixed: the clock is frozen so they never age.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:00:00Z') });

const ROW = {
  uei: 'FCJCDUZV7RM3', cage_code: '7JGA3', legal_business_name: 'NORTH STAR GOVERNMENT SERVICES', dba_name: null,
  physical_city: 'SAN DIEGO', physical_state: 'CA', primary_naics: '236220', naics_codes: ['236220', '237110'],
  certifications: ['8(a)'], certification_records: [], registration_status: 'Active', registration_expiry: '2999-01-01',
  synced_at: '2026-12-01T00:00:00Z',
};
const network = vi.fn(async () => { throw new Error('no network on a request'); });
const get = async (qs: string) => {
  const res = await GET(new NextRequest(`http://localhost/api/entity-lookup?${qs}`));
  return { status: res.status, body: await res.json() };
};
beforeEach(() => { t.rows = [ROW]; t.error = null; t.calls = []; network.mockClear(); vi.stubGlobal('fetch', network); });

describe('/api/entity-lookup', () => {
  it('by UEI and by CAGE: the stored row, dated, with no network call', async () => {
    expect((await get('uei=FCJCDUZV7RM3')).body).toMatchObject({ success: true, asOf: '2026-12-01T00:00:00Z', entity: { name: 'NORTH STAR GOVERNMENT SERVICES' } });
    expect((await get('cage=7jga3')).body).toMatchObject({ returned: 1, entities: [{ asOf: '2026-12-01T00:00:00Z', uei: 'FCJCDUZV7RM3' }] });
    expect(t.calls).toContain('eq:["cage_code","7JGA3"]');
    expect(network).not.toHaveBeenCalled();
  });
  it('teaming partners: active registrations only, filtered by the certification asked for', async () => {
    const r = await get('mode=teaming&naics=236220&certs=8a&state=ca');
    expect(r.body).toMatchObject({ success: true, totalPartners: 1 });
    expect(t.calls).toEqual(expect.arrayContaining(['eq:["registration_status","Active"]', 'contains:["naics_codes",["236220"]]', 'contains:["certifications",["8(a)"]]', 'eq:["physical_state","CA"]']));
    expect((await get('mode=teaming&naics=236220&certs=NOPE')).status).toBe(400);
  });
  it('a missing company is "not in the copy", never "not registered"', async () => {
    t.rows = [];
    const miss = await get('uei=ZZZZZZZZZZZ1');
    expect(miss).toMatchObject({ status: 404, body: { resolution: 'not_found' } });
    expect(miss.body.error).toMatch(/Not in the copy of SAM\.gov as of/);
    const verify = await get('mode=verify&uei=ZZZZZZZZZZZ1');
    expect(verify.body).toMatchObject({ isRegistered: null, isActive: null });
    expect(JSON.stringify([miss.body, verify.body])).not.toMatch(/not registered/i);
  });
  it('an unreadable table is 503 in every mode', async () => {
    t.error = { message: 'statement timeout' };
    for (const qs of ['uei=FCJCDUZV7RM3', 'mode=verify&uei=FCJCDUZV7RM3', 'cage=7JGA3', 'name=north%20star', 'mode=teaming&naics=236220']) {
      expect((await get(qs)).status, qs).toBe(503);
    }
  });
});
