import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory stand-in for Vercel KV.
const mem = new Map<string, unknown>();
const sets = new Map<string, Set<string>>();
vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async (k: string) => mem.get(k) ?? null),
    set: vi.fn(async (k: string, v: unknown) => { mem.set(k, JSON.parse(JSON.stringify(v))); return 'OK'; }),
    del: vi.fn(async (k: string) => (mem.delete(k) ? 1 : 0)),
    sadd: vi.fn(async (k: string, v: string) => { if (!sets.has(k)) sets.set(k, new Set()); sets.get(k)!.add(v); return 1; }),
    srem: vi.fn(async (k: string, v: string) => (sets.get(k)?.delete(v) ? 1 : 0)),
    smembers: vi.fn(async (k: string) => [...(sets.get(k) ?? [])]),
    mget: vi.fn(async (...ks: string[]) => ks.map((k) => mem.get(k) ?? null)),
    // Like Redis: INCRBY/DECRBY refuse a stored value that is not an integer.
    incrby: vi.fn(async (k: string, n: number) => { const cur = mem.get(k) ?? 0; if (!Number.isInteger(Number(cur))) throw new Error('ERR value is not an integer or out of range'); const v = Number(cur) + n; mem.set(k, v); return v; }),
    decrby: vi.fn(async (k: string, n: number) => { const cur = mem.get(k) ?? 0; if (!Number.isInteger(Number(cur))) throw new Error('ERR value is not an integer or out of range'); const v = Number(cur) - n; mem.set(k, v); return v; }),
    expire: vi.fn(async () => 1),
    // Emulates the Lua scripts in store.ts (RECORD_PENDING_REVOKE_LUA, VERIFY_PENDING_REVOKE_FENCE_LUA,
    // MARK_PENDING_RESTORE_LUA, RELEASE_PENDING_REVOKE_LEASE_LUA, CLEAR_PENDING_REVOKE_LUA, END_TERM_IF_UNCHANGED_LUA).
    eval: vi.fn(async (script: string, keys: string[], args: string[]) => {
      if (script.includes('SADD')) {
        const cur = mem.get(keys[0]) as {
          run_id?: string;
          phase?: string;
          selected_decided_at?: string;
          started_at?: string;
          lease_expires_at_ms?: number;
        } | undefined;
        if (cur) {
          const expectedRunId = args[2] ?? '';
          const expectedDecidedAt = args[3] ?? '';
          const nowMs = Number(args[4]);
          const staleBeforeIso = args[5] ?? '';
          if (!expectedRunId || !Number.isFinite(nowMs)) return 0;
          if (cur.phase === 'restore_attempted' || cur.run_id !== expectedRunId || cur.selected_decided_at !== expectedDecidedAt) {
            return 0;
          }
          if (cur.lease_expires_at_ms !== undefined && cur.lease_expires_at_ms !== null) {
            if (typeof cur.lease_expires_at_ms !== 'number' || !Number.isFinite(cur.lease_expires_at_ms) || cur.lease_expires_at_ms > nowMs) {
              return 0;
            }
          } else if (typeof cur.started_at !== 'string' || !cur.started_at || cur.started_at > staleBeforeIso) {
            return 0;
          }
        }
        if (!sets.has(keys[1])) sets.set(keys[1], new Set());
        sets.get(keys[1])!.add(args[1]);
        mem.set(keys[0], JSON.parse(args[0]));
        return 1;
      }
      if (script.includes('rawPending')) {
        const pending = mem.get(keys[0]) as {
          run_id?: string;
          selected_decided_at?: string;
          phase?: string;
          lease_expires_at_ms?: number;
        } | undefined;
        const minLeaseUntil = Number(args[2]);
        if (!pending || !Number.isFinite(minLeaseUntil)) return 0;
        const pendingPhase = pending.phase ?? 'revoke';
        if (
          pending.run_id !== args[0] ||
          pending.selected_decided_at !== args[1] ||
          pendingPhase !== 'revoke' ||
          typeof pending.lease_expires_at_ms !== 'number' ||
          !Number.isFinite(pending.lease_expires_at_ms) ||
          pending.lease_expires_at_ms < minLeaseUntil
        ) {
          return 0;
        }
        const row = mem.get(keys[1]) as { status?: string; decided_at?: string } | undefined;
        if (!row || row.status !== 'approved' || row.decided_at !== args[1]) return 0;
        return 1;
      }
      if (script.includes('SREM')) {
        const cur = mem.get(keys[0]) as { run_id?: string } | undefined;
        if (cur && cur.run_id !== args[0]) return 0;
        mem.delete(keys[0]);
        sets.get(keys[1])?.delete(args[1]);
        return 1;
      }
      if (script.includes('local curPhase')) {
        const cur = mem.get(keys[0]) as {
          run_id?: string;
          phase?: string;
          started_at?: string;
          lease_expires_at_ms?: number;
        } | undefined;
        const expectedRunId = args[0] ?? '';
        const newRunId = args[1] ?? '';
        const nowMs = Number(args[2]);
        const nextLeaseUntil = Number(args[3]);
        const staleBeforeIso = args[4] ?? '';
        const expectedPhase = args[5] ?? 'revoke';
        if (!cur || !Number.isFinite(nowMs) || !Number.isFinite(nextLeaseUntil)) return 0;
        const curPhase = cur.phase ?? 'revoke';
        if (cur.run_id !== expectedRunId || curPhase !== expectedPhase) return 0;
        if (cur.lease_expires_at_ms !== undefined && cur.lease_expires_at_ms !== null) {
          if (typeof cur.lease_expires_at_ms !== 'number' || !Number.isFinite(cur.lease_expires_at_ms) || cur.lease_expires_at_ms > nowMs) {
            return 0;
          }
        } else if (typeof cur.started_at !== 'string' || !cur.started_at || cur.started_at > staleBeforeIso) {
          return 0;
        }
        mem.set(keys[0], { ...cur, run_id: newRunId, phase: curPhase, lease_expires_at_ms: nextLeaseUntil });
        return 1;
      }
      if (script.includes('lease_expires_at_ms = 0')) {
        const cur = mem.get(keys[0]) as Record<string, unknown> | undefined;
        if (!cur || cur.run_id !== args[0]) return 0;
        mem.set(keys[0], { ...cur, lease_expires_at_ms: 0 });
        return 1;
      }
      if (script.includes("rec.phase = 'restore_attempted'")) {
        const cur = mem.get(keys[0]) as Record<string, unknown> | undefined;
        const leaseUntil = Number(args[1]);
        if (!cur || cur.run_id !== args[0] || cur.phase === 'restore_attempted' || !Number.isFinite(leaseUntil)) return 0;
        mem.set(keys[0], { ...cur, phase: 'restore_attempted', lease_expires_at_ms: leaseUntil });
        return 1;
      }
      const cur = mem.get(keys[0]) as { status?: string; decided_at?: string } | undefined;
      if (!cur || cur.status !== 'approved' || cur.decided_at !== args[0]) return 0;
      mem.set(keys[0], JSON.parse(args[1]));
      return 1;
    }),
  },
}));

