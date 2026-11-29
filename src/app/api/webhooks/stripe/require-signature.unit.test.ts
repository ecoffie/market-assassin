/**
 * /api/webhooks/stripe must process ONLY signature-verified events. It used to JSON.parse the body whenever the
 * stripe-signature header was absent, so an unsigned POST reached handlers that write the Stripe mirror and
 * customer_classifications and grant or revoke access. Drives the real route; any database touch fails the test.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ sig: null as string | null, dbCalls: 0, verified: 0 }));

vi.mock('next/headers', () => ({ headers: async () => new Headers(h.sig ? { 'stripe-signature': h.sig } : {}) }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: () => { h.dbCalls += 1; throw new Error('database must not be touched'); } }),
}));
vi.mock('@/lib/stripe', () => ({
  getStripe: () => ({
    webhooks: {
      constructEvent: (body: string, sig: string) => {
        if (sig !== 't=1,v1=good') throw new Error('bad signature');
        h.verified += 1;
        return JSON.parse(body);
      },
    },
  }),
}));
vi.mock('@/lib/briefings/access', () => ({ grantBriefingsAccess: vi.fn(), revokeBriefingsAccess: vi.fn() }));
vi.mock('@/lib/send-email', () => ({ sendBundleEmail: vi.fn(), sendMarketIntelligenceWelcomeEmail: vi.fn() }));
vi.mock('@/lib/supabase/user-profiles', () => ({ updateAccessFlags: vi.fn() }));
vi.mock('@/lib/onboarding/ensure-notification-settings', () => ({ ensureNotificationSettings: vi.fn() }));

const forged = JSON.stringify({
  id: 'evt_forged', type: 'customer.subscription.deleted', livemode: true,
  data: { object: { id: 'sub_x', object: 'subscription', customer: 'cus_victim', status: 'canceled' } },
});

async function post(secret: string | undefined) {
  vi.resetModules();
  if (secret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET; else process.env.STRIPE_WEBHOOK_SECRET = secret;
  const { POST } = await import('./route');
  return POST(new Request('http://localhost/api/webhooks/stripe', { method: 'POST', body: forged }));
}

beforeEach(() => { h.sig = null; h.dbCalls = 0; h.verified = 0; });

describe('/api/webhooks/stripe signature is mandatory', () => {
  it('an UNSIGNED event (no stripe-signature header) is refused before any database write', async () => {
    const r = await post('whsec_test');
    expect(r.status).toBe(400);
    expect(h.dbCalls).toBe(0);
  });

  it('an unsigned event is refused even when the secret is not configured (no "development" fallback)', async () => {
    const r = await post(undefined);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(h.dbCalls).toBe(0);
  });

  it('a bad signature is refused before any database write', async () => {
    h.sig = 't=1,v1=bad';
    const r = await post('whsec_test');
    expect(r.status).toBe(400);
    expect(h.dbCalls).toBe(0);
  });

  it('a valid signature is verified and proceeds to processing', async () => {
    h.sig = 't=1,v1=good';
    await post('whsec_test').catch(() => undefined);
    expect(h.verified).toBe(1);
    expect(h.dbCalls).toBeGreaterThan(0); // reached the handler (the mock DB throws, which is fine here)
  });
});
