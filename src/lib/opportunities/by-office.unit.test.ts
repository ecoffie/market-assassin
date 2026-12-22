/**
 * Office-anchored open search with civilian office codes (unseen action plans 2026-12-21, AP-U5 / AP-U6):
 * 1240BE, 12363N and 36C262 were dropped as "invalid DoDAACs", so the search ran without the office and nothing in
 * the result said so. Civilian solicitation numbers start with the office code too (36C26227Q0174, 1240BG27Q0004).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { annotateResultContract, isVerifiedNone } from '@/lib/mcp/result-contract';
import { classifyBillingOutcome, isBillable } from '@/lib/mcp/credit-integrity';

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
  for (const [k, v] of Object.entries(ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('office codes', () => {
  it('DoD DoDAACs and civilian office codes both count; words and numbers do not', () => {
    for (const c of ['W912PL', '36C262', '1240BE', '12363N', '75N980', '47PB52', 'fa8501']) expect(isOfficeCode(c)).toBe(true);
    for (const c of ['Oklahoma', '123456', 'VA', '36C2622', '', null, 'Oregon', 'Forest', 'NAVSEA', 'REPOST']) expect(isOfficeCode(c)).toBe(false);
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

  const PARAMS = { type: 'object', properties: { agency: { type: 'string' }, dodaac: { type: 'string' } } };

  it.each(['Oregon', 'Forest', 'NAVSEA', 'REPOST'])('a 6-letter word (%s) is reported, not applied as an office', async (word) => {
    dodaacsFor.mockResolvedValue(['W912PL']);
    const r = await searchOppsByOffice({ dodaac: word, agency: 'USACE' });
    expect(r.ignored_dodaac).toBe(word);
    expect(calls.or).toEqual(['solicitation_number.ilike.W912PL%']);
    expect(r.dodaacs).toEqual(['W912PL']);
  });

  it('a dropped code is trimmed in the report', async () => {
    const r = await searchOppsByOffice({ dodaac: '  Oregon  ', agency: 'Forest Service' });
    expect(r.ignored_dodaac).toBe('Oregon');
  });

  it('a dropped code with an empty result is NOT a verified zero (result contract)', async () => {
    const out = annotateResultContract(
      await searchAgencyOppsByOffice({ dodaac: '1240-BE', agency: 'Forest Service' }),
      { dodaac: '1240-BE', agency: 'Forest Service' },
      PARAMS,
    );
    expect(out._meta.ignored_args).toEqual([expect.objectContaining({ arg: 'dodaac', value: '1240-BE', reason: 'invalid_value' })]);
    expect((out._meta as { result_state: string }).result_state).toBe('filter_not_applied');
    expect(isVerifiedNone(out._meta)).toBe(false);
  });

  it('an empty result with a valid office code stays a verified zero', async () => {
    const out = annotateResultContract(await searchAgencyOppsByOffice({ dodaac: '36C262' }), { dodaac: '36C262' }, PARAMS);
    expect((out._meta as { result_state: string }).result_state).toBe('none_found');
    expect(isVerifiedNone(out._meta)).toBe(true);
  });

  it('an invalid code and no agency searches nothing: invalid_dodaac, not billed, not a verified zero', async () => {
    const out = annotateResultContract(await searchAgencyOppsByOffice({ dodaac: 'Oregon' }), { dodaac: 'Oregon' }, PARAMS);
    expect(out._meta.anchor).toBe('none');
    expect(out._meta.validation_error).toBe('invalid_dodaac');
    expect((out._meta as { result_state: string }).result_state).toBe('filter_not_applied');
    expect(isVerifiedNone(out._meta)).toBe(false);
    expect(isBillable(classifyBillingOutcome(out))).toBe(false);
  });

  it('no agency and no code searches nothing: agency_or_dodaac_required, not billed, not a verified zero', async () => {
    const out = annotateResultContract(await searchAgencyOppsByOffice({}), {}, PARAMS);
    expect(out._meta.validation_error).toBe('agency_or_dodaac_required');
    expect(isVerifiedNone(out._meta)).toBe(false);
    expect(isBillable(classifyBillingOutcome(out))).toBe(false);
  });

  it('a search that ran (valid code, or agency fallback) is billed as before', async () => {
    const ran = await searchAgencyOppsByOffice({ dodaac: 'Oregon', agency: 'Forest Service' });
    expect(ran._meta.validation_error).toBeUndefined();
    expect(isBillable(classifyBillingOutcome(ran))).toBe(true);
  });
});
