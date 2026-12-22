/**
 * searchOppsByOffice (MCP search_agency_opps_by_office + chat) — office anchoring must accept
 * BOTH DoD DoDAACs (W912PL) AND civilian 6-char contracting office codes (1240BE, 12363N, 36C262,
 * 6973GH, 70RFP4), normalize full state names ("Oregon" -> "OR"), and reject non-office tokens.
 *
 * Regression cases from Step 44 unseen-12 audit (AP-U5, AP-U6, AP-H7, AP-H9): passing civilian
 * office codes like 1240BE or 36C262 returned anchor="none" and 0 rows because isValidDodaac
 * required a leading letter.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Call = [string, ...unknown[]];
const calls: Call[] = [];
let response: { data: unknown; error: unknown; count: number | null } = { data: [], error: null, count: 0 };

function builder() {
  const b: Record<string, unknown> = {};
  for (const m of ['from', 'select', 'eq', 'gt', 'like', 'ilike', 'or', 'order', 'limit']) {
    b[m] = (...args: unknown[]) => {
      calls.push([m, ...args]);
      return b;
    };
  }
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(response).then(res, rej);
  return b;
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => builder() }));
vi.mock('@/lib/gov-contacts/dodaac-directory', () => ({
  dodaacCodesForAgency: async (agency: string) => {
    if (/veterans/i.test(agency)) return ['36C262', '36C248', 'BAD'];
    if (/usace/i.test(agency)) return ['W912PL', 'junk'];
    return [];
  },
}));

import { searchOppsByOffice } from './by-office';

beforeEach(() => {
  calls.length = 0;
  response = { data: [], error: null, count: 0 };
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://stub.local';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'stub';
});

describe('searchOppsByOffice — civilian & DoD office anchoring + state normalization', () => {
  it.each(['1240BE', '12363N', '36C262', '6973GH', '70RFP4', 'W912PL'])(
    'accepts valid 6-char contracting office code %s and anchors by solicitation prefix',
    async (code) => {
      const r = await searchOppsByOffice({ dodaac: code.toLowerCase() });
      expect(r.anchor).toBe('dodaac');
      expect(r.dodaacs).toEqual([code]);
      expect(calls).toContainEqual(['or', `solicitation_number.ilike.${code}%`]);
    },
  );

  it('keeps civilian agency-name auto-resolution on department fallback (does not blow up .or() with hundreds of civilian codes)', async () => {
    const r = await searchOppsByOffice({ agency: 'VA' });
    expect(r.anchor).toBe('department');
    expect(r.dodaacs).toEqual([]);
    expect(calls).toContainEqual(['ilike', 'department', '%VETERANS AFFAIRS%']);
  });

  it('still resolves DoD agencies to their DoDAAC prefixes', async () => {
    const r = await searchOppsByOffice({ agency: 'USACE' });
    expect(r.anchor).toBe('dodaac');
    expect(r.dodaacs).toEqual(['W912PL']);
    expect(calls).toContainEqual(['or', 'solicitation_number.ilike.W912PL%']);
  });

  it.each(['123456', 'FOREST', 'W912P', 'W-912P', '1240BE1'])(
    'rejects non-office token %s cleanly with anchor="none" and no DB query',
    async (bad) => {
      const r = await searchOppsByOffice({ dodaac: bad });
      expect(r.anchor).toBe('none');
      expect(r.opportunities).toEqual([]);
      expect(calls).toHaveLength(0);
    },
  );

  it('normalizes full state name ("Oregon" -> "OR") and keeps unrecognized state fail-closed', async () => {
    await searchOppsByOffice({ dodaac: '1240BE', state: 'Oregon' });
    expect(calls).toContainEqual(['eq', 'pop_state', 'OR']);

    calls.length = 0;
    await searchOppsByOffice({ dodaac: '1240BE', state: 'Atlantis' });
    expect(calls).toContainEqual(['eq', 'pop_state', 'ATLANTIS']);
  });

  it('returns degraded=true on query error rather than an empty grounded result', async () => {
    response = { data: null, error: { message: 'statement timeout' }, count: null };
    const r = await searchOppsByOffice({ dodaac: '1240BE' });
    expect(r.degraded).toBe(true);
    expect(r.opportunities).toEqual([]);
    expect(r.trace.join(' ')).toContain('statement timeout');
  });
});
