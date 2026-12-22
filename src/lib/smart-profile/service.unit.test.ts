/**
 * REGRESSION (#3596 Reviewer B, P1): GET /api/profile -> getOrCreateProfile.
 *  - getSmartProfile() turned a Supabase READ ERROR into null, and getOrCreateProfile treated
 *    null as "no profile" and upserted the empty default over the customer's row.
 *  - the upsert had no ignoreDuplicates, so a row created+confirmed between the read and the
 *    write was overwritten with agencies/naics_codes/keywords = [].
 * A customer's confirmed preferences must survive both.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const db: {
  row: Row | null;
  readError: { code?: string; message: string } | null;
  beforeUpsert?: () => void;
  upsertError?: { code?: string; message: string };
  upserts: Array<{ payload: Row; opts: Record<string, unknown> | undefined }>;
} = { row: null, readError: null, upserts: [] };

const CONFIRMED: Row = {
  user_email: 'synthetic-user@example.com',
  agencies: ['Department of Health and Human Services (HHS)'],
  agencies_source: 'user_confirmed',
  naics_codes: ['541512'],
  keywords: ['cloud migration'],
};

function builder() {
  const state: { op: 'select' | 'upsert'; payload?: Row; opts?: Record<string, unknown>; single?: boolean } = { op: 'select' };
  const result = () => {
    if (state.op === 'upsert') {
      db.beforeUpsert?.();
      db.beforeUpsert = undefined;
      db.upserts.push({ payload: state.payload!, opts: state.opts });
      if (db.upsertError) return { data: null, error: db.upsertError };
      if (db.row && state.opts?.ignoreDuplicates) {
        // ON CONFLICT DO NOTHING: the winner stays and no row comes back (.single() then errors).
        if (!state.single) return { data: null, error: null };
        return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
      }
      db.row = { ...(db.row ?? {}), ...state.payload };
      return { data: db.row, error: null };
    }
    if (db.readError) return { data: null, error: db.readError };
    return { data: db.row, error: null };
  };
  const b: Record<string, unknown> = {
    select: () => b,
    eq: () => b,
    limit: () => b,
    upsert: (p: Row, opts?: Record<string, unknown>) => {
      state.op = 'upsert';
      state.payload = p;
      state.opts = opts;
      return b;
    },
    maybeSingle: async () => result(),
    single: async () => { state.single = true; return result(); },
    then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(result()).then(resolve, reject),
  };
  return b;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: () => builder() }),
}));

const EMAIL = 'synthetic-user@example.com';

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  db.row = null;
  db.readError = null;
  db.beforeUpsert = undefined;
  db.upsertError = undefined;
  db.upserts = [];
});

describe('getOrCreateProfile — a customer\'s confirmed preferences survive', () => {
  it('a transient READ ERROR never writes a default row over the customer\'s row', async () => {
    const { getOrCreateProfile } = await import('./service');
    db.row = { ...CONFIRMED };
    db.readError = { code: '57014', message: 'canceling statement due to statement timeout' };

    const profile = await getOrCreateProfile(EMAIL);

    expect(db.upserts).toEqual([]);
    expect(db.row).toMatchObject({ agencies: CONFIRMED.agencies, agencies_source: 'user_confirmed', naics_codes: ['541512'] });
    expect(profile.email).toBe(EMAIL); // an in-memory default for this response only
  });

  it('a row confirmed between the read and the create is not overwritten, and is what comes back', async () => {
    const { getOrCreateProfile } = await import('./service');
    db.row = null;
    db.beforeUpsert = () => { db.row = { ...CONFIRMED }; };

    const profile = await getOrCreateProfile(EMAIL);

    expect(db.row).toMatchObject({ agencies: CONFIRMED.agencies, agencies_source: 'user_confirmed', naics_codes: ['541512'], keywords: ['cloud migration'] });
    expect(db.upserts[0]?.opts).toMatchObject({ onConflict: 'user_email', ignoreDuplicates: true });
    expect(profile.targetAgencies).toEqual(CONFIRMED.agencies);
    expect(profile.naicsCodes).toEqual(['541512']);
  });

  it('no row yet: creates the empty default once, with ignoreDuplicates', async () => {
    const { getOrCreateProfile } = await import('./service');

    const profile = await getOrCreateProfile(EMAIL);

    expect(db.upserts).toHaveLength(1);
    expect(db.upserts[0].opts).toMatchObject({ ignoreDuplicates: true });
    expect(db.row).toMatchObject({ user_email: EMAIL, agencies: [], naics_codes: [], keywords: [] });
    expect(profile.email).toBe(EMAIL);
  });

  it('an existing row is returned without any write', async () => {
    const { getOrCreateProfile } = await import('./service');
    db.row = { ...CONFIRMED };

    const profile = await getOrCreateProfile(EMAIL);

    expect(db.upserts).toEqual([]);
    expect(profile.targetAgencies).toEqual(CONFIRMED.agencies);
  });
});

describe('updateProfile — a stale schema cache is not a missing column', () => {
  it('PGRST204 naming agencies_source is NOT retried without provenance', async () => {
    const { updateProfile } = await import('./service');
    db.row = { ...CONFIRMED };
    db.upsertError = {
      code: 'PGRST204',
      message: "Could not find the 'agencies_source' column of 'user_notification_settings' in the schema cache",
    };

    const result = await updateProfile(EMAIL, { targetAgencies: ['Department of Defense'] });

    expect(result).toBeNull();
    expect(db.upserts).toHaveLength(1);
    expect(db.upserts[0].payload).toHaveProperty('agencies_source', 'user_confirmed');
  });
});

describe('getBriefingProfile — click-learned agencies never join a confirmed list (#3596 Neon P3)', () => {
  it('confirmed: topAgencies is only the customer\'s own list', async () => {
    const { getBriefingProfile } = await import('./service');
    db.row = { ...CONFIRMED, agency_weights: { 'Department of Defense': 5 } };
    const p = await getBriefingProfile(EMAIL);
    expect(p?.topAgencies).toEqual(['Department of Health and Human Services (HHS)']);
  });

  it('not confirmed: clicked agencies still rank in (unchanged)', async () => {
    const { getBriefingProfile } = await import('./service');
    db.row = { ...CONFIRMED, agencies_source: 'auto_seeded', agency_weights: { 'Department of Defense': 5 } };
    const p = await getBriefingProfile(EMAIL);
    expect(p?.topAgencies).toEqual(['Department of Health and Human Services (HHS)', 'Department of Defense']);
  });
});