const store = await import('./store');
const app = (email: string) => ({
  name: 'Ann Lee', email, postUrl: 'https://linkedin.com/in/ann', company: 'Lee Federal LLC', uei: 'ABC123DEF456',
  lastEvent: 'Fort Bragg Industry Day', pursuit: 'Sources sought response to Army MICC janitorial', wantToFind: 'Who holds the current janitorial contract', attested: true as const,
});

beforeEach(() => { mem.clear(); sets.clear(); store.clearAmbassadorCache(); });

describe('ambassador store (KV)', () => {
  it('saves a pending application and lists it', async () => {
    await store.saveApplication(app('Ann@Example.com'));
    const rows = await store.listAmbassadors();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ email: 'ann@example.com', status: 'pending', uei: 'ABC123DEF456', post_url: 'https://linkedin.com/in/ann', last_event: 'Fort Bragg Industry Day' });
    expect(rows[0].attested_at).toBeTruthy();
    expect(await store.listAmbassadors('approved')).toHaveLength(0);
  });

  it('approval makes MCP calls free; removal turns it off', async () => {
    await store.saveApplication(app('ann@example.com'));
    expect(await store.isApprovedAmbassador('ann@example.com')).toBe(false);
    await store.setDecision('ann@example.com', 'approved', 'admin', null);
    expect(await store.isApprovedAmbassador('ANN@example.com')).toBe(true);
    expect((await store.getAmbassador('ann@example.com'))?.referral_code).toBeNull();
    await store.setDecision('ann@example.com', 'removed', 'admin', 'left');
    expect(await store.isApprovedAmbassador('ann@example.com')).toBe(false);
  });

  it('re-applying never downgrades an approved ambassador', async () => {
    await store.saveApplication(app('ann@example.com'));
    await store.setDecision('ann@example.com', 'approved', 'admin', null);
    expect(await store.saveApplication(app('ann@example.com'))).toEqual({ status: 'already_ambassador' });
    expect((await store.getAmbassador('ann@example.com'))?.status).toBe('approved');
  });

  it('a KV read failure bills normally (not an ambassador)', async () => {
    const { kv } = await import('@vercel/kv');
    vi.mocked(kv.get).mockRejectedValueOnce(new Error('quota'));
    expect(await store.isApprovedAmbassador('someone@example.com')).toBe(false);
  });

  it('still reads a row saved by the first-version form', async () => {
    mem.set('ambassador:app:old@example.com', { email: 'old@example.com', name: 'Old', company: null, role: 'Coach', linkedin_url: null, website_url: null, audience: '[500–2,000] Ohio', why: 'because', promote_plan: null, status: 'approved', referral_code: 'x', decided_at: null, decided_by: null, decision_note: null, created_at: '2026-11-12T00:00:00Z', updated_at: '2026-11-12T00:00:00Z' });
    sets.set('ambassador:index', new Set(['old@example.com']));
    expect(await store.listAmbassadors('approved')).toHaveLength(1);
    expect(await store.isApprovedAmbassador('old@example.com')).toBe(true);
  });

  it('an ended term stops the free calls', async () => {
    await store.saveApplication(app('ann@example.com'));
    await store.setDecision('ann@example.com', 'approved', 'admin', null);
    await store.setDecision('ann@example.com', 'ended', 'job', 'Twelve-month term ended');
    expect(await store.isApprovedAmbassador('ann@example.com')).toBe(false);
  });
});

