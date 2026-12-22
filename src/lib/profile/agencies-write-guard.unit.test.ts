import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  NOT_CONFIRMED_FILTER,
  isConfirmedMissingOnWrite,
  isMissingAgenciesSourceColumn,
  readSettingsWithAgenciesSource,
  writeAutomaticAgencies,
} from './agencies-write-guard';
import { profileTargetAgencies } from './agencies-provenance';

type Row = Record<string, unknown>;
type Err = { code?: string; message: string } | null;

/**
 * One settings row. `columnMissing` = the database has no agencies_source column.
 * `writeError` = what a guarded write returns (e.g. a constraint error that mentions the
 * column). `beforeWrite` simulates a confirmation landing between read and write.
 */
function fakeDb(row: Row | null, opts: { columnMissing?: boolean; readError?: Err; writeError?: Err; beforeWrite?: (r: Row | null) => void } = {}) {
  const state = { row: row ? { ...row } : null as Row | null, writes: [] as Array<{ payload: Row; filtered: boolean }> };
  const missing = { code: '42703', message: 'column user_notification_settings.agencies_source does not exist' };
  const from = () => ({
    select: (cols: string) => ({
      eq: () => ({
        maybeSingle: async () => {
          if (opts.readError && cols.includes('agencies_source')) return { data: null, error: opts.readError };
          if (opts.columnMissing && cols.includes('agencies_source')) return { data: null, error: missing };
          return { data: state.row ? { ...state.row } : null, error: null };
        },
      }),
    }),
    update: (payload: Row) => {
      const run = (filter: string | null) => {
        if (opts.beforeWrite) { const h = opts.beforeWrite; opts.beforeWrite = undefined; h(state.row); }
        if (opts.columnMissing && (filter || 'agencies_source' in payload)) return { error: missing, count: null };
        if (filter && opts.writeError) return { error: opts.writeError, count: null };
        if (!state.row) return { error: null, count: 0 };
        if (filter === NOT_CONFIRMED_FILTER && state.row.agencies_source === 'user_confirmed') return { error: null, count: 0 };
        state.writes.push({ payload, filtered: !!filter });
        state.row = { ...state.row, ...payload };
        return { error: null, count: 1 };
      };
      return {
        eq: () => ({
          or: async (f: string) => run(f),
          then: (res: (v: unknown) => unknown) => Promise.resolve(run(null)).then(res),
        }),
      };
    },
  });
  return { sb: { from } as unknown as SupabaseClient, state };
}

const AUTO = { agencies: ['Department of Defense'], agencies_source: 'auto_seeded' as const };

describe('isMissingAgenciesSourceColumn — only a missing column, never any error that names it', () => {
  it.each([
    [{ code: '42703', message: 'column user_notification_settings.agencies_source does not exist' }, true],
    [{ message: 'column "agencies_source" of relation "user_notification_settings" does not exist' }, true],
    [{ code: 'PGRST204', message: "Could not find the 'agencies_source' column of 'user_notification_settings' in the schema cache" }, false],
    [{ message: "Could not find the 'agencies_source' column of 'user_notification_settings' in the schema cache" }, false],
    [{ code: 'PGRST204', message: 'column user_notification_settings.agencies_source does not exist' }, false],
    [{ code: '23514', message: 'new row violates check constraint "user_notification_settings_agencies_source_check"' }, false],
    [{ code: '42501', message: 'permission denied for column agencies_source' }, false],
    [{ code: 'PGRST100', message: '"failed to parse logic tree ((agencies_source.is.null,agencies_source.neq.user_confirmed))"' }, false],
    [{ code: '42703', message: 'column user_notification_settings.psc_codes does not exist' }, false],
    [null, false],
  ])('%j -> %s', (err, expected) => {
    expect(isMissingAgenciesSourceColumn(err)).toBe(expected);
  });
});

