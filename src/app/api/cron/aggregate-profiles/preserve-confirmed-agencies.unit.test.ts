/**
 * REGRESSION (PR #3506 Finding 2 — discussion_r4950904327):
 * `/api/cron/aggregate-profiles` must NEVER overwrite `user_confirmed` agencies
 * (or downgrade `agencies_source`) with search-derived values.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { agencyConfirmOffer, keepsOtherAgencies, mergeKeepOtherAgencies } from '@/lib/profile/agency-confirmation';

type Row = Record<string, unknown>;

const state = {
  searchHistory: [] as Row[],
  settingsByEmail: new Map<string, Row>(),
  updates: [] as Array<{ email: string; payload: Row }>,
  inserts: [] as Row[],
  missingAgenciesSourceCol: false,
  settingsReadError: null as string | null,
  /** Runs once, just before the first settings update lands (a confirmation racing the cron). */
  beforeFirstUpdate: null as null | (() => void),
};

function makeBuilder(table: string) {
  let op: 'select' | 'update' | 'insert' = 'select';
  let selectCols = '';
  let eqEmail: string | null = null;
  let updatePayload: Row | null = null;
  let insertPayload: Row | null = null;
  let rangeBounds: [number, number] | null = null;
  let orFilter: string | null = null;

  const execute = () => {
    if (table === 'user_search_history') {
      let rows = state.searchHistory;
      if (eqEmail !== null) {
        rows = rows.filter((r) => r.user_email === eqEmail);
      }
      if (rangeBounds) {
        rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
      }
      return { data: rows, error: null };
    }

    if (table === 'user_notification_settings') {
      if (op === 'select') {
        if (state.missingAgenciesSourceCol && selectCols.includes('agencies_source')) {
          return {
            data: null,
            error: { message: 'column user_notification_settings.agencies_source does not exist' },
          };
        }
        if (state.settingsReadError) {
          return { data: null, error: { message: state.settingsReadError } };
        }
        const row = eqEmail ? state.settingsByEmail.get(eqEmail) ?? null : null;
        return { data: row ? { ...row } : null, error: null };
      }

      if (op === 'update' && eqEmail && updatePayload) {
        if (state.beforeFirstUpdate) {
          const hook = state.beforeFirstUpdate;
          state.beforeFirstUpdate = null;
          hook();
        }
        if (state.missingAgenciesSourceCol && (orFilter || 'agencies_source' in updatePayload)) {
          return { data: null, error: { message: 'column user_notification_settings.agencies_source does not exist' } };
        }
        const cur = state.settingsByEmail.get(eqEmail) ?? {};
        if (orFilter && cur.agencies_source === 'user_confirmed') return { data: null, error: null, count: 0 };
        state.updates.push({ email: eqEmail, payload: { ...updatePayload } });
        state.settingsByEmail.set(eqEmail, { ...cur, ...updatePayload });
        return { data: null, error: null, count: 1 };
      }

      if (op === 'insert' && insertPayload) {
        state.inserts.push({ ...insertPayload });
        if (typeof insertPayload.user_email === 'string') {
          state.settingsByEmail.set(insertPayload.user_email, { ...insertPayload });
        }
        return { data: null, error: null };
      }
    }

    return { data: null, error: null };
  };

  const b: Record<string, unknown> = {
    select: (cols = '*') => {
      selectCols = cols;
      return b;
    },
    eq: (col: string, val: string) => {
      if (col === 'user_email') eqEmail = val;
      return b;
    },
    or: (f: string) => {
      orFilter = f;
      return b;
    },
    gte: () => b,
    order: () => b,
    range: (from: number, to: number) => {
      rangeBounds = [from, to];
      return b;
    },
    update: (payload: Row) => {
      op = 'update';
      updatePayload = payload;
      return b;
    },
    insert: (payload: Row) => {
      op = 'insert';
      insertPayload = payload;
      return b;
    },
    single: async () => {
      const res = execute();
      if (!res.error && res.data === null) {
        return { data: null, error: { code: 'PGRST116', message: 'No rows found' } };
      }
      return res;
    },
    maybeSingle: async () => execute(),
    then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(execute()).then(resolve, reject),
  };

  return b;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (table: string) => makeBuilder(table) }),
}));
vi.mock('@/lib/cron/cron-request-auth', () => ({
  hasValidCronSecret: () => true,
}));
vi.mock('@/lib/cron-self-report', () => ({
  reportCronOutcome: async () => {},
}));

