/**
 * REGRESSION — POST /api/app/profile records agencies_source provenance:
 *   - explicit user-chosen agencies -> 'user_confirmed'
 *   - auto-seeded top 10 buying agencies (when caller omitted targetAgencies) -> 'auto_seeded'
 *   - unrelated save re-sending unchanged auto-seeded list -> leaves provenance untouched
 *   - clearing agencies -> null
 *   - column-guard retries cleanly without agencies_source if migration has not run yet
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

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
  settings: Row | null; writes: Row[]; missingAgenciesSourceCol: boolean; beforeWrite: null | (() => void);
  writeFailure: keyof typeof WRITE_FAILURES | null; probeMissing: boolean; probes: number;
} = {
  settings: null,
  writes: [],
  missingAgenciesSourceCol: false,
  beforeWrite: null,
  writeFailure: null,
  probeMissing: false,
  probes: 0,
};
let seededAgencies: string[] = [];

function builder(table: string) {
  const state: { op: 'select' | 'update' | 'insert'; payload?: Row; cols?: string; filtered?: boolean; limit0?: boolean } = { op: 'select' };
  const result = () => {
    if (table === 'user_notification_settings') {
      if (state.op === 'select' && state.limit0 && (state.cols ?? '') === 'agencies_source') {
        db.probes++;
        return { data: [], error: db.probeMissing ? MISSING_42703 : null };
      }
      if (state.op === 'select' && db.probeMissing && (state.cols ?? '').includes('agencies_source')) {
        return { data: null, error: MISSING_42703 };
      }
      if ((state.op === 'update' || state.op === 'insert') && db.writeFailure && !state.filtered && 'agencies_source' in (state.payload ?? {})) {
        return { data: null, error: WRITE_FAILURES[db.writeFailure] };
      }
      if (state.op === 'select' && db.missingAgenciesSourceCol && (state.cols ?? '').includes('agencies_source')) {
        return { data: null, error: { message: 'column user_notification_settings.agencies_source does not exist' } };
      }
      if (state.op === 'update' || state.op === 'insert') {
        if (db.beforeWrite) { const hook = db.beforeWrite; db.beforeWrite = null; hook(); }
        if (db.missingAgenciesSourceCol && ('agencies_source' in (state.payload ?? {}) || state.filtered)) {
          return { data: null, error: { message: 'column "agencies_source" of relation "user_notification_settings" does not exist' } };
        }
        // The confirmed-list guard (agencies-write-guard.ts NOT_CONFIRMED_FILTER).
        if (state.filtered && db.settings?.agencies_source === 'user_confirmed') return { data: null, error: null, count: 0 };
        db.writes.push(state.payload!);
        db.settings = { ...(db.settings ?? {}), ...state.payload };
        return { data: null, error: null };
      }
      return { data: db.settings, error: null };
    }
    return { data: null, error: null };
  };
  const b: Record<string, unknown> = {
    select: (cols?: string) => { if (state.op === 'select') state.cols = cols; return b; },
    or: () => { state.filtered = true; return b; },
    eq: () => b,
    limit: (n: number) => { if (n === 0) state.limit0 = true; return b; },
    order: () => b,
    update: (p: Row) => { state.op = 'update'; state.payload = p; return b; },
    insert: (p: Row) => { state.op = 'insert'; state.payload = p; return b; },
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
vi.mock('@/lib/two-factor-session', () => ({
  requireMIAuthSession: () => ({ ok: true }),
}));
vi.mock('@/lib/api-auth', () => ({
  verifyUserSession: async () => ({ authenticated: true }),
  verifyMIAccess: async () => ({ tier: 'free', isStaff: false }),
}));
vi.mock('@/lib/app/workspace', () => ({
  resolveActiveWorkspace: async () => ({ workspaceId: null, asClient: false }),
  clientNotificationEmail: (id: string) => `client-${id}`,
}));
vi.mock('@/lib/app/derive-agencies-from-naics', () => ({
  deriveAgenciesFromProfile: async () => seededAgencies,
}));
vi.mock('@/lib/utils/derive-keywords', () => ({
  deriveKeywordsFromNaics: async () => [],
}));

const EMAIL = 'synthetic-user@example.com';

async function post(body: Row) {
  const { POST } = await import('./route');
  const res = await POST(new NextRequest('http://localhost/api/app/profile', {
    method: 'POST',
    body: JSON.stringify({ email: EMAIL, ...body }),
    headers: { 'content-type': 'application/json' },
  }));
  expect(res.status).toBe(200);
  // The agencies of an automatic list land in their own guarded write: merge all writes.
  return Object.assign({}, ...db.writes) as Row;
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  db.settings = {
    user_email: EMAIL,
    agencies: [],
    agencies_source: null,
    keywords: ['cloud'],
    aggregated_profile: {},
    naics_codes: ['541512'],
    alert_frequency: 'daily',
  };
  db.writes = [];
  db.missingAgenciesSourceCol = false;
  db.beforeWrite = null;
  db.writeFailure = null;
  db.probeMissing = false;
  db.probes = 0;
  seededAgencies = [];
});

describe('POST /api/app/profile — agencies provenance', () => {
  it('records user_confirmed when the customer explicitly saves target agencies', async () => {
    const w = await post({ targetAgencies: ['HHS', 'DHS'] });
    expect(w.agencies).toEqual(['HHS', 'DHS']);
    expect(w.agencies_source).toBe('user_confirmed');
  });

  it('records auto_seeded when agencies are auto-filled on save without targetAgencies', async () => {
    seededAgencies = ['Department of the Navy', 'Defense Logistics Agency'];
    const w = await post({ naicsCodes: ['541512'], precise: true });
    expect(w.agencies).toEqual(['Department of the Navy', 'Defense Logistics Agency']);
    expect(w.agencies_source).toBe('auto_seeded');
  });

  it('leaves agencies_source untouched when re-sending unchanged auto-seeded agencies', async () => {
    db.settings = {
      ...db.settings,
      agencies: ['Department of the Navy', 'Defense Logistics Agency'],
      agencies_source: 'auto_seeded',
    };
    const w = await post({
      alertFrequency: 'weekly',
      targetAgencies: ['Department of the Navy', 'Defense Logistics Agency'],
    });
    expect(w).not.toHaveProperty('agencies_source');
  });

  it('clears agencies_source to null when the user clears targetAgencies', async () => {
    db.settings = { ...db.settings, agencies: ['HHS'], agencies_source: 'user_confirmed' };
    const w = await post({ targetAgencies: [] });
    expect(w.agencies).toEqual([]);
    expect(w.agencies_source).toBeNull();
  });

  it('column-guard retries cleanly without agencies_source when the migration has not run yet', async () => {
    db.missingAgenciesSourceCol = true;
    const w = await post({ targetAgencies: ['HHS'] });
    expect(w.agencies).toEqual(['HHS']);
    expect(w).not.toHaveProperty('agencies_source');
  });

  it('confirmAuto-shaped body with agenciesSource: auto_seeded writes auto_seeded even on a brand-new row', async () => {
    db.settings = null;
    const w = await post({
      naicsCodes: ['541512'],
      precise: true,
      keywords: ['cloud'],
      targetAgencies: ['Department of Defense', 'Department of Veterans Affairs'],
      agenciesSource: 'auto_seeded',
      alertsEnabled: true,
      onboardingComplete: true,
    });
    expect(w.agencies).toEqual(['Department of Defense', 'Department of Veterans Affairs']);
    expect(w.agencies_source).toBe('auto_seeded');
  });

  it('ignores client body claiming agenciesSource: user_confirmed on unchanged auto-seeded agencies', async () => {
    db.settings = {
      ...db.settings,
      agencies: ['Department of the Navy', 'Defense Logistics Agency'],
      agencies_source: 'auto_seeded',
    };
    const w = await post({
      targetAgencies: ['Department of the Navy', 'Defense Logistics Agency'],
      agenciesSource: 'user_confirmed',
    });
    expect(w).not.toHaveProperty('agencies_source');
  });

  it('ignores client body claiming agenciesSource: user_confirmed when agencies are empty or auto-filled', async () => {
    seededAgencies = ['Department of the Navy', 'Defense Logistics Agency'];
    const wAuto = await post({
      naicsCodes: ['541512'],
      precise: true,
      agenciesSource: 'user_confirmed',
    });
    expect(wAuto.agencies_source).toBe('auto_seeded');

    db.writes = [];
    db.settings = { ...db.settings, agencies: [], agencies_source: null };
    const wEmpty = await post({
      targetAgencies: [],
      agenciesSource: 'user_confirmed',
    });
    expect(wEmpty).not.toHaveProperty('agencies_source');
  });

  it('an auto-seed never replaces a list confirmed while the seed was being derived (guard in the write)', async () => {
    seededAgencies = ['Department of Defense'];
    db.beforeWrite = () => {
      db.settings = { ...db.settings, agencies: ['Department of Health and Human Services'], agencies_source: 'user_confirmed' };
    };
    await post({ naicsCodes: ['541512'], precise: true });
    expect(db.settings!.agencies).toEqual(['Department of Health and Human Services']);
    expect(db.settings!.agencies_source).toBe('user_confirmed');
  });

  it('an onboarding auto-confirm never replaces a confirmed list or downgrades it', async () => {
    db.settings = { ...db.settings, agencies: ['Department of Health and Human Services'], agencies_source: 'user_confirmed' };
    await post({ targetAgencies: ['Department of Defense'], agenciesSource: 'auto_seeded' });
    expect(db.settings!.agencies).toEqual(['Department of Health and Human Services']);
    expect(db.settings!.agencies_source).toBe('user_confirmed');
  });

  describe('write-time column guard (#3596 Reviewer B P1/P2)', () => {
    const save = async () => {
      const { POST } = await import('./route');
      return POST(new NextRequest('http://localhost/api/app/profile', {
        method: 'POST',
        body: JSON.stringify({ email: EMAIL, targetAgencies: ['HHS'] }),
        headers: { 'content-type': 'application/json' },
      }));
    };

    it('pre-migration PGRST204 on the write + a 42703 probe: retries without agencies_source and saves', async () => {
      db.writeFailure = 'pgrst204';
      db.probeMissing = true;
      const res = await save();
      expect(res.status).toBe(200);
      expect(db.probes).toBe(1);
      expect(db.settings!.agencies).toEqual(['HHS']);
      expect(db.writes.some((w) => 'agencies_source' in w)).toBe(false);
    });

    it('post-migration stale-cache PGRST204 (the probe succeeds) fails loudly and never drops user_confirmed', async () => {
      db.writeFailure = 'pgrst204';
      db.settings = { ...db.settings, agencies: ['DHS'], agencies_source: 'user_confirmed' };
      const res = await save();
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect(db.probes).toBe(1);
      expect(db.writes).toEqual([]);
      expect(db.settings!.agencies).toEqual(['DHS']);
      expect(db.settings!.agencies_source).toBe('user_confirmed');
    });

    it.each(['permission', 'check'] as const)('a %s error never retries without agencies_source', async (failure) => {
      db.writeFailure = failure;
      db.probeMissing = true;
      const res = await save();
      expect(res.status).toBeGreaterThanOrEqual(500);
      expect(db.probes).toBe(0);
      expect(db.writes).toEqual([]);
    });
  });
});
