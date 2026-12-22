import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { NOT_CONFIRMED_FILTER, seedMemberWorkspaceDefaults } from './workspace-member-seed';
import { shouldEnforceAgencyFilter } from './agencies-provenance';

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

const DEFAULTS = { naics_codes: ['541512'], target_agencies: ['Department of Defense'] };
const NOW = '2020-01-01T00:00:00.000Z';

describe('seedMemberWorkspaceDefaults — the owner\'s defaults never replace a confirmed list', () => {
  it('a member who confirms between our read and our write keeps their list (guard is in the write)', async () => {
    const { sb, state } = fakeDb(
      { user_email: 'm@example.com', naics_codes: [], agencies: [], agencies_source: null },
      { onFirstWrite: (row) => { row!.agencies = ['Department of Health and Human Services']; row!.agencies_source = 'user_confirmed'; } },
    );
    await seedMemberWorkspaceDefaults(sb, 'm@example.com', DEFAULTS, NOW);
    expect(state.row!.agencies).toEqual(['Department of Health and Human Services']);
    expect(state.row!.agencies_source).toBe('user_confirmed');
    expect(state.row!.naics_codes).toEqual(['541512']); // unrelated settings still seeded
    expect(state.writes.find((w) => 'agencies' in w.payload)?.filtered).toBe(true);
  });

  it('a list confirmed before the read is never written', async () => {
    const { sb, state } = fakeDb({ user_email: 'm@example.com', naics_codes: [], agencies: ['NASA'], agencies_source: 'user_confirmed' });
    await seedMemberWorkspaceDefaults(sb, 'm@example.com', DEFAULTS, NOW);
    expect(state.row!.agencies).toEqual(['NASA']);
    expect(state.writes.some((w) => 'agencies' in w.payload)).toBe(false);
  });

  it('an unconfirmed row gets the defaults as auto_seeded (not enforced)', async () => {
    const { sb, state } = fakeDb({ user_email: 'm@example.com', naics_codes: [], agencies: [], agencies_source: null });
    await seedMemberWorkspaceDefaults(sb, 'm@example.com', DEFAULTS, NOW);
    expect(state.row!.agencies).toEqual(['Department of Defense']);
    expect(state.row!.agencies_source).toBe('auto_seeded');
    expect(shouldEnforceAgencyFilter(state.row!.agencies_source as string)).toBe(false);
  });

  it('a new member row is inserted auto_seeded', async () => {
    const { sb, state } = fakeDb(null);
    expect(await seedMemberWorkspaceDefaults(sb, 'm@example.com', DEFAULTS, NOW)).toBe('inserted');
    expect(state.row).toMatchObject({ agencies: ['Department of Defense'], agencies_source: 'auto_seeded' });
  });

  it('a member with their own NAICS is skipped entirely', async () => {
    const { sb, state } = fakeDb({ user_email: 'm@example.com', naics_codes: ['236220'], agencies: [], agencies_source: null });
    expect(await seedMemberWorkspaceDefaults(sb, 'm@example.com', DEFAULTS, NOW)).toBe('skipped_has_own_naics');
    expect(state.writes).toEqual([]);
  });

  it('a failed read writes nothing (unknown is not "no row")', async () => {
    const { sb, state } = fakeDb(null, { readError: true });
    expect(await seedMemberWorkspaceDefaults(sb, 'm@example.com', DEFAULTS, NOW)).toBe('read_failed');
    expect(state.writes).toEqual([]);
  });

  it('before the migration: seeds agencies without provenance (no list can be confirmed yet)', async () => {
    const { sb, state } = fakeDb({ user_email: 'm@example.com', naics_codes: [], agencies: [] }, { noProvenanceColumn: true });
    await seedMemberWorkspaceDefaults(sb, 'm@example.com', DEFAULTS, NOW);
    expect(state.row!.agencies).toEqual(['Department of Defense']);
    expect('agencies_source' in state.row!).toBe(false);
  });

  it('a guarded write that fails for another reason is reported and never retried without the guard', async () => {
    const { sb, state } = fakeDb(
      { user_email: 'm@example.com', naics_codes: [], agencies: [], agencies_source: null },
      { constraintError: true },
    );
    expect(await seedMemberWorkspaceDefaults(sb, 'm@example.com', DEFAULTS, NOW)).toBe('write_failed');
    expect(state.row!.agencies).toEqual([]);
    expect(state.writes.some((w) => 'agencies' in w.payload && !w.filtered)).toBe(false);
  });
});

