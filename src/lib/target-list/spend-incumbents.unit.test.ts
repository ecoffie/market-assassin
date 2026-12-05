/**
 * Saved Total spend + Incumbents on a target (2026-12-05). The saved total is the row's OWN total or
 * NULL: never metric_top_total (the sub-agency/department total on office rows), never a set-aside
 * floor, never 0-for-unknown. Incumbents are validated, deduped, scoped and capped at 10.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  parseTargetSpendFields, targetSnapshotFromRow, isMissingSpendColumnError, insertTargetRow,
  MAX_TARGET_INCUMBENTS,
} from './spend-incumbents';

const WINDOW = 'FY2023–2025 (3 fiscal years)';

describe('targetSnapshotFromRow — what a TMR row may save', () => {
  // An Army office row as TMR returns it: metric_top_total is the whole sub-agency category total.
  const armyOffice = {
    contractingOffice: 'W912PL ENDIST LOS ANGELES',
    subAgency: 'Department of the Army',
    parentAgency: 'Department of Defense',
    totalSpending: 41_800_000,
    metric_top_total: 22_500_000_000,
    totalSpendingBasis: 'office_own' as const,
    totalSpendingWindow: WINDOW,
    topPrimes: [{ name: 'Fluor Corp' }, { name: 'Bechtel' }],
    topPrimesScope: { level: 'sub_agency' as const, name: 'Department of the Army' },
  };

  it('saves the office’s own totalSpending, NOT the department-level metric_top_total', () => {
    const s = targetSnapshotFromRow(armyOffice);
    expect(s.total_spending).toBe(41_800_000);
    expect(s.total_spending).not.toBe(armyOffice.metric_top_total);
    expect(s.total_spending_window).toBe(WINDOW);
  });

  it('a set-aside floor (office missing from the unfiltered pass) saves NULL, not the floor', () => {
    const s = targetSnapshotFromRow({ ...armyOffice, totalSpendingBasis: 'office_set_aside_floor' });
    expect(s.total_spending).toBeNull();
    expect(s.total_spending_window).toBeNull();
  });

  it('a row with no basis (TMR cached before the basis existed) saves NULL', () => {
    const legacy = { ...armyOffice, totalSpendingBasis: undefined };
    expect(targetSnapshotFromRow(legacy).total_spending).toBeNull();
  });

  it('a sampled rollup saves NULL; an authoritative category rollup saves its total', () => {
    expect(targetSnapshotFromRow({ ...armyOffice, totalSpendingBasis: 'agency_sampled' }).total_spending).toBeNull();
    expect(targetSnapshotFromRow({ ...armyOffice, totalSpendingBasis: 'agency_category' }).total_spending).toBe(41_800_000);
  });

  it('a 0 total is unknown, not $0; a total without a window is dropped', () => {
    expect(targetSnapshotFromRow({ ...armyOffice, totalSpending: 0 }).total_spending).toBeNull();
    const noWindow = targetSnapshotFromRow({ ...armyOffice, totalSpendingWindow: null });
    expect(noWindow.total_spending).toBeNull();
    expect(noWindow.total_spending_window).toBeNull();
  });

  it('incumbents carry the scope they were matched at; none → NULL', () => {
    expect(targetSnapshotFromRow(armyOffice).incumbents).toEqual([
      { name: 'Fluor Corp', scope: 'sub_agency', scope_name: 'Department of the Army' },
      { name: 'Bechtel', scope: 'sub_agency', scope_name: 'Department of the Army' },
    ]);
    expect(targetSnapshotFromRow({ ...armyOffice, topPrimes: [] }).incumbents).toBeNull();
  });
});

describe('parseTargetSpendFields — server validation', () => {
  it('null / absent stays null (never 0)', () => {
    expect(parseTargetSpendFields({})).toEqual({ total_spending: null, total_spending_window: null, incumbents: null });
    expect(parseTargetSpendFields({ total_spending: null, total_spending_window: WINDOW, incumbents: null }))
      .toEqual({ total_spending: null, total_spending_window: null, incumbents: null });
    expect(parseTargetSpendFields({ total_spending: 'abc', total_spending_window: WINDOW }).total_spending).toBeNull();
    expect(parseTargetSpendFields({ total_spending: 0, total_spending_window: WINDOW }).total_spending).toBeNull();
  });

  it('a numeric (or numeric string) total with a window is kept', () => {
    expect(parseTargetSpendFields({ total_spending: '1250000', total_spending_window: WINDOW }))
      .toMatchObject({ total_spending: 1_250_000, total_spending_window: WINDOW });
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
    expect(isMissingSpendColumnError({ code: 'PGRST204', message: "Could not find the 'incumbents' column of 'user_target_list' in the schema cache" })).toBe(true);
    expect(isMissingSpendColumnError({ code: '23505', message: 'duplicate key' })).toBe(false);
    expect(isMissingSpendColumnError({ code: '42703', message: 'column "foo" does not exist' })).toBe(false);
  });

  it('retries once without the three columns and warns', async () => {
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
    const r = await insertTargetRow(supabase, { office_name: 'X', total_spending: 5, total_spending_window: WINDOW, incumbents: null }, '[t]');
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
