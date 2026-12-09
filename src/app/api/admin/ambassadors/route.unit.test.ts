/**
 * Admin ambassador approval. Codex on #2084: the term job can revoke Pro between this route's grant and its save of
 * the new term (its compare-and-set still sees the old term), so approval reads Pro back after saving and re-grants.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/ambassadors/store', async () => {
  const real = await vi.importActual<typeof import('@/lib/ambassadors/store')>('@/lib/ambassadors/store');
  return {
    AMBASSADOR_MONTHLY_CREDIT_CAP: real.AMBASSADOR_MONTHLY_CREDIT_CAP,
    TERM_DAYS: real.TERM_DAYS,
    termStatus: real.termStatus,
    listAmbassadors: vi.fn(async () => []),
    getAmbassador: vi.fn(async (email: string) => ({ email, name: 'Ann Lee', status: 'pending', decided_at: null })),
    setDecision: vi.fn(async (email: string, status: string) => ({ email, status, decided_at: '2020-01-01T00:00:00.000Z' })),
  };
});
vi.mock('@/lib/admin/member-grants', () => ({
  AMBASSADOR_GRANT_NOTE: 'Mindy Ambassador',
  applyMemberGrant: vi.fn(async () => ({ success: true })),
}));
vi.mock('@/lib/ambassadors/emails', () => ({ sendApprovedEmail: vi.fn(async () => true) }));
vi.mock('@/lib/entitlements/paid-status', () => ({ hasLiveProGrant: vi.fn(async () => true) }));

const { POST } = await import('./route');
const grants = await import('@/lib/admin/member-grants');
const paidStatus = await import('@/lib/entitlements/paid-status');

const approve = () => POST(new NextRequest('https://x.test/api/admin/ambassadors?password=test-admin-token', {
  method: 'POST', body: JSON.stringify({ action: 'approve', email: 'ann@example.com' }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('ADMIN_PASSWORD', 'test-admin-token');
});

describe('POST /api/admin/ambassadors approve', () => {
  it('grants Pro once when Pro reads back live', async () => {
    const res = await approve();
    expect(res.status).toBe(200);
    expect(vi.mocked(grants.applyMemberGrant)).toHaveBeenCalledTimes(1);
  });

  it('re-grants Pro when the term job removed it during approval', async () => {
    vi.mocked(paidStatus.hasLiveProGrant).mockResolvedValueOnce(false);
    const res = await approve();
    expect(res.status).toBe(200);
    const calls = vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0]);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ targetEmail: 'ann@example.com', tier: 'pro', action: 'grant', note: 'Mindy Ambassador' });
  });

  it('reports a failed re-grant instead of claiming success silently', async () => {
    vi.mocked(paidStatus.hasLiveProGrant).mockResolvedValueOnce(false);
    vi.mocked(grants.applyMemberGrant)
      .mockResolvedValueOnce({ success: true } as never)
      .mockResolvedValueOnce({ success: false, error: 'kv down' } as never);
    const body = await (await approve()).json();
    expect(body.errors?.[0]).toContain('re-grant FAILED');
  });

  it('an unreadable read-back is reported, not retried blindly', async () => {
    vi.mocked(paidStatus.hasLiveProGrant).mockRejectedValueOnce(new Error('db down'));
    const body = await (await approve()).json();
    expect(vi.mocked(grants.applyMemberGrant)).toHaveBeenCalledTimes(1);
    expect(body.errors?.[0]).toContain('could not be read back');
  });
});
