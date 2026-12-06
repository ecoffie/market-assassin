/**
 * /api/cron/sync-stripe-cache must NEVER build an outbound URL from the request Host header
 * or place ADMIN_PASSWORD in a URL query string. It invokes /api/admin/backfill-stripe in-process
 * using an internal header, and fails closed when secrets are absent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  backfillCalls: [] as Array<{ url: string; headerPw: string | null }>,
  backfillStatus: 200,
  backfillBody: { success: true, totalErrors: 0, stats: { subscriptions: { fetched: 5, inserted: 5, errors: 0 }, customers: { fetched: 2, inserted: 2, errors: 0 } } } as Record<string, unknown>,
  chargeSync: vi.fn(async () => ({ ok: true, complete: true, upserted: 0 })),
}));

vi.mock('@/app/api/admin/backfill-stripe/route', () => ({
  GET: vi.fn(async (req: Request) => {
    h.backfillCalls.push({ url: req.url, headerPw: req.headers.get('x-admin-password') });
    return new Response(JSON.stringify(h.backfillBody), {
      status: h.backfillStatus,
      headers: { 'content-type': 'application/json' },
    });
  }),
}));

vi.mock('@/lib/stripe/charge-sync', () => ({
  syncChargesIncremental: h.chargeSync,
}));

import { GET } from './route';

beforeEach(() => {
  h.backfillCalls.length = 0;
  h.backfillStatus = 200;
  h.backfillBody = { success: true, totalErrors: 0, stats: { subscriptions: { fetched: 5, inserted: 5, errors: 0 }, customers: { fetched: 2, inserted: 2, errors: 0 } } };
  h.chargeSync.mockClear();
  vi.stubEnv('ADMIN_PASSWORD', 'secret-admin-pw');
  vi.stubEnv('CRON_SECRET', 'secret-cron-token');
  vi.stubEnv('STRIPE_CHARGE_SYNC_ENABLED', 'false');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('GET /api/cron/sync-stripe-cache (no host-header SSRF / no password in URL)', () => {
  it('never issues an outbound fetch even with an attacker-controlled Host header and never puts ADMIN_PASSWORD in any URL', async () => {
    const fetchSpy = vi.fn(() => { throw new Error('outbound fetch forbidden'); });
    vi.stubGlobal('fetch', fetchSpy);

    const req = new NextRequest('https://evil.attacker.test/api/cron/sync-stripe-cache', {
      headers: {
        host: 'evil.attacker.test',
        authorization: 'Bearer secret-cron-token',
      },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.backfillCalls).toHaveLength(1);
    expect(h.backfillCalls[0].url).not.toContain('secret-admin-pw');
    expect(h.backfillCalls[0].url).not.toContain('password=');
    expect(h.backfillCalls[0].url).not.toContain('evil.attacker.test');
    expect(h.backfillCalls[0].headerPw).toBe('secret-admin-pw');
  });

  it('fails closed with 401 when ADMIN_PASSWORD and CRON_SECRET are missing or wrong', async () => {
    vi.stubEnv('ADMIN_PASSWORD', '');
    vi.stubEnv('CRON_SECRET', '');
    const req = new NextRequest('https://getmindy.ai/api/cron/sync-stripe-cache');
    const res = await GET(req);
    expect(res.status).toBe(401);
    expect(h.backfillCalls).toHaveLength(0);
  });

  it('returns 500 on ?full=1 when an internal backfill step fails instead of returning 200 success:true', async () => {
    h.backfillStatus = 500;
    h.backfillBody = { success: false, totalErrors: 2, errors: ['db down'] };
    const req = new NextRequest('https://getmindy.ai/api/cron/sync-stripe-cache?full=1', {
      headers: { authorization: 'Bearer secret-cron-token' },
    });
    const res = await GET(req);
    const json = await res.json();
    expect(res.status).toBe(500);
    expect(json.success).toBe(false);
    expect(json.failures).toHaveLength(2);
  });
});
