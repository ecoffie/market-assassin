/**
 * #3093 item 2: during a private-registry outage every address reads "campaign-excluded", so the queue is empty.
 * The preview must report that as UNKNOWN (null), never as 0 eligible, and execute must send nothing and say why.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({ available: true }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      const rows = table === 'user_notification_settings'
        ? [{ user_email: 'zero@example.com', naics_codes: ['541512', '541611', '541330', '541990', '561210'] }]
        : [];
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'gte', 'in']) q[m] = () => q;
      q.range = async () => ({ data: rows });
      return q;
    },
  }),
}));
vi.mock('@/lib/cron/cron-request-auth', () => ({ authorizeCronRequest: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/mindy/account-setup', () => ({ sendZeroAlertNudge: vi.fn(async () => ({ linkType: 'magic' })) }));
vi.mock('@/lib/mindy/campaign-exclusions', () => ({
  privateRegistriesAvailable: () => h.available,
  isCampaignExcludedEmail: () => !h.available,
}));

const { GET } = await import('./route');
const setup = await import('@/lib/mindy/account-setup');
const call = (q = '') => GET(new NextRequest(`https://x.test/api/cron/zero-alert-nudge${q}`));

beforeEach(() => {
  h.available = true;
  vi.clearAllMocks();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://sb.test');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'k');
});
afterEach(() => vi.unstubAllEnvs());

describe('zero-alert nudge with the private registry', () => {
  it('registry available: the preview counts the eligible user', async () => {
    const body = await (await call()).json();
    expect(body).toMatchObject({ mode: 'preview', eligibleZeroAlertPrefilled: 1, wouldSendThisRun: 1 });
  });

  it('registry unavailable: the preview reports UNKNOWN (null), not 0', async () => {
    h.available = false;
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.eligibleZeroAlertPrefilled).toBeNull();
    expect(body.eligibleUnknownReason).toBe('private_account_registry_unavailable');
    expect(body.wouldSendThisRun).toBe(0);
  });

  it('registry unavailable: execute sends nothing and answers 503', async () => {
    h.available = false;
    const res = await call('?mode=execute');
    expect(res.status).toBe(503);
    expect((await res.json()).sent).toBe(0);
    expect(vi.mocked(setup.sendZeroAlertNudge)).not.toHaveBeenCalled();
  });

  it('registry unavailable: answers before any database work (a DB outage cannot hide it)', async () => {
    h.available = false;
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    const sb = await import('@supabase/supabase-js');
    const spy = vi.spyOn(sb, 'createClient');
    const res = await call('?mode=execute');
    expect(res.status).toBe(503);
    expect(spy).not.toHaveBeenCalled();
  });
});
