import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { NOT_CONFIRMED_FILTER } from './workspace-member-seed';
import { captureSearchedAgency } from './search-capture-agencies';

type Row = Record<string, unknown>;

/**
 * In-memory user_notification_settings with the filter semantics the seed relies on.
 * `onFirstWrite` runs before the first write lands: it simulates the member confirming
 * their list between our read and our write.
 */
function fakeDb(initial: Row | null, opts: { onFirstWrite?: (row: Row | null) => void; noProvenanceColumn?: boolean; readError?: boolean; constraintError?: boolean } = {}) {
  const state = { row: initial ? { ...initial } : null as Row | null, writes: [] as Array<{ op: string; payload: Row; filtered: boolean }> };
  let wrote = false;
  const beforeWrite = () => { if (!wrote) { wrote = true; opts.onFirstWrite?.(state.row); } };
  const colErr = { message: 'column user_notification_settings.agencies_source does not exist' };
  const from = () => ({
    select(cols: string) {
      return {
        eq: () => ({
          maybeSingle: async () => {
            if (opts.readError) return { data: null, error: { message: 'timeout' } };
            if (opts.noProvenanceColumn && cols.includes('agencies_source')) return { data: null, error: colErr };
            return { data: state.row ? { ...state.row } : null, error: null };
          },
        }),
      };
    },
    insert: async (payload: Row) => {
      beforeWrite();
      if (opts.noProvenanceColumn && 'agencies_source' in payload) return { error: colErr };
      state.writes.push({ op: 'insert', payload, filtered: false });
      state.row = { ...payload };
      return { error: null };
    },
    update(payload: Row) {
      const run = (filter: string | null) => {
        beforeWrite();
        if (opts.noProvenanceColumn && ('agencies_source' in payload || filter)) return { error: colErr };
        if (opts.constraintError && filter) {
          return { error: { code: '23514', message: 'new row violates check constraint "user_notification_settings_agencies_source_check"' } };
        }
        state.writes.push({ op: 'update', payload, filtered: !!filter });
        if (!state.row) return { error: null };
        if (filter === NOT_CONFIRMED_FILTER && state.row.agencies_source === 'user_confirmed') return { error: null, count: 0 };
        state.row = { ...state.row, ...payload };
        return { error: null, count: 1 };
      };
      return {
        eq: () => {
          const thenable = {
            or: async (f: string) => run(f),
            then: (res: (v: { error: unknown }) => unknown) => Promise.resolve(run(null)).then(res),
          };
          return thenable;
        },
      };
    },
  });
  return { sb: { from } as unknown as SupabaseClient, state };
}

const NOW = '2020-01-01T00:00:00.000Z';

describe('captureSearchedAgency — a search never widens a confirmed agency list', () => {
  it('confirmed list: the agency goes to aggregated signal only', async () => {
    const { sb, state } = fakeDb({ agencies: ['NASA'], agencies_source: 'user_confirmed', aggregated_profile: {} });
    expect(await captureSearchedAgency(sb, 'm@example.com', 'Department of Defense', NOW)).toBe('signal_only_confirmed');
    expect(state.row!.agencies).toEqual(['NASA']);
    expect((state.row!.aggregated_profile as Record<string, unknown>).agencies).toEqual(['Department of Defense']);
  });

  it('confirmed between read and write: the conditional write leaves the list alone', async () => {
    const { sb, state } = fakeDb(
      { agencies: [], agencies_source: null, aggregated_profile: {} },
      { onFirstWrite: (row) => { row!.agencies = ['NASA']; row!.agencies_source = 'user_confirmed'; } },
    );
    expect(await captureSearchedAgency(sb, 'm@example.com', 'Department of Defense', NOW)).toBe('confirmed_during_write');
    expect(state.row!.agencies).toEqual(['NASA']);
    expect(state.writes[0]?.filtered).toBe(true);
    // the search is still kept as signal, never in the confirmed list
    expect((state.row!.aggregated_profile as Record<string, unknown>).agencies).toEqual(['Department of Defense']);
  });

  it('a guarded write that fails for another reason is never retried without the guard', async () => {
    const { sb, state } = fakeDb(
      { agencies: ['NASA'], agencies_source: null, aggregated_profile: {} },
      { constraintError: true },
    );
    expect(await captureSearchedAgency(sb, 'm@example.com', 'Department of Defense', NOW)).toBe('profile_update_failed');
    expect(state.row!.agencies).toEqual(['NASA']);
    expect(state.writes.filter((w) => !w.filtered)).toEqual([]);
  });

  it('an unconfirmed append keeps signal that lives only in aggregated_profile', async () => {
    const { sb, state } = fakeDb({ agencies: ['NASA'], agencies_source: null, aggregated_profile: { agencies: ['Department of Energy'] } });
    expect(await captureSearchedAgency(sb, 'm@example.com', 'Department of Defense', NOW)).toBe('appended');
    expect((state.row!.aggregated_profile as Record<string, unknown>).agencies)
      .toEqual(['Department of Energy', 'NASA', 'Department of Defense']);
  });

  it('unconfirmed list: the agency is appended and provenance is untouched', async () => {
    const { sb, state } = fakeDb({ agencies: ['NASA'], agencies_source: 'auto_seeded', aggregated_profile: {} });
    expect(await captureSearchedAgency(sb, 'm@example.com', 'Department of Defense', NOW)).toBe('appended');
    expect(state.row!.agencies).toEqual(['NASA', 'Department of Defense']);
    expect(state.row!.agencies_source).toBe('auto_seeded');
  });

  it('no row / failed read: nothing is written and the reason is reported', async () => {
    expect(await captureSearchedAgency(fakeDb(null).sb, 'm@example.com', 'NASA', NOW)).toBe('no_settings_row');
    const failed = fakeDb(null, { readError: true });
    expect(await captureSearchedAgency(failed.sb, 'm@example.com', 'NASA', NOW)).toBe('profile_read_failed');
    expect(failed.state.writes).toEqual([]);
  });

  it('before the migration: appends without a provenance filter', async () => {
    const { sb, state } = fakeDb({ agencies: [], aggregated_profile: {} }, { noProvenanceColumn: true });
    expect(await captureSearchedAgency(sb, 'm@example.com', 'NASA', NOW)).toBe('appended');
    expect(state.row!.agencies).toEqual(['NASA']);
  });
});