describe('isConfirmedMissingOnWrite — a write-time PGRST204 is retried only when Postgres proves the column absent', () => {
  const PGRST204 = { code: 'PGRST204', message: "Could not find the 'agencies_source' column of 'user_notification_settings' in the schema cache" };
  const MISSING = { code: '42703', message: 'column user_notification_settings.agencies_source does not exist' };

  /** A client whose `select('agencies_source').limit(0)` probe returns `probeError`. */
  function probeClient(probeError: Err) {
    const calls: string[] = [];
    const sb = {
      from: (t: string) => ({
        select: (cols: string) => ({
          limit: async (n: number) => {
            calls.push(`${t}:${cols}:${n}`);
            return { data: probeError ? null : [], error: probeError };
          },
        }),
      }),
    } as unknown as SupabaseClient;
    return { sb, calls };
  }

  it('pre-migration: PGRST204 on the write + a 42703 probe is a confirmed missing column', async () => {
    const { sb, calls } = probeClient(MISSING);
    expect(await isConfirmedMissingOnWrite(sb, PGRST204)).toBe(true);
    expect(calls).toEqual(['user_notification_settings:agencies_source:0']);
  });

  it('post-migration stale cache: PGRST204 + a probe that succeeds is NOT missing (fail loudly)', async () => {
    const { sb, calls } = probeClient(null);
    expect(await isConfirmedMissingOnWrite(sb, PGRST204)).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['a stale-cache probe error', PGRST204],
    ['a permission error', { code: '42501', message: 'permission denied for column agencies_source' }],
    ['a network error', { message: 'fetch failed' }],
  ])('PGRST204 + a probe failing with %s fails closed', async (_n, probeErr) => {
    const { sb } = probeClient(probeErr);
    expect(await isConfirmedMissingOnWrite(sb, PGRST204)).toBe(false);
  });

  it('a genuine 42703 / Postgres missing-column message needs no probe', async () => {
    const { sb, calls } = probeClient(null);
    expect(await isConfirmedMissingOnWrite(sb, MISSING)).toBe(true);
    expect(await isConfirmedMissingOnWrite(sb, { message: 'column "agencies_source" of relation "user_notification_settings" does not exist' })).toBe(true);
    expect(calls).toEqual([]);
  });

  it.each([
    [{ code: '42501', message: 'permission denied for column agencies_source' }],
    [{ code: '23514', message: 'new row violates check constraint "user_notification_settings_agencies_source_check"' }],
    [{ code: 'PGRST100', message: 'failed to parse logic tree (agencies_source.is.null)' }],
    [{ code: 'PGRST204', message: "Could not find the 'psc_codes' column of 'user_notification_settings' in the schema cache" }],
    [null],
  ])('%j never retries: not a missing agencies_source column, and no probe is run', async (err) => {
    const { sb, calls } = probeClient(MISSING);
    expect(await isConfirmedMissingOnWrite(sb, err)).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe('writeAutomaticAgencies — an automatic list never replaces a confirmed one', () => {
  it('writes an unconfirmed row, guarded', async () => {
    const { sb, state } = fakeDb({ agencies: [], agencies_source: null });
    expect(await writeAutomaticAgencies(sb, 'm@example.com', AUTO)).toBe('written');
    expect(state.row).toMatchObject(AUTO);
    expect(state.writes[0].filtered).toBe(true);
  });

  it('a row confirmed before the call is left alone', async () => {
    const { sb, state } = fakeDb({ agencies: ['NASA'], agencies_source: 'user_confirmed' });
    expect(await writeAutomaticAgencies(sb, 'm@example.com', AUTO)).toBe('kept_confirmed');
    expect(state.row).toMatchObject({ agencies: ['NASA'], agencies_source: 'user_confirmed' });
  });

  it('a row confirmed between the read and the write is left alone (count 0, not "written")', async () => {
    const { sb, state } = fakeDb({ agencies: [], agencies_source: null }, {
      beforeWrite: (r) => { r!.agencies = ['NASA']; r!.agencies_source = 'user_confirmed'; },
    });
    expect(await writeAutomaticAgencies(sb, 'm@example.com', AUTO)).toBe('kept_confirmed');
    expect(state.row).toMatchObject({ agencies: ['NASA'], agencies_source: 'user_confirmed' });
  });

  it('a guarded write failing with an error that names the column is NOT retried without the guard', async () => {
    const { sb, state } = fakeDb({ agencies: ['Old'], agencies_source: null }, {
      writeError: { code: '23514', message: 'new row violates check constraint "user_notification_settings_agencies_source_check"' },
    });
    expect(await writeAutomaticAgencies(sb, 'm@example.com', AUTO)).toBe('failed');
    expect(state.row!.agencies).toEqual(['Old']);
    expect(state.writes).toEqual([]);
  });

  it('a stale schema cache (PGRST204) on the provenance read is NOT a missing column: no unguarded write (#3596 Neon P2)', async () => {
    const { sb, state } = fakeDb({ agencies: ['HHS'], agencies_source: 'user_confirmed' }, {
      readError: { code: 'PGRST204', message: "Could not find the 'agencies_source' column of 'user_notification_settings' in the schema cache" },
    });
    expect(await writeAutomaticAgencies(sb, 'm@example.com', AUTO)).toBe('failed');
    expect(state.writes).toEqual([]);
    expect(state.row).toMatchObject({ agencies: ['HHS'], agencies_source: 'user_confirmed' });
  });

  it('a column the caller already read as present is never treated as missing', async () => {
    const { sb, state } = fakeDb({ agencies: ['Old'], agencies_source: null }, {
      writeError: { code: 'PGRST204', message: "Could not find the 'agencies_source' column of 'user_notification_settings' in the schema cache" },
    });
    expect(await writeAutomaticAgencies(sb, 'm@example.com', AUTO, 'present')).toBe('failed');
    expect(state.writes).toEqual([]);
  });

  it('before the migration (a read proved the column missing): writes the list without provenance', async () => {
    const { sb, state } = fakeDb({ agencies: [] }, { columnMissing: true });
    expect(await writeAutomaticAgencies(sb, 'm@example.com', AUTO)).toBe('written');
    expect(state.row!.agencies).toEqual(['Department of Defense']);
    expect(state.row).not.toHaveProperty('agencies_source');
    expect(state.writes[0].filtered).toBe(false);
  });

  it('before the migration, a row gone by the write is reported as no_row, not written (#3596 Neon P3)', async () => {
    const { sb, state } = fakeDb({ agencies: [] }, { columnMissing: true, beforeWrite: () => { state.row = null; } });
    expect(await writeAutomaticAgencies(sb, 'm@example.com', AUTO)).toBe('no_row');
    expect(state.writes).toEqual([]);
  });

  it('no row: nothing written', async () => {
    const { sb, state } = fakeDb(null);
    expect(await writeAutomaticAgencies(sb, 'm@example.com', AUTO)).toBe('no_row');
    expect(state.writes).toEqual([]);
  });
});

describe('readSettingsWithAgenciesSource', () => {
  it('reads provenance, and before the migration reads without it (unknown = null)', async () => {
    const present = fakeDb({ agencies: ['NASA'], agencies_source: 'user_confirmed' });
    expect((await readSettingsWithAgenciesSource(present.sb, 'm@example.com', 'agencies')).data)
      .toMatchObject({ agencies_source: 'user_confirmed' });
    const missing = fakeDb({ agencies: ['NASA'] }, { columnMissing: true });
    const r = await readSettingsWithAgenciesSource(missing.sb, 'm@example.com', 'agencies');
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({ agencies: ['NASA'], agencies_source: null });
  });

  it('a stale schema cache or a permission error is returned as an error, never read as "unconfirmed"', async () => {
    for (const readError of [
      { code: 'PGRST204', message: "Could not find the 'agencies_source' column of 'user_notification_settings' in the schema cache" },
      { code: '42501', message: 'permission denied for column agencies_source' },
    ]) {
      const db = fakeDb({ agencies: ['NASA'], agencies_source: 'user_confirmed' }, { readError });
      const r = await readSettingsWithAgenciesSource(db.sb, 'm@example.com', 'agencies');
      expect(r.error).toEqual(readError);
      expect(r.data).toBeNull();
    }
  });
});

describe('profileTargetAgencies — readers never let search signal replace a confirmed list', () => {
  const aggregated_profile = { agencies: ['Department of Defense'] };
  it('confirmed: the stored list, even when aggregated_profile has searched agencies', () => {
    expect(profileTargetAgencies({ agencies: ['HHS'], agencies_source: 'user_confirmed', aggregated_profile }))
      .toEqual(['HHS']);
  });
  it('unconfirmed or unknown: the legacy order (aggregated first, else stored)', () => {
    expect(profileTargetAgencies({ agencies: ['HHS'], agencies_source: 'auto_seeded', aggregated_profile }))
      .toEqual(['Department of Defense']);
    expect(profileTargetAgencies({ agencies: ['HHS'], agencies_source: null, aggregated_profile: {} }))
      .toEqual(['HHS']);
    expect(profileTargetAgencies(null)).toEqual([]);
  });
});
