/**
 * FHC membership end: never downgrade on past_due, never revoke a flag another purchase grants, never while another
 * FHC subscription is live, and record an audit row when it does revoke (ops alert 2026-11-26/27: a paying user's
 * access_hunter_pro silently flipped to false). Drives the real webhook route with mocked Stripe / Supabase / KV.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  kvDeleted: [] as string[],
  profileUpdates: [] as Array<Record<string, unknown>>,
  audits: [] as Array<Record<string, unknown>>,
  purchases: [] as Array<{ product_id: string | null; product_name: string | null }>,
  otherSubs: [] as Array<Record<string, unknown>>,
}));

vi.mock('@vercel/kv', () => ({ kv: { del: vi.fn(async (k: string) => { h.kvDeleted.push(k); return 1; }), get: vi.fn(async () => null), set: vi.fn(async () => 'OK') } }));
vi.mock('@/lib/access/grant-audit', () => ({ recordAccessGrant: vi.fn(async (e: Record<string, unknown>) => { h.audits.push(e); }) }));
vi.mock('@/lib/stripe/subscription-mirror', () => ({ mirrorSubscription: async () => ({ ok: true }) }));
vi.mock('stripe', () => {
  class FakeStripe {
    webhooks = { constructEvent: (body: string) => JSON.parse(body) };
    customers = {
      retrieve: async () => ({ id: 'cus_1', email: 'Member@Example.com', deleted: false }),
      list: async () => ({ data: [{ id: 'cus_1' }] }),
    };
    subscriptions = { list: () => ({ async *[Symbol.asyncIterator]() { for (const s of h.otherSubs) yield s; } }) };
  }
  return { default: FakeStripe };
});
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      const chain = () => q;
      Object.assign(q, {
        select: chain, eq: (col: string) => (table === 'purchases' && col === 'user_email' ? Promise.resolve({ data: h.purchases, error: null }) : q),
        update: (u: Record<string, unknown>) => { if (table === 'user_profiles') h.profileUpdates.push(u); return { eq: async () => ({ error: null }) }; },
      });
      return q;
    },
  }),
}));

const fhcItem = { price: { id: 'price_fhc', product: 'prod_TaiXlKb350EIQs', metadata: {} } };
const event = (id: string, type: string, status: string) => ({
  id, type, livemode: true,
  data: { object: { id: 'sub_fhc', customer: 'cus_1', status, metadata: {}, items: { data: [fhcItem] } } },
});

async function post(evt: unknown) {
  const { POST } = await import('./route');
  return POST(new NextRequest('http://localhost/api/stripe-webhook', { method: 'POST', body: JSON.stringify(evt), headers: { 'stripe-signature': 't=1,v1=x' } }));
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://sb.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  h.kvDeleted = []; h.profileUpdates = []; h.audits = []; h.purchases = []; h.otherSubs = [];
});

describe('FHC subscription end (Stripe webhook)', () => {
  it('past_due is NOT an end: no flag is touched (the silent-downgrade bug)', async () => {
    const r = await post(event('evt_pd', 'customer.subscription.updated', 'past_due'));
    expect(await r.json()).toMatchObject({ action: 'subscription_not_ended' });
    expect(h.profileUpdates).toEqual([]);
    expect(h.kvDeleted).toEqual([]);
  });

  it('canceled with a Hunter Pro purchase: Hunter Pro is kept (flag and KV), Market Assassin revoked, audit recorded', async () => {
    h.purchases = [{ product_id: 'opportunity-hunter-pro', product_name: 'Opportunity Hunter Pro' }];
    const r = await post(event('evt_c1', 'customer.subscription.deleted', 'canceled'));
    expect(await r.json()).toMatchObject({ action: 'revoked', revoked: ['access_assassin_standard'], kept: ['access_hunter_pro'] });
    expect(h.profileUpdates).toHaveLength(1);
    expect(h.profileUpdates[0]).toMatchObject({ access_assassin_standard: false });
    expect(h.profileUpdates[0]).not.toHaveProperty('access_hunter_pro');
    expect(h.kvDeleted).toContain('ma:member@example.com');
    expect(h.kvDeleted).not.toContain('ospro:member@example.com');
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({ email: 'member@example.com', action: 'revoke', source: 'stripe_webhook' });
  });

  it('canceled while another FHC subscription is live: nothing is revoked', async () => {
    h.otherSubs = [{ id: 'sub_fhc_2', status: 'active', items: { data: [fhcItem] } }];
    const r = await post(event('evt_c2', 'customer.subscription.deleted', 'canceled'));
    expect(await r.json()).toMatchObject({ action: 'fhc_access_kept' });
    expect(h.profileUpdates).toEqual([]);
  });

  it('canceled with no other source: both FHC flags revoked, with an audit row', async () => {
    const r = await post(event('evt_c3', 'customer.subscription.deleted', 'canceled'));
    expect(await r.json()).toMatchObject({ action: 'revoked', revoked: ['access_hunter_pro', 'access_assassin_standard'], kept: [] });
    expect(h.profileUpdates[0]).toMatchObject({ access_hunter_pro: false, access_assassin_standard: false });
    expect(h.audits).toHaveLength(1);
  });
});
