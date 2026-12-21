/**
 * REGRESSION (PR #3506 Finding 2 — discussion_r4950904327):
 * `/api/cron/aggregate-profiles` must NEVER overwrite `user_confirmed` agencies
 * (or downgrade `agencies_source`) with search-derived values.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown>;

const state = {
  searchHistory: [] as Row[],
  settingsByEmail: new Map<string, Row>(),
  updates: [] as Array<{ email: string; payload: Row }>,
  inserts: [] as Row[],
  missingAgenciesSourceCol: false,
  settingsReadError: null as string | null,
};

function makeBuilder(table: string) {
  let op: 'select' | 'update' | 'insert' = 'select';
  let selectCols = '';
  let eqEmail: string | null = null;
  let updatePayload: Row | null = null;
  let insertPayload: Row | null = null;
  let rangeBounds: [number, number] | null = null;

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
        state.updates.push({ email: eqEmail, payload: { ...updatePayload } });
        const cur = state.settingsByEmail.get(eqEmail) ?? {};
        state.settingsByEmail.set(eqEmail, { ...cur, ...updatePayload });
        return { data: null, error: null };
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
});
