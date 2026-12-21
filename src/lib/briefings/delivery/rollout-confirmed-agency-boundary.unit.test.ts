/**
 * REGRESSION (PR #3506 Finding 1 — discussion_r4950904306):
 * When a user's `agencies_source === 'user_confirmed'`, the briefing audience
 * builder must build `agencies` exclusively from the customer-selected
 * `row.agencies` — never unioning inferred `aggregated_profile.agencies`
 * (which would attach `user_confirmed` provenance to excluded agencies like DoD).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@vercel/kv', () => ({
  kv: { get: vi.fn(async () => null), set: vi.fn(), del: vi.fn(), mget: vi.fn(async () => []) },
}));

import { fetchBriefingAudienceCandidates } from './rollout';
import { filterByProfileAgencies } from '@/lib/alerts/agency-match';

function fakeSupabase(tables: Record<string, unknown[]>) {
  return {
    from(table: string) {
      let range: [number, number] = [0, 999];
      const builder: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'order']) builder[m] = () => builder;
      builder.range = (from: number, to: number) => {
        range = [from, to];
        return builder;
      };
      builder.then = (resolve: (v: unknown) => unknown) =>
        resolve({ data: (tables[table] || []).slice(range[0], range[1] + 1), error: null });
      return builder;
    },
  } as never;
}

describe('fetchBriefingAudienceCandidates — confirmed agency boundary excludes inferred aggregated agencies', () => {
  afterEach(() => vi.restoreAllMocks());

  it('does NOT union aggregated_profile.agencies when agencies_source is user_confirmed (HHS-only excludes DoD)', async () => {
    const sb = fakeSupabase({
      user_notification_settings: [
        {
          user_email: 'hhs-only@example.com',
          naics_codes: ['541512'],
          keywords: [],
          agencies: ['Department of Health and Human Services (HHS)'],
          agencies_source: 'user_confirmed',
          location_states: [],
          business_type: null,
          timezone: 'America/New_York',
          sms_enabled: false,
          phone_number: null,
          aggregated_profile: {
            naics_codes: ['541511'],
            agencies: ['Department of Defense', 'Department of Veterans Affairs'],
            keywords: ['cloud'],
          },
          briefings_enabled: true,
        },
      ],
      customer_classifications: [
        { email: 'hhs-only@example.com', briefings_access: 'lifetime', briefings_expiry: null },
      ],
    });

    const candidates = await fetchBriefingAudienceCandidates(sb);
    expect(candidates).toHaveLength(1);
    const user = candidates[0];
    expect(user.agencies_source).toBe('user_confirmed');
    expect(user.agencies).toEqual(['Department of Health and Human Services (HHS)']);
    expect(user.agencies).not.toContain('Department of Defense');
    expect(user.agencies).not.toContain('Department of Veterans Affairs');

    // Downstream briefing filter must reject DoD and keep HHS.
    const filtered = filterByProfileAgencies(
      [
        { id: 'dod-1', department: 'DEPT OF DEFENSE', subTier: 'DEPT OF THE NAVY' },
        { id: 'hhs-1', department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF', subTier: 'NIH' },
      ],
      user.agencies,
      (r) => ({ department: r.department, subTier: r.subTier }),
      { agenciesSource: user.agencies_source },
    );
    expect(filtered.applied).toBe(true);
    expect(filtered.rows.map((r) => r.id)).toEqual(['hhs-1']);
  });

  it('still unions aggregated_profile.agencies when agencies_source is auto_seeded or null (non-confirmed)', async () => {
    const sb = fakeSupabase({
      user_notification_settings: [
        {
          user_email: 'auto@example.com',
          naics_codes: ['541512'],
          keywords: [],
          agencies: ['HHS'],
          agencies_source: 'auto_seeded',
          location_states: [],
          business_type: null,
          timezone: 'America/New_York',
          sms_enabled: false,
          phone_number: null,
          aggregated_profile: { agencies: ['Department of Defense'] },
          briefings_enabled: true,
        },
        {
          user_email: 'legacy@example.com',
          naics_codes: ['541512'],
          keywords: [],
          agencies: ['HHS'],
          agencies_source: null,
          location_states: [],
          business_type: null,
          timezone: 'America/New_York',
          sms_enabled: false,
          phone_number: null,
          aggregated_profile: { agencies: ['Department of Defense'] },
          briefings_enabled: true,
        },
      ],
      customer_classifications: [
        { email: 'auto@example.com', briefings_access: 'lifetime', briefings_expiry: null },
        { email: 'legacy@example.com', briefings_access: 'lifetime', briefings_expiry: null },
      ],
    });

    const candidates = await fetchBriefingAudienceCandidates(sb);
    const byEmail = new Map(candidates.map((c) => [c.email, c]));
    expect(byEmail.get('auto@example.com')?.agencies).toEqual(['HHS', 'Department of Defense']);
    expect(byEmail.get('auto@example.com')?.agencies_source).toBe('auto_seeded');
    expect(byEmail.get('legacy@example.com')?.agencies).toEqual(['HHS', 'Department of Defense']);
    expect(byEmail.get('legacy@example.com')?.agencies_source).toBeNull();
  });
});
