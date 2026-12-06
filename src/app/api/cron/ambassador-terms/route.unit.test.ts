/**
 * The twelve-month ambassador term job (owner, 2026-11-16: "end at 12").
 * Day 335 → one notice email; day 365 → revoke Pro + mark `ended`; a failed revoke retries tomorrow.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const rows: Array<Record<string, unknown>> = [];
vi.mock('@/lib/ambassadors/store', async () => {
  const real = await vi.importActual<typeof import('@/lib/ambassadors/store')>('@/lib/ambassadors/store');
  return {
    termStatus: real.termStatus,
    listAmbassadors: vi.fn(async () => rows),
    setDecision: vi.fn(async () => ({})),
    markTermNoticeSent: vi.fn(async () => undefined),
  };
});
vi.mock('@/lib/ambassadors/emails', () => ({ sendTermEndingEmail: vi.fn(async () => true) }));
vi.mock('@/lib/admin/member-grants', () => ({ applyMemberGrant: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/entitlements/paid-status', () => ({
  resolvePaidStatus: vi.fn(async () => ({ kind: 'promotional_only', sources: ['promotional_credits'], failures: [] })),
  hasLiveProGrant: vi.fn(async () => false),
}));

const { GET } = await import('./route');
const store = await import('@/lib/ambassadors/store');
const emails = await import('@/lib/ambassadors/emails');
const grants = await import('@/lib/admin/member-grants');
const paidStatus = await import('@/lib/entitlements/paid-status');

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000 - 60_000).toISOString();
const row = (email: string, days: number, extra: Record<string, unknown> = {}) => ({ email, name: 'Ann Lee', status: 'approved', decided_at: daysAgo(days), term_notice_sent_at: null, ...extra });
const call = (q = '') => GET(new NextRequest(`https://x.test/api/cron/ambassador-terms${q}`, { headers: { authorization: 'Bearer test-cron-token' } }));

beforeEach(() => {
  rows.length = 0;
  vi.clearAllMocks();
  vi.stubEnv('CRON_SECRET', 'test-cron-token');
  vi.stubEnv('ADMIN_PASSWORD', 'test-admin-token');
  vi.useFakeTimers({ now: new Date('2026-11-16T12:00:00Z') });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('ambassador-terms cron', () => {
  it('refuses an unauthenticated call', async () => {
    const res = await GET(new NextRequest('https://x.test/api/cron/ambassador-terms'));
    expect(res.status).toBe(401);
  });

  it('requires bearer authorization for both full and preview runs', async () => {
    for (const query of ['', '?preview=1']) {
      const response = await GET(new NextRequest(`https://x.test/api/cron/ambassador-terms${query}`));
      expect(response.status).toBe(401);
    }
    expect(store.listAmbassadors).not.toHaveBeenCalled();
  });

  it('does nothing before day 335', async () => {
    rows.push(row('a@x.com', 100));
    const res = await call();
    expect(res.status).toBe(200);
    expect(vi.mocked(emails.sendTermEndingEmail)).not.toHaveBeenCalled();
    expect(vi.mocked(grants.applyMemberGrant)).not.toHaveBeenCalled();
  });

  it('sends the notice once at day 335, never twice', async () => {
    rows.push(row('a@x.com', 340), row('b@x.com', 340, { term_notice_sent_at: daysAgo(5) }));
    const res = await call();
    expect(res.status).toBe(200);
    expect(vi.mocked(emails.sendTermEndingEmail)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(store.markTermNoticeSent)).toHaveBeenCalledWith('a@x.com');
  });

  it('at day 365 revokes Pro and marks the row ended', async () => {
    rows.push(row('a@x.com', 366));
    const res = await call();
    expect(res.status).toBe(200);
    expect(vi.mocked(grants.applyMemberGrant).mock.calls[0][0]).toMatchObject({ targetEmail: 'a@x.com', tier: 'pro', action: 'revoke' });
    expect(vi.mocked(store.setDecision)).toHaveBeenCalledWith('a@x.com', 'ended', 'ambassador-term-job', 'Twelve-month term ended');
  });

  it('a failed revoke leaves the row approved (retried tomorrow) and returns 500', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(grants.applyMemberGrant).mockResolvedValueOnce({ success: false, error: 'boom' } as never);
    const res = await call();
    expect(res.status).toBe(500);
    expect(vi.mocked(store.setDecision)).not.toHaveBeenCalled();
    // Tomorrow's run retries the revoke and, once it lands, ends the term.
    const retry = await call();
    expect(retry.status).toBe(200);
    expect(vi.mocked(grants.applyMemberGrant)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(store.setDecision)).toHaveBeenCalledTimes(1);
  });

  // Reviewer B on #2084: paid access is never removed without the customer's instruction.
  it.each(['active_paid', 'prepaid', 'trial', 'complimentary'])('an ambassador who also holds Pro (%s) keeps Pro; the term still ends', async (kind) => {
    rows.push(row('a@x.com', 366));
    vi.mocked(paidStatus.resolvePaidStatus).mockResolvedValueOnce({ kind, sources: [], failures: [] } as never);
    const res = await call();
    expect(res.status).toBe(200);
    expect(vi.mocked(grants.applyMemberGrant)).not.toHaveBeenCalled();
    expect(vi.mocked(store.setDecision)).toHaveBeenCalledWith('a@x.com', 'ended', 'ambassador-term-job', `Twelve-month term ended; Pro kept (${kind}: )`);
    expect((await res.json()).data.keptPro).toEqual(['a@x.com']);
  });

  // Codex pre-check on #2084: the headline kind hides a trial behind a credit top-up (paid_credits wins).
  it('a trial hidden behind a credit top-up (kind paid_credits, sources include trial) keeps Pro', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(paidStatus.resolvePaidStatus).mockResolvedValueOnce({ kind: 'paid_credits', sources: ['credit_purchase', 'trial'], failures: [] } as never);
    const res = await call();
    expect(res.status).toBe(200);
    expect(vi.mocked(grants.applyMemberGrant)).not.toHaveBeenCalled();
    expect((await res.json()).data.keptPro).toEqual(['a@x.com']);
  });

  it('only credits / promotional / expired sources → Pro is revoked', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(paidStatus.resolvePaidStatus).mockResolvedValueOnce({ kind: 'paid_credits', sources: ['credit_purchase', 'promotional_credits', 'expired_subscription'], failures: [] } as never);
    const res = await call();
    expect(res.status).toBe(200);
    expect(vi.mocked(grants.applyMemberGrant)).toHaveBeenCalledTimes(1);
  });

  // Codex pre-check on #2084: KV deleted but the profile flag survived, and the term was marked ended anyway.
  it('a revoke that leaves Pro live (partial) does not end the term; the next run retries', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(paidStatus.hasLiveProGrant).mockResolvedValueOnce(true);
    const res = await call();
    expect(res.status).toBe(500);
    expect(vi.mocked(store.setDecision)).not.toHaveBeenCalled();
  });

  it('an unreadable read-back after revoke does not end the term', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(paidStatus.hasLiveProGrant).mockRejectedValueOnce(new Error('db down'));
    const res = await call();
    expect(res.status).toBe(500);
    expect(vi.mocked(store.setDecision)).not.toHaveBeenCalled();
  });

  it('an unknown paid status revokes nothing, ends nothing, and returns 500 for a retry', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(paidStatus.resolvePaidStatus).mockResolvedValueOnce({ kind: 'unknown', failures: ['stripe_mirror_truncated'] } as never);
    const res = await call();
    expect(res.status).toBe(500);
    expect(vi.mocked(grants.applyMemberGrant)).not.toHaveBeenCalled();
    expect(vi.mocked(store.setDecision)).not.toHaveBeenCalled();
  });

  it('preview changes nothing', async () => {
    rows.push(row('a@x.com', 340), row('b@x.com', 366));
    const res = await call('?preview=1');
    const body = await res.json();
    expect(body.data).toMatchObject({ preview: true, noticed: ['a@x.com'], ended: ['b@x.com'] });
    expect(vi.mocked(emails.sendTermEndingEmail)).not.toHaveBeenCalled();
    expect(vi.mocked(grants.applyMemberGrant)).not.toHaveBeenCalled();
  });
});
