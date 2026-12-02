import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  opportunities: vi.fn(),
  summary: vi.fn(),
  send: vi.fn(),
  weeklyTemplate: vi.fn(),
  awards: vi.fn(),
  liveSam: vi.fn(),
}));
const profile = { user_email: 'fixture@example.test', naics_codes: ['541512'], keywords: [], agencies: [] };
const audience = { ...profile, email: profile.user_email };
const queryError = { code: '57014', message: 'statement timeout' };
const failedMarket = { opportunities: [], totalRecords: 0, queryStatus: 'error', queryError };

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock('@/lib/supabase/server-clients', () => ({ getReadClient: () => ({ from: mocks.from }) }));
vi.mock('@/lib/cron/cron-request-auth', () => ({
  authorizeCronRequest: async () => ({ ok: true }),
  hasValidCronSecret: () => true,
}));
vi.mock('@/lib/briefings/delivery/rollout', () => ({
  resolveBriefingAudience: async () => ({ users: [audience] }),
  recordBriefingProgramDelivery: vi.fn(),
}));
vi.mock('@/lib/briefings/pipelines/sam-gov', () => ({
  fetchSamOpportunitiesFromCache: mocks.opportunities,
  fetchSamOpportunityNoticeSummaryFromCache: mocks.summary,
  fetchSamOpportunities: mocks.liveSam,
}));
vi.mock('@/lib/send-email', () => ({ sendEmail: mocks.send }));
vi.mock('@/lib/briefings/weekly-contracts', () => ({
  fetchContractsForProfile: async () => [{ contractId: 'fixture-award' }],
}));
vi.mock('@/lib/briefings/delivery/weekly-briefing-generator', () => ({
  generateWeeklyDeepDiveFromContracts: mocks.weeklyTemplate,
}));
vi.mock('@/lib/tool-errors', () => ({
  logToolError: async () => {},
  recordToolSuccess: async () => {},
  ToolNames: { BRIEFINGS: 'briefings' },
  ErrorTypes: { EMAIL_FAILURE: 'email_failure' },
}));
vi.mock('@/lib/mindy/feedback-scoring', () => ({ getMindyFeedbackSignals: async () => [] }));
vi.mock('@/lib/engagement', () => ({ createEmailTrackingToken: vi.fn() }));
vi.mock('@/lib/alerts/save-profile-identity', () => ({
  resolveSaveProfileIdentity: async () => ({ kind: 'verified', email: profile.user_email }),
  SIGN_IN_REQUIRED: { code: 'sign_in_required', error: 'Sign in' },
}));
vi.mock('@/lib/signup-events', () => ({
  logSignupEvent: async () => {},
  logSignupCompleted: async () => {},
  logSignupFailed: async () => {},
  logExistingAccountRedirect: async () => {},
  SignupEventType: { SIGNUP_STARTED: 'signup_started' },
  SignupStep: { EMAIL: 'email', DELIVERY: 'delivery' },
  extractIpAddress: () => null,
  extractUserAgent: () => null,
}));
vi.mock('@/lib/briefings/access', () => ({ grantBriefingsAccess: vi.fn() }));
vi.mock('@/lib/api-auth', () => ({
  verifyClaimedIdentity: async () => ({ status: 'verified', email: profile.user_email }),
  verifyMIAccess: async () => ({ tier: 'pro' }),
  identityFailureResponse: vi.fn(),
}));
vi.mock('@/lib/app/workspace', () => ({ resolveActiveWorkspace: async () => ({ asClient: false }), clientNotificationEmail: vi.fn() }));
vi.mock('@/lib/auth-observability', () => ({ observeProGateIdentity: vi.fn() }));
vi.mock('@/lib/entitlements/shadow', () => ({ shadowEntitlement: vi.fn() }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class FixtureAnthropic {} }));

type Row = Record<string, unknown>;
const writes: Array<{ table: string; row: Row }> = [];
let logRows: Row[];
let logReads: number;
let failLogRead: number | undefined;
function tableQuery(table: string) {
  let write: Row | undefined;
  let statuses: string[] = [];
  const result = (single: boolean) => {
    if (write) {
      writes.push({ table, row: write });
      if (table === 'briefing_log') logRows = [write];
      return { data: write, error: null };
    }
    if (table === 'briefing_log') {
      logReads++;
      return logReads === failLogRead
        ? { data: null, error: { message: 'fixture delivery log unavailable' } }
        : { data: logRows.filter((row) => statuses.includes(String(row.delivery_status))), error: null };
    }
    if (table === 'user_notification_settings') return { data: single ? profile : [profile], error: null };
    return { data: [], error: null };
  };
  const query = {
    select: () => query,
    eq: () => query,
    in: (_key: string, values: string[]) => { statuses = values; return query; },
    gt: () => query,
    lte: () => query,
    is: () => query,
    lt: () => query,
    or: () => query,
    order: () => query,
    limit: () => query,
    upsert: (row: Row) => { write = row; return query; },
    update: (row: Row) => { write = row; return query; },
    single: async () => result(true),
    maybeSingle: async () => result(true),
    then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(result(false)).then(resolve, reject),
  };
  return query;
}

const request = (path = '', init?: RequestInit) => new NextRequest('http://localhost/' + path, init);

