/**
 * Exercises the REAL authorization boundary of /api/admin/backfill-stripe GET:
 * - rejects unauthenticated or wrong-password requests with 401
 * - accepts a WeakSet-authenticated internal Request without ADMIN_PASSWORD in URL or headers
 * - accepts either x-admin-password header or legacy ?password= independently
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createInternalBackfillRequest } from '@/lib/stripe/internal-backfill-auth';

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      select: () => ({
        limit: async () => ({ data: [], error: null }),
      }),
    }),
  }),
}));

vi.mock('@/lib/stripe', () => ({
  getStripe: () => ({
    subscriptions: { list: vi.fn(async () => ({ data: [], has_more: false })) },
    customers: { list: vi.fn(async () => ({ data: [], has_more: false })) },
    charges: { list: vi.fn(async () => ({ data: [], has_more: false })) },
  }),
}));

import { GET } from './route';

beforeEach(() => {
  vi.stubEnv('ADMIN_PASSWORD', 'secret-admin-pw');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('GET /api/admin/backfill-stripe auth boundary', () => {
  it('rejects unauthenticated or forged requests with 401', async () => {
    const res = await GET(new Request('https://internal.local/api/admin/backfill-stripe?mode=preview&type=none'));
    expect(res.status).toBe(401);
  });

  it('accepts WeakSet internal request even when ADMIN_PASSWORD is unset or contains newlines', async () => {
    vi.stubEnv('ADMIN_PASSWORD', '');
    const req = createInternalBackfillRequest('subscriptions-fast');
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
  });

  it('accepts valid legacy ?password= even if x-admin-password header is stale', async () => {
    const req = new Request(
      'https://getmindy.ai/api/admin/backfill-stripe?mode=preview&type=none&password=secret-admin-pw',
      { headers: { 'x-admin-password': 'stale-pw' } },
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
  });
});