async function runAggregateProfiles() {
  const { GET } = await import('./route');
  const req = new NextRequest('http://localhost/api/cron/aggregate-profiles', {
    headers: { authorization: 'Bearer test-cron-secret' },
  });
  return GET(req);
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://fake.local';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-key';
  state.searchHistory = [];
  state.settingsByEmail = new Map();
  state.updates = [];
  state.inserts = [];
  state.missingAgenciesSourceCol = false;
  state.settingsReadError = null;
  state.beforeFirstUpdate = null;
});

describe('GET /api/cron/aggregate-profiles — preserves user_confirmed agencies', () => {
  it('never overwrites user_confirmed agencies or downgrades agencies_source with search-derived values', async () => {
    const email = 'confirmed@example.com';
    const nowIso = new Date().toISOString();
    state.searchHistory = [
      { user_email: email, search_type: 'agency', search_value: 'Department of Defense', tool: 'oh', created_at: nowIso },
      { user_email: email, search_type: 'agency', search_value: 'Department of Veterans Affairs', tool: 'oh', created_at: nowIso },
      { user_email: email, search_type: 'keyword', search_value: 'cybersecurity', tool: 'oh', created_at: nowIso },
      { user_email: email, search_type: 'naics', search_value: '541512', tool: 'oh', created_at: nowIso },
    ];
    state.settingsByEmail.set(email, {
      id: 'row-1',
      user_email: email,
      agencies: ['Department of Health and Human Services (HHS)'],
      agencies_source: 'user_confirmed',
    });

    const res = await runAggregateProfiles();
    expect(res.status).toBe(200);

    expect(state.updates).toHaveLength(1);
    const updatePayload = state.updates[0].payload;
    expect(updatePayload).not.toHaveProperty('agencies');
    expect(updatePayload).not.toHaveProperty('agencies_source');
    expect(updatePayload.keywords).toEqual(['cybersecurity']);

    const stored = state.settingsByEmail.get(email)!;
    expect(stored.agencies).toEqual(['Department of Health and Human Services (HHS)']);
    expect(stored.agencies_source).toBe('user_confirmed');
  });

  it('still updates agencies from search history when agencies_source is auto_seeded or null, without promoting provenance', async () => {
    const nowIso = new Date().toISOString();
    for (const [email, source] of [
      ['auto@example.com', 'auto_seeded'],
      ['legacy@example.com', null],
    ] as const) {
      state.searchHistory.push({
        user_email: email,
        search_type: 'agency',
        search_value: 'Department of Commerce',
        tool: 'oh',
        created_at: nowIso,
      });
      state.settingsByEmail.set(email, {
        id: `row-${email}`,
        user_email: email,
        agencies: ['Old Agency'],
        agencies_source: source,
      });
    }

    const res = await runAggregateProfiles();
    expect(res.status).toBe(200);

    for (const email of ['auto@example.com', 'legacy@example.com']) {
      const stored = state.settingsByEmail.get(email)!;
      expect(stored.agencies).toEqual(['Department of Commerce']);
      expect(stored.agencies_source).not.toBe('user_confirmed');
    }
  });

  it('pre-migration column guard retries without agencies_source when column does not exist yet', async () => {
    const email = 'premig@example.com';
    const nowIso = new Date().toISOString();
    state.missingAgenciesSourceCol = true;
    state.searchHistory = [
      { user_email: email, search_type: 'agency', search_value: 'NASA', tool: 'oh', created_at: nowIso },
    ];
    state.settingsByEmail.set(email, {
      id: 'row-premig',
      user_email: email,
      agencies: ['Old'],
    });

    const res = await runAggregateProfiles();
    expect(res.status).toBe(200);
    expect(state.settingsByEmail.get(email)?.agencies).toEqual(['NASA']);
  });

  it('fails closed on an unexpected settings read error instead of overwriting or inserting', async () => {
    const email = 'err@example.com';
    const nowIso = new Date().toISOString();
    state.settingsReadError = 'connection reset by peer';
    state.searchHistory = [
      { user_email: email, search_type: 'agency', search_value: 'Department of Defense', tool: 'oh', created_at: nowIso },
    ];
    state.settingsByEmail.set(email, {
      id: 'row-err',
      user_email: email,
      agencies: ['HHS'],
      agencies_source: 'user_confirmed',
    });

    const res = await runAggregateProfiles();
    expect(res.status).toBe(200);
    expect(state.updates).toHaveLength(0);
    expect(state.inserts).toHaveLength(0);
    expect(state.settingsByEmail.get(email)?.agencies).toEqual(['HHS']);
  });

  it('a list confirmed between the cron\'s read and its write is kept (the guard is in the write)', async () => {
    const email = 'race@example.com';
    const nowIso = new Date().toISOString();
    state.searchHistory = [
      { user_email: email, search_type: 'agency', search_value: 'Department of Defense', tool: 'oh', created_at: nowIso },
    ];
    state.settingsByEmail.set(email, { id: 'row-race', user_email: email, agencies: [], agencies_source: null });
    state.beforeFirstUpdate = () => {
      state.settingsByEmail.set(email, {
        ...state.settingsByEmail.get(email)!,
        agencies: ['Department of Health and Human Services'],
        agencies_source: 'user_confirmed',
      });
    };

    const res = await runAggregateProfiles();
    expect(res.status).toBe(200);
    const stored = state.settingsByEmail.get(email)!;
    expect(stored.agencies).toEqual(['Department of Health and Human Services']);
    expect(stored.agencies_source).toBe('user_confirmed');
  });

  it('never retries without the guard when the column exists and the guarded write fails', async () => {
    const email = 'guard-err@example.com';
    const nowIso = new Date().toISOString();
    state.searchHistory = [
      { user_email: email, search_type: 'agency', search_value: 'Department of Defense', tool: 'oh', created_at: nowIso },
    ];
    state.settingsByEmail.set(email, { id: 'row-g', user_email: email, agencies: ['Old'], agencies_source: null });
    // The read saw the column; then every write that names it fails with an error that
    // MENTIONS agencies_source but is not a missing column (e.g. a check constraint).
    state.beforeFirstUpdate = () => { state.missingAgenciesSourceCol = true; };

    const res = await runAggregateProfiles();
    expect(res.status).toBe(200);
    expect(state.settingsByEmail.get(email)!.agencies).toEqual(['Old']);
    expect(state.updates.some((u) => 'agencies' in u.payload)).toBe(false);
  });
});

