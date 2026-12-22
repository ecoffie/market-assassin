/**
 * The confirmed-agency boundary is a CANONICAL-engine input only (Reviewer B on #3642). Through the REAL route handler,
 * with a scope=profile search whose owner confirmed agencies and a FAILING pairs view:
 *   - legacy (the env rollback): the pairs view is never read and the search is evaluated, never profile_query_failed;
 *   - canonical: the search is skipped as profile_query_failed (never emailed the unbounded market).
 * Supabase and sendEmail are recording fakes. No production data, no email.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
const state = {
  tables: [] as string[],
  searches: [] as Row[],
  profile: {} as Row,
  pairsFail: true,
};
const CONFIRMED_NIST = { naics_codes: ['541512'], location_states: [], agencies: ['NIST'], agencies_source: 'user_confirmed' };

function builder(table: string) {
  state.tables.push(table);
  const b: Record<string, unknown> = {};
  const proxy: Record<string, unknown> = new Proxy(b, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return () => proxy;
    },
  });
  b.maybeSingle = () => Promise.resolve(table === 'user_notification_settings'
    ? { data: state.profile, error: null }
    : { data: null, error: null });
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
    if (table === 'sam_active_agency_pairs') {
      return Promise.resolve(state.pairsFail
        ? { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }
        : { data: [{ department: 'COMMERCE, DEPARTMENT OF', sub_tier: 'NATIONAL INSTITUTE OF STANDARDS AND TECHNOLOGY' }], error: null }).then(resolve, reject);
    }
    if (table === 'saved_searches') return Promise.resolve({ data: state.searches, error: null, count: 1 }).then(resolve, reject);
    return Promise.resolve({ data: [], error: null, count: 0 }).then(resolve, reject);
  };
  return proxy;
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => builder(t) }) }));
vi.mock('@/lib/cron-self-report', async (importOriginal) => ({
  cronOutcomeHttpStatus: (await importOriginal<typeof import('@/lib/cron-self-report')>()).cronOutcomeHttpStatus,
  reportCronOutcome: vi.fn(async () => undefined),
}));
vi.mock('@/lib/send-email', () => ({ sendEmail: vi.fn(async () => true) }));

const { GET } = await import('./route');
const { resetAgencyPairsCache } = await import('@/lib/opportunities/profile-agency-boundary');
const withFilters = (filters: Row) => { state.searches = state.searches.map((r) => ({ ...r, filters })); };
const dispatch = async () => (await GET(new NextRequest('https://x/api/cron/saved-search-alerts?limit=50', { headers: { 'x-cron-dispatch': '1' } }))).json();

// A fixed clock: the search was last alerted the day before "now".
const NOW = new Date('2026-12-22T12:00:00Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  state.tables = [];
  state.profile = CONFIRMED_NIST;
  state.pairsFail = true;
  resetAgencyPairsCache();
  state.searches = [{
    id: '4651ee1d-0000-4000-8000-0000000000aa', user_email: 'customer@example.com', name: 'My market', mode: 'open',
    filters: { scope: 'profile' }, alert_frequency: 'daily', last_seen_notice_ids: [], total_alerts_sent: 0, last_alerted_at: '2026-12-21T11:00:00Z',
  }];
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('saved-search-alerts: the agency boundary belongs to the canonical engine', () => {
  it('legacy (rollback): the pairs view is never read and a failing view never stops the alert', async () => {
    vi.stubEnv('SAVED_SEARCH_OPEN_CANONICAL', '');
    const body = await dispatch();
    expect(state.tables).not.toContain('sam_active_agency_pairs');
    expect(body.failuresByClass?.profile_query_failed).toBeUndefined();
  });

  it('canonical: a boundary that cannot be built skips the search (profile_query_failed), never the unbounded market', async () => {
    vi.stubEnv('SAVED_SEARCH_OPEN_CANONICAL', 'true');
    const body = await dispatch();
    expect(state.tables).toContain('sam_active_agency_pairs');
    expect(body.failuresByClass?.profile_query_failed).toBeGreaterThan(0);
  });
});

describe('saved-search-alerts: the boundary is read only when it would apply (Codex on #3642)', () => {
  it('canonical, a saved agency pick replaces the boundary: the failing view is never read and the search is not failed', async () => {
    vi.stubEnv('SAVED_SEARCH_OPEN_CANONICAL', 'true');
    withFilters({ scope: 'profile', agency: 'NASA' });
    const body = await dispatch();
    expect(state.tables).not.toContain('sam_active_agency_pairs');
    expect(body.failuresByClass?.profile_query_failed).toBeUndefined();
  });

  it('canonical, a confirmed-agency-only profile (no NAICS) is a bounded market: evaluated, not skipped', async () => {
    vi.stubEnv('SAVED_SEARCH_OPEN_CANONICAL', 'true');
    state.profile = { ...CONFIRMED_NIST, naics_codes: [] };
    state.pairsFail = false;
    const body = await dispatch();
    expect(state.tables).toContain('sam_active_agency_pairs');
    expect(state.tables).toContain('sam_opportunities');
    expect(body.skippedNoProfile ?? 0).toBe(0);
    expect(body.failuresByClass?.profile_query_failed).toBeUndefined();
  });

  it('canonical, no NAICS and no applied boundary: still skipped as before', async () => {
    vi.stubEnv('SAVED_SEARCH_OPEN_CANONICAL', 'true');
    state.profile = { naics_codes: [], location_states: [], agencies: ['NIST'], agencies_source: 'auto_seeded' };
    const body = await dispatch();
    expect(body.skippedNoProfile).toBeGreaterThan(0);
    expect(state.tables).not.toContain('sam_opportunities');
  });

  it('legacy, a confirmed-agency-only profile: unchanged, skipped as before', async () => {
    vi.stubEnv('SAVED_SEARCH_OPEN_CANONICAL', '');
    state.profile = { ...CONFIRMED_NIST, naics_codes: [] };
    const body = await dispatch();
    expect(state.tables).not.toContain('sam_active_agency_pairs');
    expect(body.skippedNoProfile).toBeGreaterThan(0);
  });
});
