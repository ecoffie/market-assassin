/**
 * The twelve-month ambassador term job (owner, 2026-11-16: "end at 12").
 * Day 335 → one notice email; day 365 → revoke Pro + mark `ended`; a failed revoke retries tomorrow.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const rows: Array<Record<string, unknown>> = [];
const pendingRevokes = new Map<string, { email: string; selected_decided_at: string; run_id: string; started_at: string; started_at_ms: number; phase?: 'revoke' | 'restore_attempted' }>();
vi.mock('@/lib/ambassadors/store', async () => {
  const real = await vi.importActual<typeof import('@/lib/ambassadors/store')>('@/lib/ambassadors/store');
  return {
    termStatus: real.termStatus,
    PENDING_REVOKE_LEASE_MS: real.PENDING_REVOKE_LEASE_MS,
    isPendingTermRevokeStale: real.isPendingTermRevokeStale,
    listAmbassadors: vi.fn(async () => rows),
    // The run re-reads each due row before acting (Release Bay on #2084); by default nothing changed since the list.
    getAmbassador: vi.fn(async (email: string) => rows.find((r) => r.email === email) ?? null),
    endTermIfUnchanged: vi.fn(async () => ({})),
    setDecision: vi.fn(async () => ({})),
    markTermNoticeSent: vi.fn(async () => undefined),
    recordPendingTermRevoke: vi.fn(
      async (
        email: string,
        selected_decided_at: string,
        run_id: string,
        reclaim?: { runId: string; selectedDecidedAt: string },
        nowMs = Date.now(),
        leaseMs = real.PENDING_REVOKE_LEASE_MS,
      ) => {
        const cur = pendingRevokes.get(email);
        if (cur) {
          if (!reclaim) return false;
          if (
            cur.phase === 'restore_attempted' ||
            cur.run_id !== reclaim.runId ||
            cur.selected_decided_at !== reclaim.selectedDecidedAt ||
            nowMs - cur.started_at_ms < leaseMs
          ) {
            return false;
          }
        }
        pendingRevokes.set(email, { email, selected_decided_at, run_id, started_at: new Date(nowMs).toISOString(), started_at_ms: nowMs, phase: 'revoke' });
        return true;
      },
    ),
    ownsPendingTermRevoke: vi.fn(async (email: string, expectedRunId: string, expectedDecidedAt: string) => {
      const cur = pendingRevokes.get(email);
      if (!cur) return false;
      return cur.run_id === expectedRunId && cur.selected_decided_at === expectedDecidedAt && (cur.phase ?? 'revoke') === 'revoke';
    }),
    markPendingTermRevokeRestoreAttempted: vi.fn(async (email: string, expectedRunId: string) => {
      const cur = pendingRevokes.get(email);
      if (!cur || cur.run_id !== expectedRunId) return false;
      pendingRevokes.set(email, { ...cur, phase: 'restore_attempted' });
      return true;
    }),
    listPendingTermRevokes: vi.fn(async () => [...pendingRevokes.values()]),
    clearPendingTermRevoke: vi.fn(async (email: string, expectedRunId: string) => {
      const cur = pendingRevokes.get(email);
      if (cur && cur.run_id !== expectedRunId) return false;
      pendingRevokes.delete(email);
      return true;
    }),
  };
});
vi.mock('@/lib/ambassadors/emails', () => ({ sendTermEndingEmail: vi.fn(async () => true) }));
vi.mock('@/lib/admin/member-grants', () => ({
  AMBASSADOR_GRANT_NOTE: 'Mindy Ambassador',
  applyMemberGrant: vi.fn(async () => ({ success: true })),
  liveNonAmbassadorGrants: vi.fn(async () => []),
}));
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
  pendingRevokes.clear();
  vi.clearAllMocks();
  vi.mocked(store.getAmbassador).mockImplementation(async (email: string) => (rows.find((r) => r.email === email) ?? null) as never);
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
    expect(vi.mocked(store.endTermIfUnchanged)).toHaveBeenCalledWith('a@x.com', rows[0].decided_at, 'ambassador-term-job', 'Twelve-month term ended');
  });

  it('a failed revoke leaves the row approved (retried tomorrow) and returns 500', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(grants.applyMemberGrant).mockResolvedValueOnce({ success: false, error: 'boom' } as never);
    const res = await call();
    expect(res.status).toBe(500);
    expect(vi.mocked(store.endTermIfUnchanged)).not.toHaveBeenCalled();
    // Tomorrow's run retries the revoke (after the prior run's lease expired) and, once it lands, ends the term.
    vi.advanceTimersByTime(86_400_000);
    const retry = await call();
    expect(retry.status).toBe(200);
    expect(vi.mocked(grants.applyMemberGrant)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(store.endTermIfUnchanged)).toHaveBeenCalledTimes(1);
  });

  // Reviewer B on #2084: paid access is never removed without the customer's instruction.
  it.each(['active_paid', 'prepaid', 'trial', 'complimentary'])('an ambassador who also holds Pro (%s) keeps Pro; the term still ends', async (kind) => {
    rows.push(row('a@x.com', 366));
    vi.mocked(paidStatus.resolvePaidStatus).mockResolvedValueOnce({ kind, sources: [], failures: [] } as never);
    const res = await call();
    expect(res.status).toBe(200);
    expect(vi.mocked(grants.applyMemberGrant)).not.toHaveBeenCalled();
    expect(vi.mocked(store.endTermIfUnchanged)).toHaveBeenCalledWith('a@x.com', rows[0].decided_at, 'ambassador-term-job', `Twelve-month term ended; Pro kept (${kind}: )`);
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
    expect(vi.mocked(store.endTermIfUnchanged)).not.toHaveBeenCalled();
  });

  it('an unreadable read-back after revoke does not end the term', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(paidStatus.hasLiveProGrant).mockRejectedValueOnce(new Error('db down'));
    const res = await call();
    expect(res.status).toBe(500);
    expect(vi.mocked(store.endTermIfUnchanged)).not.toHaveBeenCalled();
  });

  it('an unknown paid status revokes nothing, ends nothing, and returns 500 for a retry', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(paidStatus.resolvePaidStatus).mockResolvedValueOnce({ kind: 'unknown', failures: ['stripe_mirror_truncated'] } as never);
    const res = await call();
    expect(res.status).toBe(500);
    expect(vi.mocked(grants.applyMemberGrant)).not.toHaveBeenCalled();
    expect(vi.mocked(store.endTermIfUnchanged)).not.toHaveBeenCalled();
  });

  // Release Bay on #2084 (P1): term expiry must revoke ONLY the term's own grant.
  it('a staff/manual Pro grant still live in the grant log keeps Pro; the term ends without a revoke', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(grants.liveNonAmbassadorGrants).mockResolvedValueOnce([
      { action: 'grant', tier: 'pro', created_at: daysAgo(30), note: 'Staff comp', grant_source: 'comp', actor_email: 'staff@govcongiants.com' },
    ] as never);
    const res = await call();
    expect(res.status).toBe(200);
    expect(vi.mocked(grants.applyMemberGrant)).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.data.keptPro).toEqual(['a@x.com']);
    expect(vi.mocked(store.endTermIfUnchanged).mock.calls[0][3]).toContain('pro grant comp by staff@govcongiants.com');
  });

  it('an unreadable grant log revokes nothing, ends nothing, and returns 500 for a retry', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(grants.liveNonAmbassadorGrants).mockRejectedValueOnce(new Error('grant log read failed: timeout'));
    const res = await call();
    expect(res.status).toBe(500);
    expect(vi.mocked(grants.applyMemberGrant)).not.toHaveBeenCalled();
    expect(vi.mocked(store.endTermIfUnchanged)).not.toHaveBeenCalled();
    expect(vi.mocked(store.setDecision)).not.toHaveBeenCalled();
  });

  // Release Bay on #2084 (P1): a re-approval during the run must win.
  it('a re-approval seen on the re-read (new decided_at) revokes nothing and ends nothing', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(store.getAmbassador).mockResolvedValueOnce({ ...rows[0], decided_at: new Date().toISOString() } as never);
    const res = await call();
    expect(res.status).toBe(200);
    expect(vi.mocked(grants.applyMemberGrant)).not.toHaveBeenCalled();
    expect(vi.mocked(store.endTermIfUnchanged)).not.toHaveBeenCalled();
    expect(vi.mocked(store.setDecision)).not.toHaveBeenCalled();
    expect((await res.json()).data.superseded).toEqual(['a@x.com']);
  });

  it('a re-approval that lands after the revoke fails the compare-and-set and the ambassador grant is restored', async () => {
    rows.push(row('a@x.com', 366));
    const renewed = { ...rows[0], decided_at: new Date().toISOString() };
    vi.mocked(store.endTermIfUnchanged).mockResolvedValueOnce(null);
    vi.mocked(store.getAmbassador)
      .mockResolvedValueOnce(rows[0] as never) // the re-read before revoking: unchanged
      .mockResolvedValueOnce(renewed as never) // after the lost CAS: renewed
      .mockResolvedValueOnce(renewed as never); // post-restore re-read: still approved
    const res = await call();
    expect(res.status).toBe(200);
    expect(vi.mocked(store.setDecision)).not.toHaveBeenCalled();
    const calls = vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ action: 'revoke' });
    expect(calls[1]).toMatchObject({ targetEmail: 'a@x.com', tier: 'pro', action: 'grant', note: 'Mindy Ambassador' });
    const body = await res.json();
    expect(body.data.ended).toEqual([]);
    expect(body.data.superseded).toEqual(['a@x.com']);
  });

  // Codex on the #2084 fix: a removal, or another run that ended the term, also misses the CAS; neither gets Pro back.
  it.each([
    ['removed by an admin', { status: 'removed' }],
    ['already ended by another run', { status: 'ended' }],
  ])('a lost compare-and-set because the row was %s does not restore Pro', async (_label, change) => {
    rows.push(row('a@x.com', 366));
    vi.mocked(store.endTermIfUnchanged).mockResolvedValueOnce(null);
    vi.mocked(store.getAmbassador)
      .mockResolvedValueOnce(rows[0] as never)
      .mockResolvedValueOnce({ ...rows[0], ...change, decided_at: new Date().toISOString() } as never);
    const res = await call();
    expect(res.status).toBe(200);
    const calls = vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0]);
    expect(calls).toEqual([expect.objectContaining({ action: 'revoke' })]);
  });

  // Codex on #2084: a renewal saved during the revoke, then a failed/still-live read-back, used to skip the restore.
  it('a renewal during the revoke is restored even when the read-back fails', async () => {
    rows.push(row('a@x.com', 366));
    const renewed = { ...rows[0], decided_at: new Date().toISOString() };
    vi.mocked(paidStatus.hasLiveProGrant).mockRejectedValueOnce(new Error('db down'));
    vi.mocked(store.getAmbassador)
      .mockResolvedValueOnce(rows[0] as never)
      .mockResolvedValueOnce(renewed as never)
      .mockResolvedValueOnce(renewed as never);
    const res = await call();
    expect(res.status).toBe(500);
    expect(vi.mocked(store.endTermIfUnchanged)).not.toHaveBeenCalled();
    const calls = vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0]);
    expect(calls.map((c) => c.action)).toEqual(['revoke', 'grant']);
  });

  it('a failed restore after a lost compare-and-set returns 500', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(store.endTermIfUnchanged).mockResolvedValueOnce(null);
    vi.mocked(store.getAmbassador)
      .mockResolvedValueOnce(rows[0] as never)
      .mockResolvedValueOnce({ ...rows[0], decided_at: new Date().toISOString() } as never);
    vi.mocked(grants.applyMemberGrant)
      .mockResolvedValueOnce({ success: true } as never)
      .mockResolvedValueOnce({ success: false, error: 'kv down' } as never);
    const res = await call();
    expect(res.status).toBe(500);
    // WAL marker stays so the next tick retries the restore.
    expect(pendingRevokes.has('a@x.com')).toBe(true);
  });

  // Reviewer B on #2084 (required item 2): renewal with a throwing CAS, including KV staying unavailable until next tick.
  it('a renewal with a throwing CAS reconciles immediately when KV is readable', async () => {
    rows.push(row('a@x.com', 366));
    const renewed = { ...rows[0], decided_at: new Date().toISOString() };
    vi.mocked(store.endTermIfUnchanged).mockRejectedValueOnce(new Error('ambassadors write failed: eval timeout'));
    vi.mocked(store.getAmbassador)
      .mockResolvedValueOnce(rows[0] as never) // pre-revoke re-read: still old term
      .mockResolvedValueOnce(renewed as never) // post-throw reconcile: renewed!
      .mockResolvedValueOnce(renewed as never); // post-restore re-read: still approved
    const res = await call();
    expect(res.status).toBe(500);
    const calls = vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0]);
    expect(calls.map((c) => c.action)).toEqual(['revoke', 'grant']);
    expect(calls[1]).toMatchObject({ targetEmail: 'a@x.com', tier: 'pro', action: 'grant', note: 'Mindy Ambassador' });
    const body = await res.json();
    expect(body.data.restored).toEqual(['a@x.com']);
    expect(pendingRevokes.has('a@x.com')).toBe(false);
  });

  // Codex pre-check on #2084: if an admin removes the ambassador between recovery's read and restore grant, undo Pro
  // ONLY when no external paid/staff Pro grant is held.
  it('an admin removal landing during renewal recovery undoes the restore when no external Pro source exists', async () => {
    const oldRow = row('a@x.com', 366);
    const renewedRow = { ...oldRow, decided_at: new Date().toISOString() };
    const removedRow = { ...renewedRow, status: 'removed' };
    const staleAt = Date.now() - store.PENDING_REVOKE_LEASE_MS - 1_000;
    pendingRevokes.set('a@x.com', { email: 'a@x.com', selected_decided_at: oldRow.decided_at as string, run_id: 'run-1', started_at: new Date(staleAt).toISOString(), started_at_ms: staleAt });
    vi.mocked(store.getAmbassador)
      .mockResolvedValueOnce(renewedRow as never) // initial read sees renewal
      .mockResolvedValueOnce(removedRow as never); // post-grant re-read sees admin removal
    const res = await call();
    expect(res.status).toBe(200);
    const calls = vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0]);
    expect(calls.map((c) => c.action)).toEqual(['grant', 'revoke']);
    expect(calls[1]).toMatchObject({ targetEmail: 'a@x.com', tier: 'pro', action: 'revoke', note: 'Ambassador removed during renewal recovery' });
    expect(pendingRevokes.has('a@x.com')).toBe(false);
  });

  it('renewal recovery undo never revokes Pro if the removed ambassador holds a separate staff/paid Pro grant', async () => {
    const oldRow = row('a@x.com', 366);
    const renewedRow = { ...oldRow, decided_at: new Date().toISOString() };
    const removedRow = { ...renewedRow, status: 'removed' };
    const staleAt = Date.now() - store.PENDING_REVOKE_LEASE_MS - 1_000;
    pendingRevokes.set('a@x.com', { email: 'a@x.com', selected_decided_at: oldRow.decided_at as string, run_id: 'run-2', started_at: new Date(staleAt).toISOString(), started_at_ms: staleAt });
    vi.mocked(store.getAmbassador)
      .mockResolvedValueOnce(renewedRow as never)
      .mockResolvedValueOnce(removedRow as never);
    vi.mocked(grants.liveNonAmbassadorGrants).mockResolvedValueOnce([
      { action: 'grant', tier: 'pro', created_at: daysAgo(1), note: 'Staff comp', grant_source: 'comp', actor_email: 'staff@govcongiants.com' },
    ] as never);
    const res = await call();
    expect(res.status).toBe(200);
    expect(vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0].action)).toEqual(['grant']);
    expect(pendingRevokes.has('a@x.com')).toBe(false);
  });

  // Reviewer B on #2084 (required item 1): if renewal restore grants Pro after concurrent removal and the undo-revoke
  // (or external-Pro check) fails, the next tick sees a removed row + durable phase 'restore_attempted', rechecks
  // external access, retries the undo-revoke, and clears the marker only once undo succeeds.
  it('two-tick recovery: failed undo after renewal restore + removal retries external check and undo on next tick', async () => {
    const oldRow = row('a@x.com', 366);
    const renewedRow = { ...oldRow, decided_at: new Date().toISOString() };
    const removedRow = { ...renewedRow, status: 'removed' };
    const staleAt = Date.now() - store.PENDING_REVOKE_LEASE_MS - 1_000;
    pendingRevokes.set('a@x.com', { email: 'a@x.com', selected_decided_at: oldRow.decided_at as string, run_id: 'run-undo', started_at: new Date(staleAt).toISOString(), started_at_ms: staleAt, phase: 'revoke' });

    // Tick 1: sees renewed row → persists phase='restore_attempted' → grants Pro → post-restore read sees removal → undo revoke fails.
    vi.mocked(store.getAmbassador)
      .mockResolvedValueOnce(renewedRow as never)
      .mockResolvedValueOnce(removedRow as never);
    vi.mocked(grants.applyMemberGrant)
      .mockResolvedValueOnce({ success: true } as never) // restore grant lands
      .mockResolvedValueOnce({ success: false, error: 'kv timeout' } as never); // undo revoke fails
    const tick1 = await call();
    expect(tick1.status).toBe(500);
    expect(pendingRevokes.get('a@x.com')?.phase).toBe('restore_attempted');

    // Tick 2: sees removed row + phase='restore_attempted' → rechecks external Pro → retries undo revoke.
    // First attempt still leaves profile flag live (hasLiveProGrant=true) → marker stays durable!
    vi.mocked(store.getAmbassador).mockResolvedValueOnce(removedRow as never);
    vi.mocked(grants.applyMemberGrant).mockResolvedValueOnce({ success: true } as never);
    vi.mocked(paidStatus.hasLiveProGrant).mockResolvedValueOnce(true);
    const tick2StillLive = await call();
    expect(tick2StillLive.status).toBe(500);
    expect(pendingRevokes.get('a@x.com')?.phase).toBe('restore_attempted');

    // Tick 3: undo revoke clears both gates (hasLiveProGrant=false) → succeeds and clears marker.
    vi.mocked(store.getAmbassador).mockResolvedValueOnce(removedRow as never);
    vi.mocked(grants.applyMemberGrant).mockResolvedValueOnce({ success: true } as never);
    const tick3 = await call();
    expect(tick3.status).toBe(200);
    expect(pendingRevokes.has('a@x.com')).toBe(false);
    expect(vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0].action)).toEqual(['grant', 'revoke', 'revoke', 'revoke']);
    expect(vi.mocked(paidStatus.resolvePaidStatus)).toHaveBeenCalledTimes(3);
    expect(vi.mocked(grants.liveNonAmbassadorGrants)).toHaveBeenCalledTimes(3);
  });

  it('two-tick recovery: failed external-Pro check keeps phase=restore_attempted; next tick preserves Pro if external grant exists', async () => {
    const oldRow = row('a@x.com', 366);
    const renewedRow = { ...oldRow, decided_at: new Date().toISOString() };
    const removedRow = { ...renewedRow, status: 'removed' };
    const staleAt = Date.now() - store.PENDING_REVOKE_LEASE_MS - 1_000;
    pendingRevokes.set('a@x.com', { email: 'a@x.com', selected_decided_at: oldRow.decided_at as string, run_id: 'run-ext', started_at: new Date(staleAt).toISOString(), started_at_ms: staleAt, phase: 'revoke' });

    // Tick 1: restore lands, post-restore read sees removal, external-Pro check is unknown → keeps marker in restore_attempted.
    vi.mocked(store.getAmbassador)
      .mockResolvedValueOnce(renewedRow as never)
      .mockResolvedValueOnce(removedRow as never);
    vi.mocked(paidStatus.resolvePaidStatus).mockResolvedValueOnce({ kind: 'unknown', sources: [], failures: ['stripe'] } as never);
    const tick1 = await call();
    expect(tick1.status).toBe(500);
    expect(pendingRevokes.get('a@x.com')?.phase).toBe('restore_attempted');
    expect(vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0].action)).toEqual(['grant']);

    // Tick 2: sees removed row + phase='restore_attempted', external check now sees active paid Pro → keeps Pro and clears marker without revoking.
    vi.mocked(store.getAmbassador).mockResolvedValueOnce(removedRow as never);
    vi.mocked(paidStatus.resolvePaidStatus).mockResolvedValueOnce({ kind: 'active_paid', sources: ['pro_member_subscription'], failures: [] } as never);
    const tick2 = await call();
    expect(tick2.status).toBe(200);
    expect(pendingRevokes.has('a@x.com')).toBe(false);
    expect(vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0].action)).toEqual(['grant']);
  });

  it('a renewal with a throwing CAS while KV stays down recovers on the next tick even though the renewed term is not due', async () => {
    const oldRow = row('a@x.com', 366);
    const renewedRow = { ...oldRow, decided_at: new Date().toISOString() };
    rows.push(oldRow);

    // Tick 1: WAL written before revoke, revoke lands, CAS throws AND immediate read-back throws (KV stays down).
    vi.mocked(store.endTermIfUnchanged).mockRejectedValueOnce(new Error('ambassadors write failed: kv down'));
    vi.mocked(store.getAmbassador)
      .mockResolvedValueOnce(oldRow as never)
      .mockRejectedValueOnce(new Error('ambassadors read failed: kv down'));
    const tick1 = await call();
    expect(tick1.status).toBe(500);
    expect(pendingRevokes.has('a@x.com')).toBe(true);
    expect(vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0].action)).toEqual(['revoke']);

    // Tick 2: KV is back up after the prior run's lease expired. The ambassador's row is now the renewed term (day 0 → due === 'none').
    // Normal expiry loop skips it, so the WAL recovery pass must restore Pro and clear the marker.
    vi.advanceTimersByTime(store.PENDING_REVOKE_LEASE_MS);
    rows[0] = renewedRow;
    const tick2 = await call();
    expect(tick2.status).toBe(200);
    const body2 = await tick2.json();
    expect(body2.data.restored).toEqual(['a@x.com']);
    expect(pendingRevokes.has('a@x.com')).toBe(false);
    const allActions = vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0].action);
    expect(allActions).toEqual(['revoke', 'grant']);
  });

  it('a throwing CAS whose write actually landed (status ended) clears the WAL on next tick without restoring Pro', async () => {
    const oldRow = row('a@x.com', 366);
    rows.push(oldRow);
    vi.mocked(store.endTermIfUnchanged).mockRejectedValueOnce(new Error('network reset after write'));
    vi.mocked(store.getAmbassador)
      .mockResolvedValueOnce(oldRow as never)
      .mockRejectedValueOnce(new Error('kv still unreachable'));
    expect((await call()).status).toBe(500);
    expect(pendingRevokes.has('a@x.com')).toBe(true);

    // Next tick (after prior run's lease expired): row is already ended (not in approved list). Recovery clears WAL without re-granting.
    vi.advanceTimersByTime(store.PENDING_REVOKE_LEASE_MS);
    rows.length = 0;
    vi.mocked(store.getAmbassador).mockResolvedValueOnce({ ...oldRow, status: 'ended' } as never);
    const tick2 = await call();
    expect(tick2.status).toBe(200);
    expect(pendingRevokes.has('a@x.com')).toBe(false);
    expect(vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0].action)).toEqual(['revoke']);
  });

  it('if writing the pre-revoke WAL marker fails, nothing is revoked and the run returns 500', async () => {
    rows.push(row('a@x.com', 366));
    vi.mocked(store.recordPendingTermRevoke).mockRejectedValueOnce(new Error('ambassadors pending-revoke write failed: kv down'));
    const res = await call();
    expect(res.status).toBe(500);
    expect(vi.mocked(grants.applyMemberGrant)).not.toHaveBeenCalled();
    expect(vi.mocked(store.endTermIfUnchanged)).not.toHaveBeenCalled();
  });

  // Reviewer B on #2084: two overlapping expiry runs must never overwrite an in-flight restore_attempted marker.
  it('an overlapping run cannot overwrite a prior run’s restore_attempted phase; next tick still undoes leaked Pro on removed row', async () => {
    const oldRow = row('a@x.com', 366);
    const renewedRow = { ...oldRow, decided_at: new Date().toISOString() };
    const removedRow = { ...renewedRow, status: 'removed' };
    rows.push(oldRow);

    // Run 1 starts, writes WAL (run-1), revokes Pro, sees renewal on CAS miss, flips WAL to restore_attempted,
    // starts restore grant; while restore is in flight, admin removes the row AND Run 2 overlaps in the expiry loop.
    let releaseRestore!: () => void;
    const restoreStarted = new Promise<void>((resolve) => {
      vi.mocked(grants.applyMemberGrant)
        .mockResolvedValueOnce({ success: true } as never) // Run 1 initial revoke
        .mockImplementationOnce(async () => {
          resolve();
          await new Promise<void>((r) => { releaseRestore = r; });
          return { success: true } as never; // Run 1 renewal restore lands after admin removal
        })
        .mockResolvedValueOnce({ success: false, error: 'transient undo error' } as never) // Run 1 immediate undo fails
        .mockResolvedValueOnce({ success: true } as never); // Tick 3 recovery undo succeeds
    });

    vi.mocked(store.endTermIfUnchanged).mockResolvedValueOnce(null); // CAS lost to renewal
    let getCount = 0;
    vi.mocked(store.getAmbassador).mockImplementation(async () => {
      getCount += 1;
      if (getCount === 1) return oldRow as never; // Run 1 pre-revoke re-read
      if (getCount === 2) return renewedRow as never; // Run 1 restoreIfReapproved sees renewal -> enters restore_attempted
      if (getCount === 3) return oldRow as never; // Overlapping Run 2 pre-revoke re-read (stale expired snapshot)
      return removedRow as never; // Run 1 post-restore read + Tick 3 see removed row
    });

    // Run 1 starts first; once Run 1 has persisted restore_attempted and is mid-restore, Run 2 overlaps.
    const run1Promise = call();
    await restoreStarted;
    const run1Marker = pendingRevokes.get('a@x.com');
    expect(run1Marker?.phase).toBe('restore_attempted');

    // Overlapping Run 2 reads listPendingTermRevokes AFTER Run 1 is mid-restore (or before, trying to revoke oldRow).
    // Even if Run 2 enters the expiry loop with oldRow still in its list, recordPendingTermRevoke MUST refuse to
    // overwrite Run 1's restore_attempted marker and must NOT call applyMemberGrant.
    vi.mocked(store.listPendingTermRevokes).mockResolvedValueOnce([]); // Run 2 started its snapshot before Run 1 wrote WAL
    const run2 = await call();
    expect(run2.status).toBe(500);
    expect(pendingRevokes.get('a@x.com')).toEqual(run1Marker); // Run 1's restore_attempted marker untouched!

    // Now release Run 1's restore (which lands after admin removal), and its immediate undo fails.
    releaseRestore();
    const run1 = await run1Promise;
    expect(run1.status).toBe(500);
    expect(pendingRevokes.get('a@x.com')).toMatchObject({ run_id: run1Marker!.run_id, phase: 'restore_attempted' });

    // Tick 3 (after Run 1's lease expired): sees Run 1's surviving restore_attempted marker on the removed row, undoes leaked Pro, clears marker.
    vi.advanceTimersByTime(store.PENDING_REVOKE_LEASE_MS);
    rows.length = 0;
    const tick3 = await call();
    expect(tick3.status).toBe(200);
    expect(pendingRevokes.has('a@x.com')).toBe(false);
    expect(vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0].action)).toEqual(['revoke', 'grant', 'revoke', 'revoke']);
  });

  // Reviewer B on #2084: live revoke owner must not be reclaimed, and even after lease expiry + renewal a resumed run A must never revoke the renewed grant.
  it('blocks live-owner takeover and fences a stalled run A after run B finishes and an admin renews', async () => {
    const oldRow = row('a@x.com', 366);
    rows.push(oldRow);

    // Run A claims the revoke marker and pauses right after claim, BEFORE its ownership fence & applyMemberGrant.
    let releaseRunA!: () => void;
    let runAClaimed!: () => void;
    const claimedPromise = new Promise<void>((resolve) => { runAClaimed = resolve; });
    const origOwns = vi.mocked(store.ownsPendingTermRevoke).getMockImplementation()!;
    vi.mocked(store.ownsPendingTermRevoke).mockImplementationOnce(async (email, runId, decidedAt) => {
      runAClaimed();
      await new Promise<void>((r) => { releaseRunA = r; });
      return origOwns(email, runId, decidedAt);
    });

    const runAPromise = call();
    await claimedPromise;
    const runAMarker = pendingRevokes.get('a@x.com');
    expect(runAMarker?.phase).toBe('revoke');

    // Part 1: Run B arrives 1 minute later while Run A's lease is STILL LIVE → Run B MUST NOT reclaim, revoke, or end term.
    vi.advanceTimersByTime(60_000);
    const runBLive = await call();
    expect(runBLive.status).toBe(500);
    expect(pendingRevokes.get('a@x.com')?.run_id).toBe(runAMarker!.run_id);
    expect(vi.mocked(grants.applyMemberGrant)).not.toHaveBeenCalled();
    expect(vi.mocked(store.endTermIfUnchanged)).not.toHaveBeenCalled();

    // Part 2: Run A stays stalled past PENDING_REVOKE_LEASE_MS. Run B legitimately reclaims, revokes old term, ends it, clears marker.
    vi.advanceTimersByTime(store.PENDING_REVOKE_LEASE_MS);
    const runBExpired = await call();
    expect(runBExpired.status).toBe(200);
    expect(pendingRevokes.has('a@x.com')).toBe(false);
    expect(vi.mocked(grants.applyMemberGrant)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(store.endTermIfUnchanged)).toHaveBeenCalledTimes(1);

    // Admin renews the ambassador before stalled Run A resumes.
    rows[0] = { ...oldRow, status: 'approved', decided_at: new Date().toISOString() };

    // Now Run A resumes: its pre-revoke ownership fence MUST abort BEFORE applyMemberGrant, leaving the renewed Pro grant untouched.
    releaseRunA();
    const runAResult = await runAPromise;
    expect(runAResult.status).toBe(500);
    expect(vi.mocked(grants.applyMemberGrant)).toHaveBeenCalledTimes(1); // ONLY Run B's revoke; Run A never touched the renewed grant!
    expect(vi.mocked(store.endTermIfUnchanged)).toHaveBeenCalledTimes(1);
    expect(pendingRevokes.has('a@x.com')).toBe(false);
  });

  // Codex pre-check P1 on #2084: if an admin renews while Run A's revoke is already in flight, an overlapping
  // Run B arriving within Run A's live lease MUST NOT clear Run A's marker; Run A then restores Pro itself.
  it('an overlapping run within the live lease defers recovery so an in-flight revoke still restores a concurrent renewal', async () => {
    const oldRow = row('a@x.com', 366);
    const renewedRow = { ...oldRow, decided_at: new Date().toISOString() };
    rows.push(oldRow);

    let releaseRevoke!: () => void;
    let revokeInFlight!: () => void;
    const revokeStarted = new Promise<void>((resolve) => { revokeInFlight = resolve; });
    vi.mocked(grants.applyMemberGrant)
      .mockImplementationOnce(async () => {
        revokeInFlight();
        await new Promise<void>((r) => { releaseRevoke = r; });
        return { success: true } as never; // Run A's revoke lands AFTER admin renewal
      })
      .mockResolvedValueOnce({ success: true } as never); // Run A's restore grant succeeds
    vi.mocked(store.endTermIfUnchanged).mockResolvedValueOnce(null); // CAS rejects newer decided_at

    const runAPromise = call();
    await revokeStarted;
    const runAMarker = pendingRevokes.get('a@x.com');
    expect(runAMarker).toBeDefined();

    // Admin renews while Run A's revoke is mid-flight; Run B overlaps 1 minute later (within Run A's live lease).
    rows[0] = renewedRow;
    vi.advanceTimersByTime(60_000);
    const runB = await call();
    expect(runB.status).toBe(500);
    // Run B MUST leave Run A's live marker untouched and MUST NOT restore/clear prematurely.
    expect(pendingRevokes.get('a@x.com')?.run_id).toBe(runAMarker!.run_id);
    expect(vi.mocked(grants.applyMemberGrant)).toHaveBeenCalledTimes(1);

    // Run A's revoke finishes, CAS fails, Run A flips its own surviving marker and restores Pro cleanly.
    releaseRevoke();
    const runA = await runAPromise;
    expect(runA.status).toBe(200);
    const bodyA = await runA.json();
    expect(bodyA.data.restored).toEqual(['a@x.com']);
    expect(pendingRevokes.has('a@x.com')).toBe(false);
    expect(vi.mocked(grants.applyMemberGrant).mock.calls.map((c) => c[0].action)).toEqual(['revoke', 'grant']);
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
