/**
 * classify-customers-v2 stamps briefings_access = 'subscription' for any active or trialing Stripe subscription,
 * expiring at the end of its period, whatever the plan's price (Eric, 2026-12-26). Drives the real route
 * (GET ?mode=preview, which writes nothing) and reads each customer's access preview, the values execute writes as
 * customer_classifications.briefings_access / briefings_expiry.
 *
 * On main getBriefingsAccessTier granted 'subscription' only for $48–50/mo, $98–100/mo or $798–800/yr; a $149/month
 * or $2,490/year plan fell through. The old $99/month plan still earns it; a canceled plan still earns nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  tables: {} as Record<string, unknown[]>,
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      let from = 0;
      let to = 999;
      const q = {
        select: () => q,
        range: (a: number, b: number) => { from = a; to = b; return q; },
        order: () => q,
        then: (resolve: (v: unknown) => void) => resolve({ data: (state.tables[table] || []).slice(from, to + 1), error: null }),
      };
      return q;
    },
  }),
}));
vi.mock('@vercel/kv', () => ({ kv: { lrange: async () => [], keys: async () => [] } }));
vi.mock('@/lib/access-codes', () => ({
  getAllMarketAssassinAccess: async () => [],
  getAllContentGeneratorAccess: async () => [],
  getAllRecompeteAccess: async () => [],
  getAllDatabaseAccess: async () => [],
}));
vi.mock('@/lib/admin-auth', () => ({ verifyAdminPassword: () => true }));

import { GET } from './route';

const PERIOD_END_MONTH = '2027-01-26T00:00:00.000Z';
const PERIOD_END_YEAR = '2027-12-01T00:00:00.000Z';
const EMAILS = ['monthly149@example.com', 'annual2490@example.com', 'old99@example.com', 'canceled149@example.com'];

function customer(email: string, amount: number, interval: 'month' | 'year', status: string, periodEnd: string) {
  const id = `cus_${email.split('@')[0]}`;
  state.tables.stripe_customers.push({ id, email, name: null, deleted: false, livemode: true });
  state.tables.stripe_charges.push({ id: `ch_${id}`, customer_id: id, amount, status: 'succeeded', description: 'Subscription creation', receipt_email: email, invoice_id: `in_${id}`, created_at: '2026-11-26T00:00:00Z', livemode: true, refunded: false, amount_refunded: 0 });
  state.tables.stripe_subscriptions.push({ id: `sub_${id}`, customer_id: id, status, current_period_end: periodEnd, created_at: '2026-11-26T00:00:00Z', plan_amount: amount, plan_interval: interval, livemode: true });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
  state.tables = { user_notification_settings: [], stripe_customers: [], stripe_charges: [], stripe_subscriptions: [], customer_classifications: [] };
  customer('monthly149@example.com', 14900, 'month', 'active', PERIOD_END_MONTH);
  customer('annual2490@example.com', 249000, 'year', 'active', PERIOD_END_YEAR);
  customer('old99@example.com', 9900, 'month', 'active', PERIOD_END_MONTH);
  customer('canceled149@example.com', 14900, 'month', 'canceled', PERIOD_END_MONTH);
  vi.stubEnv('CLASSIFY_V2_INNER_CIRCLE_EMAILS', 'ic@example.com');
  vi.stubEnv('CLASSIFY_V2_INTERNAL_TEAM_EMAILS', 'team@example.com');
  vi.stubEnv('CLASSIFY_V2_COMP_TESTIMONIAL_EMAILS', 'comp@example.com');
  vi.stubEnv('CLASSIFY_V2_SPOT_CHECK_EMAILS', EMAILS.join(','));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type Preview = { briefingsAccess: boolean; briefingsExpiresAt: string | null; accessSource?: string; accessTier?: string };
async function previews(): Promise<Record<string, Preview>> {
  const res = await GET(new NextRequest('https://internal.local/api/admin/classify-customers-v2?mode=preview&password=x'));
  expect(res.status).toBe(200);
  const json = await res.json();
  return Object.fromEntries(json.diagnostics.spotChecks.map((u: { email: string; accessPreview: Preview }) => [u.email, u.accessPreview]));
}

describe('classify-customers-v2: a live subscription stamps briefings_access = subscription', () => {
  it('a $149/month and a $2,490/year active plan: subscription, expiring at the end of the period', async () => {
    const p = await previews();
    expect(p['monthly149@example.com']).toMatchObject({ briefingsAccess: true, accessTier: 'subscription', briefingsExpiresAt: PERIOD_END_MONTH });
    expect(p['annual2490@example.com']).toMatchObject({ briefingsAccess: true, accessTier: 'subscription', briefingsExpiresAt: PERIOD_END_YEAR });
  });

  it('the old $99/month plan still earns subscription access to the end of its period', async () => {
    // Fields main already has, so this case passes before and after.
    const p = await previews();
    expect(p['old99@example.com']).toMatchObject({ briefingsAccess: true, briefingsExpiresAt: PERIOD_END_MONTH, accessSource: 'pro_member_active' });
  });

  it('a canceled plan earns no subscription stamp', async () => {
    const p = await previews();
    expect(p['canceled149@example.com'].accessTier).not.toBe('subscription');
    expect(p['canceled149@example.com'].briefingsExpiresAt).not.toBe(PERIOD_END_MONTH);
  });
});
