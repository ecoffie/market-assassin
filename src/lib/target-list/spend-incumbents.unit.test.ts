/**
 * Saved Total spend + Incumbents on a target (2026-12-05). A total is saved ONLY from an
 * 'agency_category' row (the authoritative spending_by_category rollup), together with its window and
 * the server-derived spend scope. Office rows save NULL, always: their figure is an award sample, and
 * their metric_top_total is the sub-agency/department total. Never 0-for-unknown. Incumbents are
 * validated, deduped, scoped and capped at 10.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  parseTargetSpendFields, targetSnapshotFromRow, isMissingSpendColumnError, insertTargetRow,
  buildSpendScope, MAX_TARGET_INCUMBENTS,
} from './spend-incumbents';

const WINDOW = 'FY2023–2025 (3 fiscal years)';
const SCOPE = { kind: 'naics' as const, label: 'NAICS 237990' };

describe('targetSnapshotFromRow: what a TMR row may save', () => {
  // An Army office row as TMR returns it: metric_top_total is the whole sub-agency category total,
  // totalSpending is the office's find-agencies award SAMPLE.
  const armyOffice = {
    contractingOffice: 'W912PL ENDIST LOS ANGELES',
    subAgency: 'Department of the Army',
    parentAgency: 'Department of Defense',
    totalSpending: 41_800_000,
    metric_top_total: 22_500_000_000,
    totalSpendingBasis: 'office_sampled' as const,
    totalSpendingWindow: WINDOW,
    topPrimes: [{ name: 'Fluor Corp' }, { name: 'Bechtel' }],
    topPrimesScope: { level: 'sub_agency' as const, name: 'Department of the Army' },
  };
  // A rollup row: totalSpending IS the authoritative spending_by_category total.
  const armyRollup = {
    ...armyOffice,
    contractingOffice: 'Department of the Army',
    totalSpending: 22_500_000_000,
    totalSpendingBasis: 'agency_category' as const,
  };

  it('an office row saves NULL: neither its sampled totalSpending nor the department metric_top_total', () => {
    const s = targetSnapshotFromRow(armyOffice, SCOPE);
    expect(s.total_spending).toBeNull();
    expect(s.total_spending_window).toBeNull();
    expect(s.total_spending_scope).toBeNull();
    expect(s.total_spending).not.toBe(armyOffice.metric_top_total);
  });

  it('an agency_category row saves its total with window and scope', () => {
    expect(targetSnapshotFromRow(armyRollup, SCOPE)).toMatchObject({
      total_spending: 22_500_000_000, total_spending_window: WINDOW, total_spending_scope: 'NAICS 237990',
    });
  });

  it('agency_sampled and a row with no basis (pre-basis cache) save NULL', () => {
    expect(targetSnapshotFromRow({ ...armyRollup, totalSpendingBasis: 'agency_sampled' }, SCOPE).total_spending).toBeNull();
    expect(targetSnapshotFromRow({ ...armyRollup, totalSpendingBasis: undefined }, SCOPE).total_spending).toBeNull();
  });

  it('no scope, no window, or a 0 total → nothing saved (never $0)', () => {
    expect(targetSnapshotFromRow(armyRollup).total_spending).toBeNull();
    expect(targetSnapshotFromRow(armyRollup, null).total_spending).toBeNull();
    expect(targetSnapshotFromRow({ ...armyRollup, totalSpendingWindow: null }, SCOPE)).toMatchObject({
      total_spending: null, total_spending_window: null, total_spending_scope: null,
    });
    expect(targetSnapshotFromRow({ ...armyRollup, totalSpending: 0 }, SCOPE).total_spending).toBeNull();
  });

  it('incumbents carry the scope they were matched at; none → NULL', () => {
    expect(targetSnapshotFromRow(armyOffice).incumbents).toEqual([
      { name: 'Fluor Corp', scope: 'sub_agency', scope_name: 'Department of the Army' },
      { name: 'Bechtel', scope: 'sub_agency', scope_name: 'Department of the Army' },
    ]);
    expect(targetSnapshotFromRow({ ...armyOffice, topPrimes: [] }).incumbents).toBeNull();
  });
});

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

describe('parseTargetSpendFields: server validation', () => {
  it('null / absent stays null (never 0)', () => {
    expect(parseTargetSpendFields({})).toEqual({ total_spending: null, total_spending_window: null, total_spending_scope: null, incumbents: null });
    expect(parseTargetSpendFields({ total_spending: 'abc', total_spending_window: WINDOW, total_spending_scope: 'NAICS 1' }).total_spending).toBeNull();
    expect(parseTargetSpendFields({ total_spending: 0, total_spending_window: WINDOW, total_spending_scope: 'NAICS 1' }).total_spending).toBeNull();
  });

  it('keeps a total only with both its window and its scope', () => {
    expect(parseTargetSpendFields({ total_spending: '1250000', total_spending_window: WINDOW, total_spending_scope: 'NAICS 484230' }))
      .toMatchObject({ total_spending: 1_250_000, total_spending_window: WINDOW, total_spending_scope: 'NAICS 484230' });
    expect(parseTargetSpendFields({ total_spending: 1_250_000, total_spending_window: WINDOW }).total_spending).toBeNull();
    expect(parseTargetSpendFields({ total_spending: 1_250_000, total_spending_scope: 'NAICS 484230' }).total_spending).toBeNull();
    expect(parseTargetSpendFields({ total_spending: 1_250_000, total_spending_window: WINDOW, total_spending_scope: 'x'.repeat(121) }).total_spending).toBeNull();
  });

  it('validates, dedupes and caps incumbents', () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ name: `Prime ${i}`, uei: i === 0 ? 'abc123def456' : 'bad', scope: i === 0 ? 'department' : 'nope', scope_name: 'DoD' }));
    const out = parseTargetSpendFields({ incumbents: ['Prime 0', ...many, 42, { name: '  ' }] }).incumbents!;
    expect(out).toHaveLength(MAX_TARGET_INCUMBENTS);
    expect(out[0]).toEqual({ name: 'Prime 0' }); // string form first; the object duplicate is dropped
    expect(out.every((e) => !('uei' in e) || /^[A-Z0-9]{12}$/.test(e.uei!))).toBe(true);
    expect(out.some((e) => (e as { scope?: string }).scope === 'nope')).toBe(false);
    expect(parseTargetSpendFields({ incumbents: 'Fluor' }).incumbents).toBeNull();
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
