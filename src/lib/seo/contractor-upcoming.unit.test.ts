import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ tables: {} as Record<string, { data: unknown; error: { message: string } | null }>, eq: [] as unknown[][] }));
vi.mock('@supabase/supabase-js', () => {
  const chain = (table: string): unknown => new Proxy({}, {
    get: (_t, k) => {
      if (k === 'then') return (ok: (v: unknown) => void) => ok(db.tables[table]);
      return (...a: unknown[]) => { if (k === 'eq') db.eq.push([table, ...a]); return chain(table); };
    },
  });
  return { createClient: () => ({ from: (t: string) => chain(t) }) };
});

import { getUpcomingWork, isUpcoming, samDepartment, stillOpen } from './contractor-upcoming';

const NOW = new Date('2026-12-24T12:00:00Z');
const PAIR = [{ agency: 'Department of Agriculture', naics: '237310' }];
const notice = (over = {}) => ({ notice_id: 'abcdef0123456789abcdef0123456789', title: 'Repair the access road', description: 'x'.repeat(300), notice_type: 'Solicitation', response_deadline: '2027-01-20T17:00:00Z', active: true, ...over });
const forecast = (over = {}) => ({ id: '776e6fb9-f147-4c2c-9102-a6fc37ea2a31', source_agency: 'USDA', title: 'Repair the pavement', naics_code: '237310', estimated_value_min: 500000, estimated_value_max: 999000, estimated_value_range: null, anticipated_award_date: '2027-03-01', solicitation_date: null, fiscal_year: 'FY2027', anticipated_quarter: null, status: 'forecasted', last_synced_at: '2026-08-01T00:00:00Z', ...over });

beforeEach(() => {
  db.eq = [];
  db.tables = { agency_forecasts: { data: [forecast()], error: null }, sam_opportunities: { data: [notice()], error: null } };
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('samDepartment', () => {
  it.each([
    ['Department of Defense', 'DEPT OF DEFENSE'],
    ['Department of Agriculture', 'AGRICULTURE, DEPARTMENT OF'],
    ['Department of the Treasury', 'TREASURY, DEPARTMENT OF THE'],
    ['General Services Administration', 'GENERAL SERVICES ADMINISTRATION'],
  ])('%s', (a, b) => expect(samDepartment(a)).toBe(b));
});

describe('getUpcomingWork', () => {
  it('links rows of the same agency and NAICS', async () => {
    const w = await getUpcomingWork(PAIR, NOW);
    expect(w?.forecasts[0]).toMatchObject({ href: expect.stringMatching(/^\/forecasts\/.*776e6fb9/), naics: '237310', syncedOn: '2026-08-01' });
    expect(w?.notices[0]).toMatchObject({ href: expect.stringMatching(/^\/opportunity\//), deadline: '2027-01-20' });
    expect(db.eq).toEqual(expect.arrayContaining([['agency_forecasts', 'naics_code', '237310'], ['sam_opportunities', 'naics_code', '237310'], ['sam_opportunities', 'department', 'AGRICULTURE, DEPARTMENT OF']]));
  });
  it('never links a notice whose page would be thin', async () => {
    db.tables.sam_opportunities = { data: [notice({ description: 'short' }), notice({ title: 'x' })], error: null };
    expect((await getUpcomingWork(PAIR, NOW))?.notices).toEqual([]);
  });
  it('a failed read is null, never "none"', async () => {
    db.tables.sam_opportunities = { data: null, error: { message: 'timeout' } };
    expect(await getUpcomingWork(PAIR, NOW)).toBeNull();
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    expect(await getUpcomingWork(PAIR, NOW)).toBeNull();
  });
  it('an agency that publishes no mapped forecasts has none, and is not an error', async () => {
    expect((await getUpcomingWork([{ agency: 'Unmapped Agency', naics: '237310' }], NOW))?.forecasts).toEqual([]);
  });
});

describe('dates', () => {
  it('isUpcoming: award date first, then the fiscal year', () => {
    const f = (d: string | null, fy: string | null) => isUpcoming({ anticipated_award_date: d, fiscal_year: fy }, '2026-12-24');
    expect([f('2026-12-24', null), f('2026-12-23', 'FY2027'), f(null, 'FY2027'), f(null, 'FY2026'), f(null, null)]).toEqual([true, false, true, false, false]);
  });
  it('stillOpen drops stored notices that have closed', () => {
    const n = (deadline: string) => ({ deadline }) as never;
    expect(stillOpen({ forecasts: [], notices: [n('2026-12-23'), n('2026-12-24')] }, '2026-12-24').notices).toHaveLength(1);
  });
});
