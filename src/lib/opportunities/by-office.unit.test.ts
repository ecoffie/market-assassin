/**
 * Office-anchored open search with civilian office codes (unseen action plans 2026-12-21, AP-U5 / AP-U6):
 * 1240BE, 12363N and 36C262 were dropped as "invalid DoDAACs", so the search ran without the office and nothing in
 * the result said so. Civilian solicitation numbers start with the office code too (36C26227Q0174, 1240BG27Q0004).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const calls = vi.hoisted(() => ({ or: [] as string[], ilike: [] as Array<[string, string]> }));
const dodaacsFor = vi.hoisted(() => vi.fn(async (): Promise<string[]> => []));

vi.mock('@/lib/gov-contacts/dodaac-directory', () => ({ dodaacCodesForAgency: dodaacsFor }));
vi.mock('@supabase/supabase-js', () => {
  const q: Record<string, unknown> = {};
  const chain = () => q;
  Object.assign(q, {
    select: chain, eq: chain, gt: chain, like: chain, order: chain, limit: chain,
    or: (expr: string) => { calls.or.push(expr); return q; },
    ilike: (col: string, v: string) => { calls.ilike.push([col, v]); return q; },
    then: (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null, count: 0 }),
  });
  return { createClient: () => ({ from: () => q }) };
});

import { searchOppsByOffice, isOfficeCode } from './by-office';
import { searchAgencyOppsByOffice } from '@/mcp/tools/agency-opps-by-office';

const ENV = { NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY };
beforeEach(() => {
  calls.or.length = 0;
  calls.ilike.length = 0;
  dodaacsFor.mockReset();
  dodaacsFor.mockResolvedValue([]);
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://db.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
});
afterEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = ENV.NEXT_PUBLIC_SUPABASE_URL;
  process.env.SUPABASE_SERVICE_ROLE_KEY = ENV.SUPABASE_SERVICE_ROLE_KEY;
});

describe('office codes', () => {
  it('DoD DoDAACs and civilian office codes both count; words and numbers do not', () => {
    for (const c of ['W912PL', '36C262', '1240BE', '12363N', '75N980', '47PB52', 'fa8501']) expect(isOfficeCode(c)).toBe(true);
    for (const c of ['Oklahoma', '123456', 'VA', '36C2622', '', null]) expect(isOfficeCode(c)).toBe(false);
  });

  it('a civilian office code anchors the search on that office (AP-U6: 36C262)', async () => {
    const r = await searchOppsByOffice({ dodaac: '36c262' });
    expect(r.anchor).toBe('dodaac');
    expect(r.dodaacs).toEqual(['36C262']);
    expect(calls.or).toEqual(['solicitation_number.ilike.36C262%']);
    expect(r.ignored_dodaac).toBeUndefined();
  });

  it('an unusable code is reported and no longer blocks the agency name', async () => {
    dodaacsFor.mockResolvedValue(['W912PL']);
    const r = await searchOppsByOffice({ dodaac: 'Forest Service', agency: 'USACE' });
    expect(r.ignored_dodaac).toBe('Forest Service');
    expect(r.anchor).toBe('dodaac');
    expect(r.dodaacs).toEqual(['W912PL']);
  });

  it('the MCP result says the code was not applied, so an empty result is not read as "nothing open at that office"', async () => {
    const r = await searchAgencyOppsByOffice({ dodaac: '1240-BE', agency: 'Forest Service' });
    expect(r._meta.ignored_dodaac?.value).toBe('1240-BE');
    expect(r._meta.ignored_dodaac?.note).toMatch(/not applied.*does not mean that office has nothing open/);
    expect(r._meta.anchor).toBe('department');
  });
});
