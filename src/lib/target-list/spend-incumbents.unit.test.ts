/**
 * Shared helpers for saved Total spend + Incumbents (2026-12-05): the server-derived spend scope and the
 * pre-migration insert fallback. The values themselves are covered by target-snapshot.unit.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import { isMissingSpendColumnError, insertTargetRow, buildSpendScope } from './spend-incumbents';

const WINDOW = 'FY2023–2025 (3 fiscal years)';

describe('buildSpendScope: server-derived, from the resolved market filter', () => {
  it('a NAICS search (no market filter) is labelled by its codes', () => {
    expect(buildSpendScope({ marketFilter: null, naics: '484230' })).toEqual({ kind: 'naics', label: 'NAICS 484230' });
  });
  it('a keyword / PSC search uses the filter’s own label and mode', () => {
    expect(buildSpendScope({ marketFilter: { mode: 'keyword', rankingLabel: 'keyword "trucking"' }, naics: '484110, 484121' }))
      .toEqual({ kind: 'keyword', label: 'keyword "trucking"' });
    expect(buildSpendScope({ marketFilter: { mode: 'psc', rankingLabel: 'PSC 1385' }, naics: '' }))
      .toEqual({ kind: 'psc', label: 'PSC 1385' });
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
