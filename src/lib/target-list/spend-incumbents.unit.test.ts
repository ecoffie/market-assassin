/**
 * Shared helpers for saved Total spend + Incumbents (2026-12-05): the server-derived spend scope and the
 * pre-migration insert fallback. The values themselves are covered by target-snapshot.unit.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  isMissingSpendColumnError, insertTargetRow, buildSpendScope,
  rollupTrackingName, lookupNameFromTrackingName, rowTrackingName, trackedTargetId,
} from './spend-incumbents';

const WINDOW = 'FY2023–2025 (3 fiscal years)';

describe('buildSpendScope: server-derived, from the resolved market filter', () => {
  it('a NAICS search (no market filter) is labelled by its codes', () => {
    expect(buildSpendScope({ marketFilter: null, naics: '484230' })).toEqual({ kind: 'naics', label: 'NAICS 484230' });
  });
  it('describes the predicates the category query applies, never the ranking label', () => {
    expect(buildSpendScope({ marketFilter: { mode: 'keyword', rankingLabel: 'IGNORED', keywords: ['trucking'] }, naics: '484110, 484121' }))
      .toEqual({ kind: 'keyword', label: 'keyword "trucking"' });
    expect(buildSpendScope({ marketFilter: { mode: 'psc', rankingLabel: 'IGNORED', psc_codes: ['1385'] }, naics: '', sourceTerm: 'x' }))
      .toEqual({ kind: 'psc', label: 'PSC 1385' });
    expect(buildSpendScope({ marketFilter: { mode: 'keyword', rankingLabel: 'IGNORED', keywords: ['hvac', 'heating', 'air conditioning'] }, naics: '' })!.label)
      .toBe('keywords "hvac" / "heating" / "air conditioning"');
    expect(buildSpendScope({ marketFilter: { mode: 'keyword_naics', rankingLabel: 'IGNORED', keywords: ['roofing'], naics_codes: ['238160'] }, naics: '' })!.label)
      .toBe('keyword "roofing" in NAICS 238160');
  });
  it('a pinned term-of-art PSC (no keyword predicate) says so: PSC codes "from term", not a keyword', () => {
    const scope = buildSpendScope({
      marketFilter: { mode: 'keyword_psc', rankingLabel: 'keyword "EOD" + PSC 1385/1386 (term of art)', psc_codes: ['1385', '1386'] },
      naics: '', sourceTerm: 'EOD',
    });
    expect(scope).toEqual({ kind: 'keyword_psc', label: 'PSC 1385, 1386 (from term "EOD")' });
  });
  it('a long keyword list names the first term and counts the rest', () => {
    const kws = Array.from({ length: 12 }, (_, i) => `synonym number ${i}`);
    expect(buildSpendScope({ marketFilter: { mode: 'keyword', rankingLabel: 'x', keywords: kws }, naics: '' })!.label)
      .toBe('keyword "synonym number 0" + 11 more search terms');
  });
  it('the NAICS label uses the codes the category query parses (commas, semicolons, spaces; invalid dropped)', () => {
    expect(buildSpendScope({ marketFilter: null, naics: '541512; 541611  bad 5413,' })!.label).toBe('NAICS 541512, 541611, 5413');
    expect(buildSpendScope({ marketFilter: null, naics: '541' })!.label).toBe('NAICS 541');
    expect(buildSpendScope({ marketFilter: null, naics: 'abc, 1' })).toBeNull();
  });
  it('states and Exclude-DoD narrow the label', () => {
    expect(buildSpendScope({ marketFilter: null, naics: '561720', states: ['FL', 'GA'], excludeDOD: true })!.label)
      .toBe('NAICS 561720 · in FL, GA · excluding DoD');
  });
  it('no codes, or a label over 120 chars → null (never a truncated scope)', () => {
    expect(buildSpendScope({ marketFilter: null, naics: '' })).toBeNull();
    const many = Array.from({ length: 30 }, (_, i) => String(541000 + i)).join(', ');
    expect(buildSpendScope({ marketFilter: null, naics: many })).toBeNull();
  });
});

describe('missing-column fallback', () => {
  it('recognises Postgres 42703 and PostgREST PGRST204 naming a new column only', () => {
    expect(isMissingSpendColumnError({ code: '42703', message: 'column "total_spending" of relation "user_target_list" does not exist' })).toBe(true);
    expect(isMissingSpendColumnError({ code: 'PGRST204', message: "Could not find the 'total_spending_scope' column of 'user_target_list' in the schema cache" })).toBe(true);
    expect(isMissingSpendColumnError({ code: '23505', message: 'duplicate key' })).toBe(false);
    expect(isMissingSpendColumnError({ code: '42703', message: 'column "foo" does not exist' })).toBe(false);
  });

  it('retries once without the four columns and warns', async () => {
    const inserts: Record<string, unknown>[] = [];
    const supabase = {
      from: () => ({
        insert: (p: Record<string, unknown>) => {
          inserts.push(p);
          const missing = 'total_spending' in p;
          return { select: () => ({ single: async () => missing
            ? { data: null, error: { code: 'PGRST204', message: "Could not find the 'total_spending' column of 'user_target_list' in the schema cache" } }
            : { data: { id: 't1', ...p }, error: null } }) };
        },
      }),
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await insertTargetRow(supabase, { office_name: 'X', total_spending: 5, total_spending_window: WINDOW, total_spending_scope: 'NAICS 1', incumbents: null }, '[t]');
    expect(r.error).toBeNull();
    expect(r.droppedSpendColumns).toBe(true);
    expect(inserts).toHaveLength(2);
    expect(inserts[1]).toEqual({ office_name: 'X' });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('does not retry on other errors (e.g. 23505 dedupe)', async () => {
    let calls = 0;
    const supabase = { from: () => ({ insert: () => { calls++; return { select: () => ({ single: async () => ({ data: null, error: { code: '23505', message: 'duplicate key value' } }) }) }; } }) };
    const r = await insertTargetRow(supabase, { office_name: 'X', total_spending: null }, '[t]');
    expect(calls).toBe(1);
    expect(r.error?.code).toBe('23505');
  });
});

describe('stable rollup tracking identity', () => {
  it('a rollup is always "<Agency> (all offices)"; lookups strip the suffix; never double-suffixed', () => {
    expect(rollupTrackingName('Department of Energy')).toBe('Department of Energy (all offices)');
    expect(rollupTrackingName('Department of Energy (all offices)')).toBe('Department of Energy (all offices)');
    expect(lookupNameFromTrackingName('Department of Energy (all offices)')).toBe('Department of Energy');
    expect(lookupNameFromTrackingName('W912PL ENDIST LA')).toBe('W912PL ENDIST LA');
  });
  it('tracked check: the tracking name, plus a legacy bare-name save for a rollup (read-only compat)', () => {
    const rollup = { contractingOffice: 'Department of Energy', name: 'Department of Energy', trackingName: 'Department of Energy (all offices)' };
    expect(rowTrackingName(rollup)).toBe('Department of Energy (all offices)');
    expect(trackedTargetId(rollup, { 'Department of Energy (all offices)': 't1' })).toBe('t1');
    expect(trackedTargetId(rollup, { 'Department of Energy': 'legacy' })).toBe('legacy');
    expect(trackedTargetId(rollup, {})).toBeUndefined();
    const office = { contractingOffice: 'W912PL', name: 'W912PL', trackingName: 'W912PL' };
    expect(trackedTargetId(office, { W912PL: 'o1' })).toBe('o1');
  });
});
