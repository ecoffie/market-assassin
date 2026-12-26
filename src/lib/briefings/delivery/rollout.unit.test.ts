/**
 * REGRESSION (#3596 Reviewer B, P2): fetchBriefingAudienceCandidates retried the audience query
 * WITHOUT agencies_source on ANY error whose message named the column (permission denied 42501,
 * a check constraint, a stale PostgREST schema cache). The retried rows carry no provenance, so a
 * customer's confirmed list stopped being a hard filter and search-derived
 * aggregated_profile.agencies leaked into their briefing targeting.
 *
 * Only a genuine missing column (Postgres 42703, before the migration) may drop provenance.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@vercel/kv', () => ({
  kv: { get: vi.fn(async () => null), set: vi.fn(), del: vi.fn(), mget: vi.fn(async () => []) },
}));

import { fetchBriefingAudienceCandidates } from './rollout';

type Err = { code?: string; message: string };

const NOT_MISSING: Array<[string, Err]> = [
  ['permission denied (42501)', { code: '42501', message: 'permission denied for column agencies_source of relation user_notification_settings' }],
  ['stale schema cache (PGRST204)', { code: 'PGRST204', message: "Could not find the 'agencies_source' column of 'user_notification_settings' in the schema cache" }],
  ['check constraint (23514)', { code: '23514', message: 'new row violates check constraint "user_notification_settings_agencies_source_check"' }],
];
const MISSING: Err = { code: '42703', message: 'column user_notification_settings.agencies_source does not exist' };

const ROW = {
  user_email: 'hhs-only@example.com',
  naics_codes: ['541512'],
  keywords: [],
  agencies: ['Department of Health and Human Services (HHS)'],
  location_states: [],
  business_type: null,
  timezone: 'America/New_York',
  sms_enabled: false,
  phone_number: null,
  aggregated_profile: { agencies: ['Department of Defense'] },
  briefings_enabled: true,
};

const state = { sourceError: null as Err | null, selects: [] as string[] };

function fakeSupabase() {
  return {
    from(table: string) {
      let cols = '';
      const q: Record<string, unknown> = {};
      for (const m of ['eq', 'in', 'order', 'range']) q[m] = () => q;
      q.select = (c: string) => {
        cols = c;
        if (table === 'user_notification_settings') state.selects.push(c);
        return q;
      };
      q.then = (resolve: (v: unknown) => unknown) => {
        if (table !== 'user_notification_settings') return resolve({ data: [], error: null });
        if (cols.includes('agencies_source')) {
          return resolve(state.sourceError
            ? { data: null, error: state.sourceError }
            : { data: [{ ...ROW, agencies_source: 'user_confirmed' }], error: null });
        }
        return resolve({ data: [ROW], error: null });
      };
      return q;
    },
  } as never;
}

const withoutSource = () => state.selects.filter((c) => !c.includes('agencies_source'));

beforeEach(() => {
  state.sourceError = null;
  state.selects = [];
});

describe('fetchBriefingAudienceCandidates — only a missing column drops agencies_source', () => {
  it.each(NOT_MISSING)('%s is NOT a missing column: no retry without provenance, the error surfaces', async (_name, err) => {
    state.sourceError = err;
    await expect(fetchBriefingAudienceCandidates(fakeSupabase())).rejects.toMatchObject({ code: err.code });
    expect(withoutSource()).toEqual([]);
  });

  it('a genuinely missing column (pre-migration) still retries without it', async () => {
    state.sourceError = MISSING;
    await fetchBriefingAudienceCandidates(fakeSupabase()).catch(() => undefined);
    expect(withoutSource().length).toBeGreaterThan(0);
  });
});
