/**
 * REGRESSION — smart-profile updateProfile records agencies_source provenance:
 *   - manual selection (changed / new non-empty targetAgencies) -> 'user_confirmed'
 *   - unchanged re-send -> leaves agencies_source untouched
 *   - clearing targetAgencies -> null
 *   - column-guard retries cleanly without agencies_source if migration has not run yet
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const PGRST204 = { code: 'PGRST204', message: "Could not find the 'agencies_source' column of 'user_notification_settings' in the schema cache" };
const MISSING_42703 = { code: '42703', message: 'column user_notification_settings.agencies_source does not exist' };
/** How a write that carries agencies_source fails: see isConfirmedMissingOnWrite. */
const WRITE_FAILURES = {
  pgrst204: PGRST204,
  permission: { code: '42501', message: 'permission denied for column agencies_source' },
  check: { code: '23514', message: 'new row violates check constraint "user_notification_settings_agencies_source_check"' },
} as const;
const db: {
  settings: Row | null;
  upserts: Row[];
  missingAgenciesSourceCol: boolean;
  writeFailure: keyof typeof WRITE_FAILURES | null;
  probeMissing: boolean;
  probes: number;
} = {
  settings: null,
  upserts: [],
  missingAgenciesSourceCol: false,
  writeFailure: null,
  probeMissing: false,
  probes: 0,
};

function builder(table: string) {
  const state: { op: 'select' | 'upsert'; payload?: Row; cols?: string; limit0?: boolean } = { op: 'select' };
  const result = () => {
    if (table === 'user_notification_settings') {
      if (state.op === 'select' && state.limit0 && state.cols === 'agencies_source') {
        db.probes++;
        return { data: [], error: db.probeMissing ? MISSING_42703 : null };
      }
      if (state.op === 'upsert' && db.writeFailure && 'agencies_source' in (state.payload ?? {})) {
        return { data: null, error: WRITE_FAILURES[db.writeFailure] };
      }
      if (state.op === 'upsert') {
        if (db.missingAgenciesSourceCol && 'agencies_source' in (state.payload ?? {})) {
          return {
            data: null,
            error: { message: 'column "agencies_source" of relation "user_notification_settings" does not exist' },
          };
        }
        db.upserts.push(state.payload!);
        db.settings = { ...(db.settings ?? {}), ...state.payload };
        return { data: db.settings, error: null };
      }
      return { data: db.settings, error: null };
    }
    return { data: null, error: null };
  };

  const b: Record<string, unknown> = {
    select: (cols?: string) => { if (state.op === 'select') state.cols = cols; return b; },
    eq: () => b,
    limit: (n: number) => { if (n === 0) state.limit0 = true; return b; },
    upsert: (p: Row) => {
      state.op = 'upsert';
      state.payload = p;
      return b;
    },
    maybeSingle: async () => result(),
    single: async () => result(),
    then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(result()).then(resolve, reject),
  };
  return b;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (table: string) => builder(table) }),
}));

const EMAIL = 'synthetic-user@example.com';

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  db.settings = null;
  db.upserts = [];
  db.missingAgenciesSourceCol = false;
  db.writeFailure = null;
  db.probeMissing = false;
  db.probes = 0;
});

describe('smart-profile updateProfile — agencies provenance', () => {
  it('writes user_confirmed on manual agency selection', async () => {
    const { updateProfile } = await import('./service');
    const prof = await updateProfile(EMAIL, {
      targetAgencies: ['HHS', 'DHS'],
    });
    expect(prof).not.toBeNull();
    expect(db.upserts).toHaveLength(1);
    expect(db.upserts[0]?.agencies).toEqual(['HHS', 'DHS']);
    expect(db.upserts[0]?.agencies_source).toBe('user_confirmed');
  });

  it('leaves agencies_source untouched when re-sending unchanged agencies', async () => {
    db.settings = {
      user_email: EMAIL,
      agencies: ['Department of the Navy', 'Defense Logistics Agency'],
      agencies_source: 'auto_seeded',
    };
    const { updateProfile } = await import('./service');
    await updateProfile(EMAIL, {
      targetAgencies: ['defense logistics agency', 'DEPARTMENT OF THE NAVY'],
    });
    expect(db.upserts).toHaveLength(1);
    expect(db.upserts[0]).not.toHaveProperty('agencies_source');
  });

  it('clears agencies_source to null when clearing targetAgencies', async () => {
    db.settings = {
      user_email: EMAIL,
      agencies: ['HHS'],
      agencies_source: 'user_confirmed',
    };
    const { updateProfile } = await import('./service');
    await updateProfile(EMAIL, { targetAgencies: [] });
    expect(db.upserts).toHaveLength(1);
    expect(db.upserts[0]?.agencies).toEqual([]);
    expect(db.upserts[0]?.agencies_source).toBeNull();
  });

  it('column-guard retries cleanly without agencies_source when the column is missing', async () => {
    db.missingAgenciesSourceCol = true;
    const { updateProfile } = await import('./service');
    const prof = await updateProfile(EMAIL, { targetAgencies: ['HHS'] });
    expect(prof).not.toBeNull();
    expect(db.upserts).toHaveLength(1);
    expect(db.upserts[0]?.agencies).toEqual(['HHS']);
    expect(db.upserts[0]).not.toHaveProperty('agencies_source');
  });

  describe('write-time column guard (#3596 Reviewer B P1)', () => {
    it('pre-migration PGRST204 on the write + a 42703 probe: retries without agencies_source and saves', async () => {
      db.writeFailure = 'pgrst204';
      db.probeMissing = true;
      const { updateProfile } = await import('./service');
      const prof = await updateProfile(EMAIL, { targetAgencies: ['HHS'] });
      expect(prof).not.toBeNull();
      expect(db.probes).toBe(1);
      expect(db.upserts).toHaveLength(1);
      expect(db.upserts[0]?.agencies).toEqual(['HHS']);
      expect(db.upserts[0]).not.toHaveProperty('agencies_source');
    });

    it('post-migration stale-cache PGRST204 (the probe succeeds) fails loudly and never drops user_confirmed', async () => {
      db.writeFailure = 'pgrst204';
      db.settings = { user_email: EMAIL, agencies: ['DHS'], agencies_source: 'user_confirmed' };
      const { updateProfile } = await import('./service');
      const prof = await updateProfile(EMAIL, { targetAgencies: ['HHS'] });
      expect(prof).toBeNull();
      expect(db.probes).toBe(1);
      expect(db.upserts).toEqual([]);
      expect(db.settings!.agencies_source).toBe('user_confirmed');
    });

    it.each(['permission', 'check'] as const)('a %s error never retries without agencies_source', async (failure) => {
      db.writeFailure = failure;
      db.probeMissing = true;
      const { updateProfile } = await import('./service');
      expect(await updateProfile(EMAIL, { targetAgencies: ['HHS'] })).toBeNull();
      expect(db.probes).toBe(0);
      expect(db.upserts).toEqual([]);
    });
  });
});
