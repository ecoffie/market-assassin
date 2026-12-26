/**
 * The dispatcher judges a job by its status code alone, so a failure in either half must be
 * non-2xx. Budget exhaustion with progress is a backlog, not a failure.
 *
 * Security invariant: /api/cron/sync-stripe-cache must NEVER build an outbound URL from the
 * request Host header or pass ADMIN_PASSWORD through any URL query string or Fetch header.
 * It invokes /api/admin/backfill-stripe in-process using a WeakSet-authenticated Request.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { isInternalBackfillRequest } from '@/lib/stripe/internal-backfill-auth';

const h = vi.hoisted(() => ({
  backfillCalls: [] as Array<{ url: string; headerPw: string | null; isInternal: boolean }>,
  backfillImpl: vi.fn(),
  chargeSync: vi.fn(),
  reconcile: vi.fn(),
  repair: vi.fn(async () => ({ complete: true, candidates: 0, updated: 0, failed: 0 })),
}));

vi.mock('@/lib/billing/refresh-subscription-stamp', () => ({
  repairLapsingSubscriptionStamps: h.repair,
}));

vi.mock('@/lib/billing/deferred-cancellation-reconcile-run', () => ({
  runDeferredCancellationReconcile: h.reconcile,
}));

vi.mock('@/app/api/admin/backfill-stripe/route', () => ({
  GET: (req: Request) => {
    h.backfillCalls.push({
      url: req.url,
      headerPw: req.headers.get('x-admin-password'),
      isInternal: isInternalBackfillRequest(req),
    });
    return h.backfillImpl(req);
  },
}));

vi.mock('@/lib/stripe/charge-sync', () => ({
  syncChargesIncremental: h.chargeSync,
}));

import { GET } from './route';

const subsOkResponse = () =>
  new Response(
    JSON.stringify({
      success: true,
      totalErrors: 0,
      stats: {
        subscriptions: { fetched: 5, inserted: 5, errors: 0 },
        customers: { fetched: 2, inserted: 2, errors: 0 },
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );

const chargesOk = { ok: true, complete: true, upserted: 3, listed: 3, remaining: 0 };

const call = (query = '') =>
  GET(
    new NextRequest(`https://x.test/api/cron/sync-stripe-cache${query}`, {
      headers: { authorization: 'Bearer test-cron-secret', 'x-cron-dispatch': '1' },
    }),
  );

beforeEach(() => {
  h.backfillCalls.length = 0;
  h.backfillImpl.mockReset();
  h.backfillImpl.mockImplementation(async () => subsOkResponse());
  h.chargeSync.mockReset();
  h.chargeSync.mockResolvedValue(chargesOk);
  h.reconcile.mockReset();
  h.reconcile.mockResolvedValue({ ok: true, listComplete: true, open: 0, counts: { moot: 0, pending: 0, at_risk: 0, expired: 0, unknown: 0 }, deferrals: [] });
  vi.stubEnv('ADMIN_PASSWORD', 'secret-admin-pw');
  vi.stubEnv('CRON_SECRET', 'test-cron-secret');
  vi.stubEnv('STRIPE_CHARGE_SYNC_ENABLED', 'true');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('sync-stripe-cache charge switch', () => {
  it.each([[undefined], [''], ['false'], ['1'], ['TRUE']])(
    '%s: charges do not run, subscriptions still sync',
    async (value) => {
      vi.stubEnv('STRIPE_CHARGE_SYNC_ENABLED', value as string);
      const res = await call();
      const j = await res.json();
      expect(h.chargeSync).not.toHaveBeenCalled();
      expect(res.status).toBe(200);
      expect(j.synced.charges).toEqual({ skipped: 'charge_sync_disabled' });
      expect(j.synced.subscriptions.fetched).toBe(5);
    },
  );
});

describe('sync-stripe-cache fast path', () => {
  it('both halves clean: 200 and both reported', async () => {
    const res = await call();
    const j = await res.json();
    expect(res.status).toBe(200);
    expect(j.success).toBe(true);
    expect(j.synced.charges.upserted).toBe(3);
    expect(j.synced.subscriptions.fetched).toBe(5);
  });

  it('a charge failure is non-2xx, and subscriptions still synced', async () => {
    h.chargeSync.mockResolvedValue({ ok: false, complete: false, reason: 'failed', error: 'boom', upserted: 0 });
    const res = await call();
    const j = await res.json();
    expect(res.status).toBe(500);
    expect(j.failures).toEqual(['charges: boom']);
    expect(j.synced.subscriptions.fetched).toBe(5);
  });

  it('a subscription failure is non-2xx, and charges still run', async () => {
    h.backfillImpl.mockRejectedValue(new Error('net'));
    const res = await call();
    expect(res.status).toBe(500);
    expect((await res.json()).failures).toEqual(['subscriptions: net']);
    expect(h.chargeSync).toHaveBeenCalledOnce();
  });

  it('row errors reported by the subscription sync are non-2xx, not a 200 with a note', async () => {
    h.backfillImpl.mockResolvedValue(
      new Response(JSON.stringify({ success: false, stats: {}, errors: ['x'], totalErrors: 1 }), { status: 200 }),
    );
    expect((await call()).status).toBe(500);
  });

  it('HTTP 200 with success:false and error message returns 500 with the underlying error', async () => {
    h.backfillImpl.mockResolvedValue(
      new Response(JSON.stringify({ success: false, error: 'missing table', stats: {} }), { status: 200 }),
    );
    const res = await call();
    const j = await res.json();
    expect(res.status).toBe(500);
    expect(j.failures).toEqual(['subscriptions: missing table']);
  });

  it('out of budget with progress is a backlog: 200, reported', async () => {
    h.chargeSync.mockResolvedValue({ ok: true, complete: false, reason: 'time_budget', upserted: 200, remaining: 300 });
    const res = await call();
    expect(res.status).toBe(200);
    expect((await res.json()).synced.charges.remaining).toBe(300);
  });

  it('out of budget with no progress is a failure, or it would stall silently', async () => {
    h.chargeSync.mockResolvedValue({ ok: true, complete: false, reason: 'time_budget', upserted: 0, remaining: 300 });
    expect((await call()).status).toBe(500);
  });

  it('gives charges a deadline inside the dispatcher budget', async () => {
    const before = Date.now();
    await call();
    const { deadlineMs } = h.chargeSync.mock.calls[0][0];
    expect(deadlineMs - before).toBeLessThanOrEqual(250_000);
    expect(deadlineMs).toBeGreaterThan(before);
  });
});

describe('sync-stripe-cache security and full mode', () => {
  it('never issues an outbound fetch even with an attacker-controlled Host header and passes zero secrets in URL/headers', async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error('outbound fetch forbidden');
    });
    vi.stubGlobal('fetch', fetchSpy);

    const req = new NextRequest('https://evil.attacker.test/api/cron/sync-stripe-cache', {
      headers: {
        host: 'evil.attacker.test',
        authorization: 'Bearer test-cron-secret',
      },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.backfillCalls).toHaveLength(1);
    expect(h.backfillCalls[0].isInternal).toBe(true);
    expect(h.backfillCalls[0].url).not.toContain('secret-admin-pw');
    expect(h.backfillCalls[0].url).not.toContain('password=');
    expect(h.backfillCalls[0].url).not.toContain('evil.attacker.test');
    expect(h.backfillCalls[0].headerPw).toBeNull();
  });

  it('fails closed with 401 when credentials are missing or wrong', async () => {
    vi.stubEnv('ADMIN_PASSWORD', '');
    vi.stubEnv('CRON_SECRET', '');
    expect((await GET(new NextRequest('https://getmindy.ai/api/cron/sync-stripe-cache'))).status).toBe(401);

    vi.stubEnv('ADMIN_PASSWORD', 'secret-admin-pw');
    vi.stubEnv('CRON_SECRET', 'test-cron-secret');
    expect((await GET(new NextRequest('https://getmindy.ai/api/cron/sync-stripe-cache?password=wrong'))).status).toBe(
      401,
    );
    expect(h.backfillCalls).toHaveLength(0);
  });

  it('accepts valid cron bearer even if ADMIN_PASSWORD has a newline, and stale header does not block valid query password', async () => {
    vi.stubEnv('ADMIN_PASSWORD', 'line1\nline2');
    const r1 = await GET(
      new NextRequest('https://getmindy.ai/api/cron/sync-stripe-cache', {
        headers: { authorization: 'Bearer test-cron-secret' },
      }),
    );
    expect(r1.status).toBe(200);
    expect(h.backfillCalls[0].isInternal).toBe(true);

    vi.stubEnv('ADMIN_PASSWORD', 'secret-admin-pw');
    const r2 = await GET(
      new NextRequest('https://getmindy.ai/api/cron/sync-stripe-cache?password=secret-admin-pw', {
        headers: { 'x-admin-password': 'stale-old-password' },
      }),
    );
    expect(r2.status).toBe(200);
  });

  it('returns 500 on ?full=1 when either internal backfill step fails (status 500 or HTTP 200 with row errors)', async () => {
    h.backfillImpl
      .mockResolvedValueOnce(subsOkResponse())
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false, totalErrors: 2, errors: ['db down'] }), { status: 200 }),
      );
    const res = await call('?full=1');
    const json = await res.json();
    expect(res.status).toBe(500);
    expect(json.success).toBe(false);
    expect(json.failures).toEqual(['subscriptions: 2 errors']);
  });

  it('returns 500 when a deferred Stripe cancellation is still open past 24h, even though the syncs succeeded', async () => {
    h.reconcile.mockResolvedValue({
      ok: false, listComplete: true, open: 1, counts: { moot: 0, pending: 0, at_risk: 1, expired: 0, unknown: 0 },
      deferrals: [{ mode: 'live', eventId: 'evt_open', subscriptionId: 'sub_1', kind: 'Mindy app', store: 'kv', ageHours: 30, outcome: 'at_risk' }],
    });
    const res = await call();
    const json = await res.json();
    expect(res.status).toBe(500);
    expect(json.failures).toEqual([expect.stringContaining('deferred_cancellations: live evt_open')]);
    expect(json.synced.deferredCancellations).toMatchObject({ open: 1, listComplete: true });
  });

  it('stays 200 and reports out-of-scope test-mode deferrals separately', async () => {
    h.reconcile.mockResolvedValue({ ok: true, listComplete: true, open: 0, outOfScope: 2, counts: { moot: 0, pending: 0, at_risk: 0, expired: 0, unknown: 0 }, deferrals: [] });
    const res = await call();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.failures).toBeUndefined();
    expect(json.synced.deferredCancellations).toMatchObject({ open: 0, outOfScope: 2, listComplete: true });
  });

  it('returns 500 when the deferred-cancellation stores cannot be read (unknown is not "nothing open")', async () => {
    h.reconcile.mockResolvedValue({ ok: false, listComplete: false, listError: 'kv: kv down', open: 0, counts: { moot: 0, pending: 0, at_risk: 0, expired: 0, unknown: 0 }, deferrals: [] });
    const res = await call();
    expect(res.status).toBe(500);
    expect((await res.json()).failures[0]).toMatch(/could not be fully read: kv: kv down/);
  });
});

describe('sync-stripe-cache briefings stamp repair', () => {
  it('runs on the fast path and reports its result', async () => {
    h.repair.mockResolvedValueOnce({ complete: true, candidates: 2, updated: 1, failed: 0 });
    const res = await call();
    const j = await res.json();
    expect(j.synced.briefingsStamps).toEqual({ complete: true, candidates: 2, updated: 1, failed: 0 });
  });

  it('an incomplete repair is a failed run (never read as nothing to repair)', async () => {
    h.repair.mockResolvedValueOnce({ complete: false, candidates: 3, updated: 1, failed: 2 });
    const res = await call();
    expect(res.status).toBe(500);
    expect((await res.json()).failures).toContain('briefings_stamps: 2 refresh failures');
  });
});