describe('GET /api/cron/aggregate-profiles — preserves customer decisions in aggregated_profile', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-22T12:00:00.000Z')); });
  afterEach(() => { vi.useRealTimers(); });

  const searchFor = (email: string) => [
    { user_email: email, search_type: 'agency', search_value: 'Department of Defense', tool: 'oh', created_at: new Date().toISOString() },
    { user_email: email, search_type: 'keyword', search_value: 'cybersecurity', tool: 'oh', created_at: new Date().toISOString() },
  ];

  it('"Keep showing others too" survives nightly aggregation and the customer is not re-asked', async () => {
    const email = 'others@example.com';
    const decided = mergeKeepOtherAgencies({ alert_mode: 'focused', naics_priorities: { '541512': 'primary' } }, '2026-12-22T00:00:00.000Z');
    state.searchHistory = searchFor(email);
    state.settingsByEmail.set(email, {
      id: 'row-others', user_email: email, agencies: ['Department of Defense'], agencies_source: null,
      aggregated_profile: { ...decided, typed_code_decisions: { rejected: ['484121'] }, agencies: ['Old signal'] },
    });
    const control = 'control@example.com';
    state.searchHistory.push(...searchFor(control));
    state.settingsByEmail.set(control, { id: 'row-control', user_email: control, agencies: ['Department of Defense'], agencies_source: null, aggregated_profile: {} });

    const res = await runAggregateProfiles();
    expect(res.status).toBe(200);

    const stored = state.settingsByEmail.get(email)!;
    const profile = stored.aggregated_profile as Record<string, unknown>;
    expect(keepsOtherAgencies(profile)).toBe(true);
    expect(profile.agency_list_decision).toEqual({ keep_others: true, updated_at: '2026-12-22T00:00:00.000Z' });
    expect(profile.typed_code_decisions).toEqual({ rejected: ['484121'] });
    expect(profile.alert_mode).toBe('focused');
    expect(profile.naics_priorities).toEqual({ '541512': 'primary' });
    expect(profile.keywords).toEqual(['cybersecurity']);
    expect(profile.agencies).toEqual(['Department of Defense']);
    expect(agencyConfirmOffer(stored)).toBeNull();

    // Control: without the decision the same row IS asked, so the null above is the decision, not the data.
    expect(agencyConfirmOffer(state.settingsByEmail.get(control)!)).not.toBeNull();
  });
});