beforeAll(() => {
  vi.stubEnv('ADMIN_PASSWORD', 'fixture-admin');
  vi.stubEnv('BRIEFING_ANTHROPIC_API_KEY', 'fixture-llm');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'fixture-db');
  vi.stubEnv('SAM_API_KEY', '');
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  vi.resetAllMocks();
  writes.length = 0;
  logRows = [];
  logReads = 0;
  failLogRead = undefined;
  mocks.from.mockImplementation(tableQuery);
  mocks.rpc.mockResolvedValue({ error: null });
  mocks.opportunities.mockResolvedValue(failedMarket);
  mocks.summary.mockResolvedValue({ totalMatched: 0, complete: false });
  mocks.send.mockResolvedValue({ success: true });
  mocks.weeklyTemplate.mockResolvedValue({ opportunities: [{}], teamingPlays: [] });
  mocks.awards.mockImplementation(async () => Response.json({ results: [] }));
  vi.stubGlobal('fetch', mocks.awards);
});
afterEach(() => vi.restoreAllMocks());

describe('SAM cache caller failure contract', () => {
  it.each(['open search', 'notice summary'])('daily fast briefings records a failed %s and queues a retry', async (source) => {
    if (source === 'notice summary') mocks.opportunities.mockResolvedValue({ opportunities: [], queryStatus: 'ok' });
    const { GET } = await import('@/app/api/cron/send-briefings-fast/route');
    const response = await GET(request('?test=true'));
    expect(await response.json()).toMatchObject({ briefingsFailed: 1, briefingsSkipped: 0, noOpportunitiesCount: 0 });
    expect(writes).toContainEqual({ table: 'briefing_log', row: expect.objectContaining({
      delivery_status: 'failed', error_message: expect.stringMatching(/^open_search_failed:/),
    }) });
    expect(mocks.rpc).toHaveBeenCalledWith('queue_briefing_retry', expect.objectContaining({
      p_user_email: profile.user_email, p_failure_reason: expect.stringMatching(/^open_search_failed:/),
    }));
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('keeps a weekly profile pending when the notice summary is incomplete', async () => {
    const { GET } = await import('@/app/api/cron/precompute-weekly-briefings/route');
    const response = await GET(request('?test=true'));
    expect(await response.json()).toMatchObject({ templatesFailed: 1, templatesGenerated: 0, templatesRemaining: 1 });
    expect(writes).toEqual([]);
    expect(mocks.weeklyTemplate).not.toHaveBeenCalled();
  });

  it('saves the alert profile without sending a false welcome result', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { POST } = await import('@/app/api/alerts/save-profile/route');
    const response = await POST(request('api/alerts/save-profile', {
      method: 'POST',
      body: JSON.stringify({ email: profile.user_email, naicsCodes: profile.naics_codes, source: 'free-signup' }),
    }));
    expect(await response.json()).toMatchObject({ success: true });
    expect(writes).toContainEqual({ table: 'user_notification_settings', row: expect.objectContaining({ user_email: profile.user_email }) });
    expect(mocks.opportunities).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith('[Alerts] Welcome email failed:', expect.objectContaining({ message: 'open_search_failed:57014 statement timeout' }));
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each(['returned error', 'thrown error'])('returns an unavailable dossier on %s', async (kind) => {
    if (kind === 'thrown error') mocks.opportunities.mockRejectedValueOnce(new Error('statement timeout'));
    const { GET } = await import('@/app/api/app/market-dossier/route');
    const response = await GET(request('api/app/market-dossier?email=' + profile.user_email));
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({ success: false, code: 'open_search_unavailable' });
    expect(body).not.toHaveProperty('opportunities');
  });

  it('reports the admin send-all cache failure without any send or live fetch', async () => {
    const { GET } = await import('@/app/api/admin/send-all-briefings/route');
    const response = await GET(request('?password=fixture-admin&email=' + profile.user_email));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/^open_search_failed:57014/) });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.awards).not.toHaveBeenCalled();
    expect(mocks.liveSam).not.toHaveBeenCalled();
  });

  it('records catch-up failures and tries the user again in a later batch', async () => {
    const { GET } = await import('@/app/api/admin/trigger-catchup-briefings/route');
    const response = await GET(request('?batch=2'));
    expect(await response.json()).toMatchObject({ results: { sent: 0, skipped: 0, failed: 2 } });
    expect(mocks.opportunities).toHaveBeenCalledTimes(2);
    expect(writes).toHaveLength(2);
    for (const entry of writes) expect(entry).toEqual({ table: 'briefing_log', row: expect.objectContaining({
      delivery_status: 'failed', error_message: expect.stringMatching(/^open_search_failed:57014/),
    }) });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each([1, 2])('stops catch-up if delivery-log read %s fails', async (read) => {
    failLogRead = read;
    const { GET } = await import('@/app/api/admin/trigger-catchup-briefings/route');
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect(mocks.opportunities).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('still logs a measured empty market when both daily queries succeed', async () => {
    mocks.opportunities.mockResolvedValue({ opportunities: [], queryStatus: 'ok' });
    mocks.summary.mockResolvedValue({ totalMatched: 0 });
    const { GET } = await import('@/app/api/cron/send-briefings-fast/route');
    const response = await GET(request('?test=true'));
    expect(await response.json()).toMatchObject({ briefingsSkipped: 1, noOpportunitiesCount: 1, briefingsFailed: 0 });
    expect(writes).toContainEqual({ table: 'briefing_log', row: expect.objectContaining({
      delivery_status: 'skipped', items_count: 0,
    }) });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
