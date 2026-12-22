/**
 * REGRESSION (PR #3506 Finding 5 — comment 7846281970):
 * `buildSaveProfileTargetingPatch` and `POST /api/alerts/save-profile` must
 * only stamp `agencies_source = 'user_confirmed'` on an existing row when
 * `targetAgencies` actually changed relative to `existingSave?.agencies` (or
 * was explicitly confirmed), never on every non-empty payload save.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { buildSaveProfileTargetingPatch } from '@/lib/alerts/save-profile-patch';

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
  writes: Array<{ op: string; payload: Row }>;
  writeFailure: keyof typeof WRITE_FAILURES | null;
  probeMissing: boolean;
  probes: number;
} = {
  settings: null,
  writes: [],
  writeFailure: null,
  probeMissing: false,
  probes: 0,
};

function builder(table: string) {
  const state: { op: 'select' | 'update' | 'upsert' | 'insert'; payload?: Row; cols?: string; limit0?: boolean } = { op: 'select' };
  const result = () => {
    if (table !== 'user_notification_settings') return { data: null, error: null };
    if (state.op === 'select' && state.limit0 && state.cols === 'agencies_source') {
      db.probes++;
      return { data: [], error: db.probeMissing ? MISSING_42703 : null };
    }
    if (state.op === 'select' && db.probeMissing && (state.cols ?? '').includes('agencies_source')) {
      return { data: null, error: MISSING_42703 };
    }
    if (state.op !== 'select' && db.writeFailure && 'agencies_source' in (state.payload ?? {})) {
      return { data: null, error: WRITE_FAILURES[db.writeFailure] };
    }
    if (state.op === 'update' || state.op === 'upsert' || state.op === 'insert') {
      db.writes.push({ op: state.op, payload: { ...state.payload! } });
      db.settings = { ...(db.settings ?? {}), ...state.payload };
    }
    return { data: db.settings ? { ...db.settings } : null, error: null };
  };
  const b: Record<string, unknown> = {
    select: (cols?: string) => { if (state.op === 'select') state.cols = cols; return b; },
    eq: () => b,
    limit: (n: number) => { if (n === 0) state.limit0 = true; return b; },
    update: (p: Row) => {
      state.op = 'update';
      state.payload = p;
      return b;
    },
    upsert: (p: Row) => {
      state.op = 'upsert';
      state.payload = p;
      return b;
    },
    insert: (p: Row) => {
      state.op = 'insert';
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
vi.mock('@/lib/api-auth', () => ({
  verifyUserOwnsEmail: async (_req: unknown, email: string) => ({ authenticated: true, email }),
}));
vi.mock('@/lib/signup-events', () => ({
  logSignupEvent: async () => {},
  logSignupCompleted: async () => {},
  logSignupFailed: async () => {},
  SignupEventType: { SIGNUP_STARTED: 'signup_started' },
  SignupStep: { EMAIL: 'email', DELIVERY: 'delivery' },
  extractIpAddress: () => null,
  extractUserAgent: () => null,
}));
vi.mock('@/lib/send-email', () => ({ sendEmail: async () => true }));
vi.mock('@/lib/briefings/pipelines/sam-gov', () => ({
  fetchSamOpportunitiesFromCache: async () => ({ opportunities: [] }),
}));
vi.mock('@/lib/briefings/access', () => ({ grantBriefingsAccess: async () => {} }));
vi.mock('@/lib/mindy/apply-partner-referral', () => ({
  partnerReferralSourceLabel: () => null,
}));

const EMAIL = 'autoseeded@example.com';

async function postSaveProfile(body: Row) {
  const { POST } = await import('./route');
  const req = new NextRequest('http://localhost/api/alerts/save-profile', {
    method: 'POST',
    body: JSON.stringify({ email: EMAIL, source: 'free-signup', ...body }),
    headers: { 'content-type': 'application/json', 'x-mi-auth-token': 'verified-owner' },
  });
  const res = await POST(req);
  expect(res.status).toBe(200);
}

beforeEach(() => {
  db.settings = {
    user_email: EMAIL,
    naics_codes: ['541512'],
    agencies: ['Department of Health and Human Services', 'Department of Commerce'],
    agencies_source: 'auto_seeded',
    alerts_enabled: true,
    alert_frequency: 'daily',
    is_active: true,
    briefings_enabled: false,
  };
  db.writes = [];
  db.writeFailure = null;
  db.probeMissing = false;
  db.probes = 0;
});

describe('buildSaveProfileTargetingPatch — agencies_source provenance guard', () => {
  it('omits agencies_source on an existing row when targetAgencies is unchanged (ignoring order/case/whitespace)', () => {
    const patch = buildSaveProfileTargetingPatch({
      rowExists: true,
      existingAgencies: ['Department of Health and Human Services', 'Department of Commerce'],
      expandedNaics: ['541512'],
      targetAgencies: [' department of commerce ', 'DEPARTMENT OF HEALTH AND HUMAN SERVICES'],
    });
    expect(patch.agencies).toEqual(['department of commerce', 'DEPARTMENT OF HEALTH AND HUMAN SERVICES']);
    expect(patch).not.toHaveProperty('agencies_source');
  });

  it('stamps agencies_source = user_confirmed on an existing row when targetAgencies actually changed', () => {
    const patch = buildSaveProfileTargetingPatch({
      rowExists: true,
      existingAgencies: ['Department of Health and Human Services', 'Department of Commerce'],
      expandedNaics: ['541512'],
      targetAgencies: ['Department of Health and Human Services'],
    });
    expect(patch.agencies).toEqual(['Department of Health and Human Services']);
    expect(patch.agencies_source).toBe('user_confirmed');
  });

  it('does NOT blindly stamp user_confirmed when existingAgencies baseline is unknown (undefined) and not explicitly confirmed', () => {
    const patch = buildSaveProfileTargetingPatch({
      rowExists: true,
      expandedNaics: [],
      targetAgencies: ['Department of Health and Human Services'],
    });
    expect(patch.agencies).toEqual(['Department of Health and Human Services']);
    expect(patch).not.toHaveProperty('agencies_source');
  });

  it('stamps user_confirmed when agenciesExplicitlyConfirmed is true even if targetAgencies equals existingAgencies', () => {
    const patch = buildSaveProfileTargetingPatch({
      rowExists: true,
      existingAgencies: ['Department of Health and Human Services'],
      agenciesExplicitlyConfirmed: true,
      expandedNaics: [],
      targetAgencies: ['Department of Health and Human Services'],
    });
    expect(patch.agencies_source).toBe('user_confirmed');
  });

  it('stamps user_confirmed on a genuinely new row when non-empty targetAgencies are submitted', () => {
    const patch = buildSaveProfileTargetingPatch({
      rowExists: false,
      expandedNaics: ['541512'],
      targetAgencies: ['HHS'],
    });
    expect(patch.agencies).toEqual(['HHS']);
    expect(patch.agencies_source).toBe('user_confirmed');
  });
});

describe('POST /api/alerts/save-profile — never silently upgrades auto_seeded agencies on unchanged re-submit', () => {
  it('preserves auto_seeded when an existing row re-submits the same targetAgencies alongside another field change', async () => {
    await postSaveProfile({
      naicsCodes: ['541511'],
      targetAgencies: ['Department of Commerce', 'Department of Health and Human Services'],
    });

    const w = db.writes.at(-1)!;
    expect(w.op).toBe('update');
    expect(w.payload).not.toHaveProperty('agencies_source');
    expect(db.settings?.agencies_source).toBe('auto_seeded');
  });

  it('stamps user_confirmed when the user actually changes targetAgencies on an existing row', async () => {
    await postSaveProfile({
      naicsCodes: ['541512'],
      targetAgencies: ['Department of Veterans Affairs'],
    });

    const w = db.writes.at(-1)!;
    expect(w.op).toBe('update');
    expect(w.payload.agencies_source).toBe('user_confirmed');
    expect(db.settings?.agencies_source).toBe('user_confirmed');
  });

  it('stamps user_confirmed when creating a brand new row with targetAgencies', async () => {
    db.settings = null;
    await postSaveProfile({
      naicsCodes: ['541512'],
      targetAgencies: ['HHS'],
    });

    const w = db.writes.at(-1)!;
    expect(w.op).toBe('upsert');
    expect(w.payload.agencies_source).toBe('user_confirmed');
  });
});

describe('POST /api/alerts/save-profile — write-time column guard (#3596 Reviewer B P1)', () => {
  const body = { email: EMAIL, source: 'free-signup', naicsCodes: ['541512'], targetAgencies: ['Department of Veterans Affairs'] };
  const save = async () => {
    const { POST } = await import('./route');
    return POST(new NextRequest('http://localhost/api/alerts/save-profile', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-mi-auth-token': 'verified-owner' },
    }));
  };

  it('pre-migration PGRST204 on the write + a 42703 probe: retries without agencies_source and saves', async () => {
    db.writeFailure = 'pgrst204';
    db.probeMissing = true;
    const res = await save();
    expect(res.status).toBe(200);
    expect(db.probes).toBe(1);
    expect(db.settings!.agencies).toEqual(['Department of Veterans Affairs']);
    expect(db.writes.some((w) => 'agencies_source' in w.payload)).toBe(false);
  });

  it('post-migration stale-cache PGRST204 (the probe succeeds) fails loudly and never drops user_confirmed', async () => {
    db.writeFailure = 'pgrst204';
    db.settings = { ...db.settings, agencies: ['DHS'], agencies_source: 'user_confirmed' };
    const res = await save();
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(db.probes).toBe(1);
    expect(db.writes).toEqual([]);
    expect(db.settings!.agencies).toEqual(['DHS']);
    expect(db.settings!.agencies_source).toBe('user_confirmed');
  });

  it.each(['permission', 'check'] as const)('a %s error never retries without agencies_source', async (failure) => {
    db.writeFailure = failure;
    db.probeMissing = true;
    const res = await save();
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(db.probes).toBe(0);
    expect(db.writes).toEqual([]);
  });
});