describe('monthly cap (5,000 credits)', () => {
  const now = new Date('2026-11-16T12:00:00Z');
  const approve = async () => {
    await store.saveApplication(app('ann@example.com'));
    await store.setDecision('ann@example.com', 'approved', 'admin', null);
  };
  const use = (credits: number, at = now) => mem.set(`ambassador:usage:ann@example.com:${at.toISOString().slice(0, 7)}`, credits);

  it('defaults to 5,000', () => {
    expect(store.AMBASSADOR_MONTHLY_CREDIT_CAP).toBe(5000);
  });

  it('covers calls until the next one would pass the cap, then bills', async () => {
    await approve();
    use(4950);
    expect(await store.reserveAmbassadorCall('ann@example.com', 50, now)).not.toBeNull();   // lands exactly on 5,000
    expect(await store.ambassadorMonthUsage('ann@example.com', now)).toBe(5000);
    expect(await store.reserveAmbassadorCall('ann@example.com', 1, now)).toBeNull();
    expect(await store.ambassadorMonthUsage('ann@example.com', now)).toBe(5000); // the refused call gave its hold back
  });

  // Reviewer B on #2084: check-then-record let every parallel call at cap-1 go free.
  it('parallel calls at the cap cannot all go free: exactly one is covered', async () => {
    await approve();
    await store.isApprovedAmbassador('ann@example.com'); // warm the approval cache
    use(4999);
    const results = await Promise.all(Array.from({ length: 5 }, () => store.reserveAmbassadorCall('ann@example.com', 1, now)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.ambassadorMonthUsage('ann@example.com', now)).toBe(5000);
  });

  it('a refunded reservation gives the credits back', async () => {
    await approve();
    const r = await store.reserveAmbassadorCall('ann@example.com', 50, now);
    expect(await store.ambassadorMonthUsage('ann@example.com', now)).toBe(50);
    await store.refundAmbassadorCall(r!);
    expect(await store.ambassadorMonthUsage('ann@example.com', now)).toBe(0);
  });

  it('starts fresh each UTC month', async () => {
    await approve();
    use(5000);
    expect(await store.reserveAmbassadorCall('ann@example.com', 10, new Date('2026-12-01T00:00:01Z'))).not.toBeNull();
  });

  it('never covers someone who is not approved, and never touches their counter', async () => {
    await store.saveApplication(app('ann@example.com'));
    expect(await store.reserveAmbassadorCall('ann@example.com', 10, now)).toBeNull();
    expect(await store.ambassadorMonthUsage('ann@example.com', now)).toBe(0);
  });

  // Reviewer B on #2084: a failed usage write left the call free and uncounted.
  it('a KV write failure bills normally (fail closed)', async () => {
    await approve();
    await store.isApprovedAmbassador('ann@example.com');
    const { kv } = await import('@vercel/kv');
    vi.mocked(kv.incrby).mockRejectedValueOnce(new Error('quota'));
    expect(await store.reserveAmbassadorCall('ann@example.com', 10, now)).toBeNull();
  });

  // Reviewer B on #2084: a non-numeric counter read as 0, so every call went free.
  it('a non-numeric stored counter is unknown, never 0: the call bills', async () => {
    await approve();
    mem.set('ambassador:usage:ann@example.com:2026-11', 'garbage');
    expect(await store.ambassadorMonthUsage('ann@example.com', now)).toBeNull();
    expect(await store.reserveAmbassadorCall('ann@example.com', 10, now)).toBeNull();
  });
});

describe('the cap has one source', () => {
  it('reads AMBASSADOR_MONTHLY_CREDIT_CAP, defaults to 5,000, and fails closed on a bad value', async () => {
    const { resolveAmbassadorCap } = await import('./cap');
    expect(resolveAmbassadorCap(undefined)).toBe(5000);
    expect(resolveAmbassadorCap('7000')).toBe(7000);
    expect(resolveAmbassadorCap('nope')).toBe(0);
    expect(resolveAmbassadorCap('-5')).toBe(0);
  });
});

describe('twelve-month term', () => {
  const start = '2026-01-01T00:00:00Z';
  const at = (days: number) => new Date(Date.parse(start) + days * 86_400_000);

  it('nothing due before day 335', () => {
    expect(store.termStatus(start, at(334))?.due).toBe('none');
  });
  it('notice from day 335', () => {
    expect(store.termStatus(start, at(335))?.due).toBe('notice');
    expect(store.termStatus(start, at(364))?.due).toBe('notice');
  });
  it('ends at day 365, on the anniversary', () => {
    const t = store.termStatus(start, at(365));
    expect(t?.due).toBe('end');
    expect(t?.endsAt.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
  it('no approval date means no term', () => {
    expect(store.termStatus(null)).toBeNull();
  });
  it('re-approval clears the old term notice', async () => {
    await store.saveApplication(app('ann@example.com'));
    await store.setDecision('ann@example.com', 'approved', 'admin', null);
    await store.markTermNoticeSent('ann@example.com');
    expect((await store.getAmbassador('ann@example.com'))?.term_notice_sent_at).toBeTruthy();
    await store.setDecision('ann@example.com', 'ended', 'job', null);
    await store.setDecision('ann@example.com', 'approved', 'admin', null);
    expect((await store.getAmbassador('ann@example.com'))?.term_notice_sent_at).toBeNull();
  });

  describe('endTermIfUnchanged (term-job compare-and-set, Release Bay on #2084)', () => {
    it('ends an approved row whose decided_at matches', async () => {
      await store.saveApplication(app('ann@example.com'));
      const approved = await store.setDecision('ann@example.com', 'approved', 'admin', null);
      const done = await store.endTermIfUnchanged('ann@example.com', approved.decided_at!, 'ambassador-term-job', 'Twelve-month term ended');
      expect(done?.status).toBe('ended');
      expect((await store.getAmbassador('ann@example.com'))?.status).toBe('ended');
      expect(await store.isApprovedAmbassador('ann@example.com')).toBe(false);
    });

    it('a re-approval (new decided_at) wins: nothing is written', async () => {
      await store.saveApplication(app('ann@example.com'));
      const first = await store.setDecision('ann@example.com', 'approved', 'admin', null);
      vi.setSystemTime(new Date(Date.parse(first.decided_at!) + 1000));
      const renewed = await store.setDecision('ann@example.com', 'approved', 'admin', 'renewed');
      vi.useRealTimers();
      const done = await store.endTermIfUnchanged('ann@example.com', first.decided_at!, 'ambassador-term-job', null);
      expect(done).toBeNull();
      expect(await store.getAmbassador('ann@example.com')).toMatchObject({ status: 'approved', decided_at: renewed.decided_at });
    });

    it('a re-approval that lands between the read and the write still wins (the atomic script refuses)', async () => {
      await store.saveApplication(app('ann@example.com'));
      const first = await store.setDecision('ann@example.com', 'approved', 'admin', null);
      const { kv } = await import('@vercel/kv');
      const key = 'ambassador:app:ann@example.com';
      // The re-approval is written right after endTermIfUnchanged's own read, before its script runs.
      vi.mocked(kv.get).mockImplementationOnce(async (k: string) => {
        const snapshot = mem.get(k);
        mem.set(key, { ...(snapshot as object), decided_at: '2099-01-01T00:00:00.000Z' });
        return snapshot ?? null;
      });
      const done = await store.endTermIfUnchanged('ann@example.com', first.decided_at!, 'ambassador-term-job', null);
      expect(done).toBeNull();
      expect(await store.getAmbassador('ann@example.com')).toMatchObject({ status: 'approved', decided_at: '2099-01-01T00:00:00.000Z' });
    });
  });

  describe('pending term-revoke WAL markers (Reviewer B on #2084)', () => {
    it('records, lists, and atomically clears a pending revoke marker only for its own run_id', async () => {
      expect(await store.recordPendingTermRevoke('Ann@Example.com', '2025-11-15T00:00:00.000Z', 'run-b')).toBe(true);
      const list = await store.listPendingTermRevokes();
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ email: 'ann@example.com', selected_decided_at: '2025-11-15T00:00:00.000Z', run_id: 'run-b' });
      // An overlapping run holding a different run_id cannot overwrite, advance phase, or clear run-b's marker.
      expect(await store.recordPendingTermRevoke('ann@example.com', '2025-11-15T00:00:00.000Z', 'run-a')).toBe(false);
      expect(await store.markPendingTermRevokeRestoreAttempted('ann@example.com', 'run-a')).toBe(false);
      expect((await store.listPendingTermRevokes())[0]).toMatchObject({ run_id: 'run-b', phase: 'revoke' });
      expect(await store.markPendingTermRevokeRestoreAttempted('ann@example.com', 'run-b')).toBe(true);
      expect((await store.listPendingTermRevokes())[0]?.phase).toBe('restore_attempted');
      // Even a reclaim attempt naming run-b MUST fail once phase is restore_attempted.
      expect(
        await store.recordPendingTermRevoke('ann@example.com', '2025-11-15T00:00:00.000Z', 'run-c', {
          runId: 'run-b',
          selectedDecidedAt: '2025-11-15T00:00:00.000Z',
        }),
      ).toBe(false);
      expect((await store.listPendingTermRevokes())[0]).toMatchObject({ run_id: 'run-b', phase: 'restore_attempted' });
      expect(await store.clearPendingTermRevoke('ann@example.com', 'run-a')).toBe(false);
      expect(await store.listPendingTermRevokes()).toHaveLength(1);
      // The owning run clears both key and index atomically.
      expect(await store.clearPendingTermRevoke('ANN@example.com', 'run-b')).toBe(true);
      expect(await store.listPendingTermRevokes()).toEqual([]);
    });

    it('refuses to reclaim a live revoke marker until its lease expires or is released, and never reclaims restore_attempted', async () => {
      const t0 = Date.parse('2026-11-16T12:00:00.000Z');
      expect(await store.recordPendingTermRevoke('ann@example.com', '2025-11-15T00:00:00.000Z', 'run-1', undefined, t0)).toBe(true);
      const liveMarker = (await store.listPendingTermRevokes())[0];
      expect(liveMarker.lease_expires_at_ms).toBe(t0 + store.PENDING_REVOKE_LEASE_MS);
      expect(store.isPendingTermRevokeLeaseExpired(liveMarker, t0 + 10_000)).toBe(false);
      // Even with matching prior run_id + decided_at, reclaiming while the owner's lease is live MUST fail.
      expect(
        await store.recordPendingTermRevoke(
          'ann@example.com',
          '2025-11-15T00:00:00.000Z',
          'run-2',
          { runId: 'run-1', selectedDecidedAt: '2025-11-15T00:00:00.000Z' },
          t0 + store.PENDING_REVOKE_LEASE_MS - 1,
        ),
      ).toBe(false);
      // Wrong prior run_id is still refused even after lease expiry.
      const afterExpiry = t0 + store.PENDING_REVOKE_LEASE_MS + 1;
      expect(store.isPendingTermRevokeLeaseExpired(liveMarker, afterExpiry)).toBe(true);
      expect(
        await store.recordPendingTermRevoke(
          'ann@example.com',
          '2025-11-15T00:00:00.000Z',
          'run-2',
          { runId: 'run-other', selectedDecidedAt: '2025-11-15T00:00:00.000Z' },
          afterExpiry,
        ),
      ).toBe(false);
      // Once expired, matching prior run_id + decided_at in phase 'revoke' transfers the claim atomically.
      expect(
        await store.recordPendingTermRevoke(
          'ann@example.com',
          '2025-11-15T00:00:00.000Z',
          'run-2',
          { runId: 'run-1', selectedDecidedAt: '2025-11-15T00:00:00.000Z' },
          afterExpiry,
        ),
      ).toBe(true);
      expect((await store.listPendingTermRevokes())[0]).toMatchObject({ run_id: 'run-2', phase: 'revoke' });
      // Explicitly releasing a finished runner's lease makes it reclaimable without waiting for TTL.
      expect(await store.releasePendingTermRevokeLease('ann@example.com', 'run-wrong')).toBe(false);
      expect(await store.releasePendingTermRevokeLease('ann@example.com', 'run-2')).toBe(true);
      expect(
        await store.recordPendingTermRevoke(
          'ann@example.com',
          '2025-11-15T00:00:00.000Z',
          'run-3',
          { runId: 'run-2', selectedDecidedAt: '2025-11-15T00:00:00.000Z' },
          afterExpiry,
        ),
      ).toBe(true);
      // Even after lease expiry, phase 'restore_attempted' is NEVER reclaimable.
      expect(await store.markPendingTermRevokeRestoreAttempted('ann@example.com', 'run-3', afterExpiry)).toBe(true);
      expect(
        await store.recordPendingTermRevoke(
          'ann@example.com',
          '2025-11-15T00:00:00.000Z',
          'run-4',
          { runId: 'run-3', selectedDecidedAt: '2025-11-15T00:00:00.000Z' },
          afterExpiry + store.PENDING_REVOKE_LEASE_MS + 10_000,
        ),
      ).toBe(false);
    });

    it('verifyPendingTermRevokeFence requires current run ownership, remaining lease budget, and unchanged approved term', async () => {
      const t0 = Date.parse('2026-11-16T12:00:00.000Z');
      await store.saveApplication(app('ann@example.com'));
      const approved = await store.setDecision('ann@example.com', 'approved', 'admin', null);
      expect(await store.recordPendingTermRevoke('ann@example.com', approved.decided_at!, 'run-a', undefined, t0)).toBe(true);

      // Valid ownership + healthy remaining lease + matching approved row → passes.
      expect(await store.verifyPendingTermRevokeFence('ann@example.com', 'run-a', approved.decided_at!, t0 + 10_000)).toBe(true);
      // Wrong run_id → blocked.
      expect(await store.verifyPendingTermRevokeFence('ann@example.com', 'run-other', approved.decided_at!, t0 + 10_000)).toBe(false);
      // Insufficient remaining lease budget → blocked.
      expect(
        await store.verifyPendingTermRevokeFence(
          'ann@example.com',
          'run-a',
          approved.decided_at!,
          t0 + store.PENDING_REVOKE_LEASE_MS - store.PENDING_REVOKE_FENCE_MIN_REMAINING_MS + 1,
        ),
      ).toBe(false);
      // Renewed term (different decided_at) → blocked even while lease is still healthy.
      mem.set('ambassador:app:ann@example.com', { ...approved, decided_at: '2026-11-16T12:01:00.000Z' });
      expect(await store.verifyPendingTermRevokeFence('ann@example.com', 'run-a', approved.decided_at!, t0 + 10_000)).toBe(false);
    });

    it('claimPendingTermRevokeForRecovery atomically rotates run_id and lease once an expired marker is claimed', async () => {
      const t0 = Date.parse('2026-11-16T12:00:00.000Z');
      expect(await store.recordPendingTermRevoke('ann@example.com', '2025-11-15T00:00:00.000Z', 'run-old', undefined, t0)).toBe(true);
      // Active lease cannot be claimed for recovery.
      expect(await store.claimPendingTermRevokeForRecovery('ann@example.com', 'run-old', 'run-rec-1', 'revoke', t0 + 10_000)).toBe(false);
      // Once expired, exactly one recovery tick claims it and rotates run_id + active lease.
      const afterExpiry = t0 + store.PENDING_REVOKE_LEASE_MS + 1;
      expect(await store.claimPendingTermRevokeForRecovery('ann@example.com', 'run-old', 'run-rec-1', 'restore_attempted', afterExpiry)).toBe(false);
      expect(await store.claimPendingTermRevokeForRecovery('ann@example.com', 'run-old', 'run-rec-1', 'revoke', afterExpiry)).toBe(true);
      // An overlapping second recovery tick presenting the stale run_id MUST be refused.
      expect(await store.claimPendingTermRevokeForRecovery('ann@example.com', 'run-old', 'run-rec-2', 'revoke', afterExpiry)).toBe(false);
      expect((await store.listPendingTermRevokes())[0]).toMatchObject({
        run_id: 'run-rec-1',
        phase: 'revoke',
        lease_expires_at_ms: afterExpiry + store.PENDING_REVOKE_LEASE_MS,
      });
    });

    it('recovering a legacy marker without phase normalizes phase to revoke so the pre-revoke fence passes', async () => {
      const t0 = Date.parse('2026-11-16T12:00:00.000Z');
      await store.saveApplication(app('ann@example.com'));
      const approved = await store.setDecision('ann@example.com', 'approved', 'admin', null);
      mem.set('ambassador:pending-revoke:ann@example.com', {
        email: 'ann@example.com',
        selected_decided_at: approved.decided_at!,
        run_id: 'run-legacy',
        started_at: new Date(t0 - store.PENDING_REVOKE_LEASE_MS - 1_000).toISOString(),
      });
      sets.set('ambassador:pending-revokes', new Set(['ann@example.com']));
      expect(await store.claimPendingTermRevokeForRecovery('ann@example.com', 'run-legacy', 'run-recovered', 'revoke', t0)).toBe(true);
      expect(await store.verifyPendingTermRevokeFence('ann@example.com', 'run-recovered', approved.decided_at!, t0)).toBe(true);
    });

    it('isPendingTermRevokeLeaseExpired handles legacy markers and fails closed on malformed or non-UTC timestamps', () => {
      const t0 = Date.parse('2026-11-16T12:00:00.000Z');
      const legacy = { email: 'a@x.com', selected_decided_at: '2025-11-15T00:00:00.000Z', run_id: 'r1', started_at: '2026-11-16T12:00:00.000Z' };
      expect(store.isPendingTermRevokeLeaseExpired(legacy, t0 + store.PENDING_REVOKE_LEASE_MS - 1)).toBe(false);
      expect(store.isPendingTermRevokeLeaseExpired(legacy, t0 + store.PENDING_REVOKE_LEASE_MS)).toBe(true);
      expect(store.isPendingTermRevokeLeaseExpired({ ...legacy, started_at: '2026-11-16T13:00:00+01:00' }, t0 + 999_999_999)).toBe(false);
      expect(store.isPendingTermRevokeLeaseExpired({ ...legacy, started_at: 'not-a-date' }, t0 + 999_999_999)).toBe(false);
      expect(store.isPendingTermRevokeLeaseExpired({ ...legacy, lease_expires_at_ms: Number.NaN }, t0 + 999_999_999)).toBe(false);
    });

    it('throws (unknown) when an indexed marker is missing or malformed instead of skipping it', async () => {
      sets.set('ambassador:pending-revokes', new Set(['ann@example.com']));
      await expect(store.listPendingTermRevokes()).rejects.toThrow(/inconsistent/i);
      mem.set('ambassador:pending-revoke:ann@example.com', { email: 'ann@example.com', selected_decided_at: '2025-11-15T00:00:00.000Z', run_id: 'r1', started_at: '2026-11-16T00:00:00.000Z', phase: 'bogus' });
      await expect(store.listPendingTermRevokes()).rejects.toThrow(/inconsistent/i);
      mem.set('ambassador:pending-revoke:ann@example.com', { email: 'ann@example.com', selected_decided_at: '2025-11-15T00:00:00.000Z', run_id: 'r1', started_at: '2026-11-16T00:00:00.000Z', lease_expires_at_ms: 'bad' });
      await expect(store.listPendingTermRevokes()).rejects.toThrow(/inconsistent/i);
    });
  });
});
