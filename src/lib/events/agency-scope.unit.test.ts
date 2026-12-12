/**
 * Events agency scope. The SAM events read used to OR `%term%` over agency / inferred_office /
 * inferred_subagency, so "VA" matched NAVAL and SAVANNAH offices and "Department of Energy" matched
 * the DLA ENERGY office. The behaviour tests drive the real queryFederalEvents (and the MCP tool
 * search_federal_events) and evaluate the filter it sends against sam_events-shaped rows.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { imatchClause } from '@/lib/discovery/matcher';

const h = vi.hoisted(() => ({ orFilters: [] as string[] }));
vi.mock('@/lib/events/event-currency-live', () => ({ loadHiddenRows: async () => [], loadRetiredSourceNoticeIds: async () => [], notInList: () => null }));
vi.mock('@/lib/events/ai-event-discovery', () => ({ searchEventsViaAI: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const b: Record<string, unknown> = {
        select: () => b, gte: () => b, lte: () => b, order: () => b, limit: () => b, not: () => b, in: () => b,
        eq: () => b, ilike: () => b, is: () => b, neq: () => b, gt: () => b, lt: () => b, maybeSingle: () => b,
        or: (f: string) => { h.orFilters.push(f); return b; },
        then: (resolve: (v: unknown) => void) => resolve({ data: [], count: 0, error: null }),
      };
      return b;
    },
  }),
}));

import { eventAgencyOrClause, resolveEventAgencyScope } from './agency-scope';
import { queryFederalEvents } from './query';
import { searchFederalEvents } from '@/mcp/tools/federal-events';

type Row = { agency: string; inferred_office: string | null; inferred_subagency: string | null };

/** Evaluates the subset of PostgREST filter grammar these clauses use: col.ilike.%x% and col.imatch."re". */
function rowMatches(clause: string, row: Row): boolean {
  const parts = clause.match(/[a-z_]+\.(?:ilike\.[^,]*|imatch\."(?:[^"\\]|\\.)*")/g) ?? [];
  return parts.some((p) => {
    const [col, op] = p.split('.', 2);
    const value = String((row as Record<string, unknown>)[col] ?? '');
    const arg = p.slice(col.length + op.length + 2);
    if (op === 'ilike') {
      const re = new RegExp(`^${arg.split('%').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
      return re.test(value);
    }
    const pg = arg.slice(1, -1).replace(/\\\\/g, '\\').replace(/\\"/g, '"');
    const js = pg.replace(/\\m/g, '(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])').replace(/\\M/g, '(?<=[A-Za-z0-9_])(?![A-Za-z0-9_])');
    return new RegExp(js, 'i').test(value);
  });
}

const ROWS: Record<string, Row> = {
  va: { agency: 'VETERANS AFFAIRS, DEPARTMENT OF', inferred_office: 'NETWORK CONTRACT OFFICE 8 (36C248)', inferred_subagency: 'VETERANS AFFAIRS, DEPARTMENT OF' },
  naval: { agency: 'DEPT OF DEFENSE', inferred_office: 'NAVAL SURFACE WARFARE CENTER', inferred_subagency: 'DEPT OF THE NAVY' },
  savannah: { agency: 'DEPT OF DEFENSE', inferred_office: 'W072 ENDIST SAVANNAH', inferred_subagency: 'DEPT OF THE ARMY' },
  doe: { agency: 'ENERGY, DEPARTMENT OF', inferred_office: 'OAK RIDGE OFFICE', inferred_subagency: 'ENERGY, DEPARTMENT OF' },
  dlaEnergy: { agency: 'DEPT OF DEFENSE', inferred_office: 'DLA ENERGY', inferred_subagency: 'DEFENSE LOGISTICS AGENCY' },
  airForce: { agency: 'DEPT OF DEFENSE', inferred_office: 'FA8501 AFSC PZIO', inferred_subagency: 'DEPT OF THE AIR FORCE' },
};

/** The agency filter queryFederalEvents sent to sam_events (the first .or that names the agency column). */
async function sentAgencyFilter(agency: string): Promise<string> {
  h.orFilters = [];
  await queryFederalEvents({ agency, monthsAhead: 4, currentYear: 2026 });
  const f = h.orFilters.find((x) => x.startsWith('agency.'));
  if (!f) throw new Error(`no agency filter sent for ${agency}`);
  return f;
}
const matchedRows = (clause: string) => Object.entries(ROWS).filter(([, r]) => rowMatches(clause, r)).map(([k]) => k);

beforeEach(() => { h.orFilters = []; });

describe('queryFederalEvents agency filter (behaviour)', () => {
  it('"VA" returns Veterans Affairs rows, never NAVAL or SAVANNAH offices', async () => {
    expect(matchedRows(await sentAgencyFilter('VA'))).toEqual(['va']);
  });
  it('"Department of Energy" does not pull the DLA ENERGY office', async () => {
    expect(matchedRows(await sentAgencyFilter('Department of Energy'))).toEqual(['doe']);
  });
  it('"Department of Defense" still matches every DoD row (stored as DEPT OF DEFENSE)', async () => {
    expect(matchedRows(await sentAgencyFilter('Department of Defense'))).toEqual(['naval', 'savannah', 'dlaEnergy', 'airForce']);
  });
  it('a sub-agency still searches all three columns ("Air Force" via inferred_subagency)', async () => {
    expect(matchedRows(await sentAgencyFilter('Air Force'))).toEqual(['airForce']);
  });
  it('the MCP tool search_federal_events sends the same scoped filter (one fix, every surface)', async () => {
    h.orFilters = [];
    await searchFederalEvents({ agency: 'VA' });
    const f = h.orFilters.find((x) => x.startsWith('agency.'));
    expect(f).toBeDefined();
    expect(matchedRows(f!)).toEqual(['va']);
  });
});

describe('resolveEventAgencyScope / eventAgencyOrClause', () => {
  it('resolves an abbreviation through the alias table to a department', () => {
    expect(resolveEventAgencyScope('VA')).toEqual({ key: 'VETERANS AFFAIRS', departmentOnly: true });
    expect(eventAgencyOrClause(resolveEventAgencyScope('VA'))).toBe(imatchClause('agency', '\\mVETERANS AFFAIRS\\M'));
  });
  it('a department request uses the department column only', () => {
    const clause = eventAgencyOrClause(resolveEventAgencyScope('Department of Energy'));
    expect(clause).not.toMatch(/inferred_office|inferred_subagency/);
  });
  it('a sub-agency uses all three columns on word boundaries', () => {
    const clause = eventAgencyOrClause(resolveEventAgencyScope('Navy'));
    expect(clause).toContain(imatchClause('inferred_office', '\\mNAVY\\M'));
    expect(clause).toContain(imatchClause('inferred_subagency', '\\mNAVY\\M'));
  });
  it('strips PostgREST/regex metacharacters from the key', () => {
    expect(resolveEventAgencyScope('A%B_C,"D)').key).toMatch(/^[A-Z0-9& ]+$/);
  });
  it('empty input gives no scope', () => {
    expect(resolveEventAgencyScope('   ')).toEqual({ key: '', departmentOnly: false });
    expect(eventAgencyOrClause(resolveEventAgencyScope(''))).toBe('');
  });
});
