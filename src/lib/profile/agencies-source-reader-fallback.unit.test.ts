/**
 * REGRESSION (#3596 Reviewer B, P2): the readers of the confirmed-agency boundary retried
 * WITHOUT agencies_source on ANY error that named the column (a permission error 42501, a
 * stale PostgREST schema cache PGRST204). The retried row has no provenance, so a customer's
 * confirmed list stopped being a hard filter and search-derived aggregated_profile.agencies
 * leaked into their briefings, feed and best-fit card.
 *
 * Only a genuine missing column (Postgres 42703, pre-migration) may drop provenance.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@vercel/kv', () => ({
  kv: { get: vi.fn(async () => null), set: vi.fn(), del: vi.fn(), mget: vi.fn(async () => []) },
}));

type Row = Record<string, unknown>;
type Err = { code?: string; message: string };

const NOT_MISSING: Array<[string, Err]> = [
  ['permission denied (42501)', { code: '42501', message: 'permission denied for column agencies_source of relation user_notification_settings' }],
  ['stale schema cache (PGRST204)', { code: 'PGRST204', message: "Could not find the 'agencies_source' column of 'user_notification_settings' in the schema cache" }],
  ['check constraint (23514)', { code: '23514', message: 'new row violates check constraint "user_notification_settings_agencies_source_check"' }],
];
const MISSING: Err = { code: '42703', message: 'column user_notification_settings.agencies_source does not exist' };

const SETTINGS_ROW: Row = {
  user_email: 'hhs-only@example.com',
  naics_codes: ['541512'],
  keywords: ['cloud migration'],
  psc_codes: [],
  agencies: ['Department of Health and Human Services (HHS)'],
  agencies_source: 'user_confirmed',
  location_states: [],
  business_type: null,
  set_aside_preferences: [],
  timezone: 'America/New_York',
  sms_enabled: false,
  phone_number: null,
  aggregated_profile: { agencies: ['Department of Defense'] },
  briefings_enabled: true,
};

const state = {
  sourceError: null as Err | null,
  selects: [] as string[],
};

function fakeClient() {
  return {
    from(table: string) {
      let cols = '';
      const q: Record<string, unknown> = {};
      for (const m of ['eq', 'or', 'gte', 'lte', 'order', 'in', 'like', 'ilike', 'is', 'limit', 'range', 'not', 'neq']) {
        q[m] = () => q;
      }
      q.select = (c: string) => {
        cols = c;
        if (table === 'user_notification_settings') state.selects.push(c);
        return q;
      };
      const result = () => {
        if (table !== 'user_notification_settings') return { data: [], error: null };
        if (cols.includes('agencies_source')) {
          return state.sourceError ? { data: null, error: state.sourceError } : { data: [SETTINGS_ROW], error: null };
        }
        const { agencies_source: _omit, ...rest } = SETTINGS_ROW;
        void _omit;
        return { data: [rest], error: null };
      };
      q.maybeSingle = async () => {
        const r = result();
        return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error };
      };
      q.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(result()).then(resolve, reject);
      return q;
    },
  };
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => fakeClient() }));
vi.mock('@/lib/two-factor-session', () => ({ requireMIAuthSession: () => ({ ok: true }) }));
vi.mock('@/lib/app/workspace', () => ({
  resolveActiveWorkspace: async () => ({ workspaceId: '', asClient: false }),
  clientNotificationEmail: (id: string) => `${id}@clients.example.com`,
}));
vi.mock('@/lib/mindy/feedback-scoring', () => ({
  getMindyFeedbackSignals: async () => undefined,
  scoreOpportunityWithMindyFeedback: () => ({ adjustment: 0, reasons: [] }),
}));

const withoutSource = () => state.selects.filter((c) => !c.includes('agencies_source'));

beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://fake.local';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-key';
});

beforeEach(() => {
  state.sourceError = null;
  state.selects = [];
});

describe('briefing audience (rollout.ts)', () => {
  it.each(NOT_MISSING)('%s is NOT a missing column: no retry without provenance, the error surfaces', async (_n, err) => {
    const { fetchBriefingAudienceCandidates } = await import('@/lib/briefings/delivery/rollout');
    state.sourceError = err;
    await expect(fetchBriefingAudienceCandidates(fakeClient() as never)).rejects.toMatchObject({ code: err.code });
    expect(withoutSource()).toEqual([]);
  });

  it('a genuinely missing column (pre-migration) still retries without it', async () => {
    const { fetchBriefingAudienceCandidates } = await import('@/lib/briefings/delivery/rollout');
    state.sourceError = MISSING;
    await fetchBriefingAudienceCandidates(fakeClient() as never).catch(() => undefined);
    expect(withoutSource().length).toBeGreaterThan(0);
  });
});

describe('GET /api/app/opportunities', () => {
  it.each(NOT_MISSING)('%s: the profile is not re-read without provenance', async (_n, err) => {
    const { GET } = await import('@/app/api/app/opportunities/route');
    state.sourceError = err;
    await GET(new NextRequest('http://localhost/api/app/opportunities?email=hhs-only@example.com&limit=5'));
    expect(withoutSource()).toEqual([]);
  });

  it('a genuinely missing column still retries without it', async () => {
    const { GET } = await import('@/app/api/app/opportunities/route');
    state.sourceError = MISSING;
    await GET(new NextRequest('http://localhost/api/app/opportunities?email=hhs-only@example.com&limit=5'));
    expect(withoutSource().length).toBeGreaterThan(0);
  });
});

describe('GET /api/app/hot-opportunity', () => {
  it.each(NOT_MISSING)('%s: the profile is not re-read without provenance', async (_n, err) => {
    const { GET } = await import('@/app/api/app/hot-opportunity/route');
    state.sourceError = err;
    await GET(new NextRequest('http://localhost/api/app/hot-opportunity?email=hhs-only@example.com'));
    expect(withoutSource()).toEqual([]);
  });

  it('a genuinely missing column still retries without it', async () => {
    const { GET } = await import('@/app/api/app/hot-opportunity/route');
    state.sourceError = MISSING;
    await GET(new NextRequest('http://localhost/api/app/hot-opportunity?email=hhs-only@example.com'));
    expect(withoutSource().length).toBeGreaterThan(0);
  });
});
