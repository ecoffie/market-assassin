/**
 * REGRESSION — smart-profile updateProfile records agencies_source provenance:
 *   - manual selection (changed / new non-empty targetAgencies) -> 'user_confirmed'
 *   - unchanged re-send -> leaves agencies_source untouched
 *   - clearing targetAgencies -> null
 *   - column-guard retries cleanly without agencies_source if migration has not run yet
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const db: {
  settings: Row | null;
  upserts: Row[];
  missingAgenciesSourceCol: boolean;
} = {
  settings: null,
  upserts: [],
  missingAgenciesSourceCol: false,
};

function builder(table: string) {
  const state: { op: 'select' | 'upsert'; payload?: Row } = { op: 'select' };
  const result = () => {
    if (table === 'user_notification_settings') {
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
    select: () => b,
    eq: () => b,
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
});
