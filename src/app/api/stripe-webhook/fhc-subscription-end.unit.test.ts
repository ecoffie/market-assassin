/**
 * FHC membership end: never downgrade on past_due, never revoke a flag another purchase grants, never while another
 * FHC subscription is live, and record an audit row when it does revoke (ops alert 2026-11-26/27: a paying user's
 * access_hunter_pro silently flipped to false). Drives the real webhook route with mocked Stripe / Supabase / KV.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { MEMBERSHIP_GRANT_ACTOR } from '@/lib/billing/membership-pro';
import { purchasesQuery } from '@/lib/billing/__test-helpers__/postgrest-purchases-mock';

const h = vi.hoisted(() => ({
  kvDeleted: [] as string[],
  profileUpdates: [] as Array<Record<string, unknown>>,
  audits: [] as Array<Record<string, unknown>>,
  purchases: [] as Array<Record<string, unknown>>,
  otherSubs: [] as Array<Record<string, unknown>>,
  settingsUpdates: [] as Array<Record<string, unknown>>,
  opsAlerts: [] as Array<Record<string, unknown>>,
  deferredCancellations: new Map<string, unknown>(),
  dedupeRegistryAlert: false,
  deferredWriteFails: false,
  listFails: false,
  kvFails: false,
  // Stripe customers as Stripe stores them; customers.list({email}) matches CASE-SENSITIVELY, like Stripe.
  customers: [{ id: 'cus_1', email: 'Member@Example.com' }] as Array<{ id: string; email: string }>,
  subsByCustomer: {} as Record<string, Array<Record<string, unknown>>>,
  proRevoked: [] as string[],
  membershipGrant: null as Record<string, unknown> | null,
  membershipRevokes: [] as Record<string, unknown>[],
  customerEmail: 'Member@Example.com',
  osproKv: null as unknown,
  kvGetFails: false,
  profileFails: false,
  advocate: false as boolean | null, // null = the private registry is unavailable
  memberGrantFails: false,
  proRevokeFails: false,
  deferredSets: [] as Array<{ key: string; value: unknown; opts: unknown }>,
  deferredDeleted: [] as string[],
  fallbackFails: false,
  fallbackRows: [] as Array<Record<string, unknown>>,
}));

vi.mock('@vercel/kv', () => ({ kv: {
  del: vi.fn(async (k: string) => {
    if (k.startsWith('stripe:deferred-cancellation:')) { h.deferredDeleted.push(k); h.deferredCancellations.delete(k); return 1; }
    if (h.kvFails) throw new Error('kv down');
    h.kvDeleted.push(k); return 1;
  }),
  get: vi.fn(async (k: string) => { if (h.kvGetFails) throw new Error('kv down'); return k.startsWith('ospro:') ? h.osproKv : null; }),
  set: vi.fn(async (key: string, value: unknown, options?: { nx?: boolean }) => {
    if (key.startsWith('stripe:deferred-cancellation:')) {
      if (h.deferredWriteFails) throw new Error('deferred store unavailable');
      if (options?.nx && h.deferredCancellations.has(key)) return null;
      h.deferredCancellations.set(key, value);
      h.deferredSets.push({ key, value, opts: options });
    }
    return 'OK';
  }),
} }));
vi.mock('@/lib/briefings/access', () => ({
  grantBriefingsAccess: vi.fn(async () => true),
  revokeBriefingsAccessBothSides: vi.fn(async (e: string) => {
    if (h.proRevokeFails) return { ok: false, wroteKv: true, wroteProfile: false, failures: ['profile update failed: db down'] };
    h.proRevoked.push(e); return { ok: true, wroteKv: true, wroteProfile: true, failures: [] };
  }),
}));
vi.mock('@/lib/mindy/advocate-accounts', () => ({ isAdvocateAccount: () => false, advocateStatus: () => h.advocate, ADVOCATE_REGISTRY_UNAVAILABLE: 'advocate registry unavailable' }));
vi.mock(import('@/lib/ops-alert-dedup'), async (importOriginal) => {
  const actual = await importOriginal();
  const shouldSendAlert: typeof actual.shouldSendAlert = (db, key, fingerprint) => {
    if (!h.dedupeRegistryAlert || !key.startsWith('stripe_webhook_registry_unavailable_retry')) {
      return actual.shouldSendAlert(db, key, fingerprint);
    }
    const sent = h.opsAlerts.some((a) => a.alertKey === key);
    return Promise.resolve(sent ? { send: false, reason: 'suppressed' } : { send: true, reason: 'new' });
  };
  return { ...actual, shouldSendAlert };
});
vi.mock('@/lib/admin/member-grants', () => ({ applyMemberGrant: vi.fn(async (input: Record<string, unknown>) => {
  if (h.memberGrantFails) return { success: false, error: 'profile write failed' };
  h.membershipRevokes.push(input); return { success: true };
}) }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: vi.fn(async (a: Record<string, unknown>) => { h.opsAlerts.push(a); return { ok: true }; }) }));
vi.mock('@/lib/access/grant-audit', () => ({ recordAccessGrant: vi.fn(async (e: Record<string, unknown>) => { h.audits.push(e); }) }));
vi.mock('@/lib/stripe/subscription-mirror', () => ({ mirrorSubscription: async () => ({ ok: true }) }));
vi.mock('stripe', () => {
  class FakeStripe {
    webhooks = { constructEvent: (body: string) => JSON.parse(body) };
    customers = {
      retrieve: async () => ({ id: 'cus_1', email: h.customerEmail, deleted: false }),
      // Like Stripe's ApiListPromise: awaitable (first page) AND async-iterable (auto-pagination).
      list: ({ email }: { email: string }) => {
        const match = () => { if (h.listFails) throw new Error('stripe down'); return h.customers.filter((c) => c.email === email); };
        return {
          then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => { try { return Promise.resolve(res({ data: match().slice(0, 20) })); } catch (e) { return Promise.resolve(rej(e)); } },
          async *[Symbol.asyncIterator]() { for (const c of match()) yield c; },
        };
      },
    };
    subscriptions = {
      list: ({ customer }: { customer: string }) => ({
        async *[Symbol.asyncIterator]() {
          for (const s of (customer === 'cus_1' ? h.otherSubs : h.subsByCustomer[customer] || [])) yield s;
        },
      }),
    };
  }
  return { default: FakeStripe };
});
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      // purchases: PostgREST-faithful filtering (eq/in exact, like/ilike wildcards incl. `*`); rows without an
      // owner in a test belong to the webhook's customer.
      if (table === 'purchases') {
        return purchasesQuery(h.purchases.map((p) => ('user_email' in p ? p : { user_email: 'member@example.com', ...p })));
      }
      const q: Record<string, unknown> = {};
      const chain = () => q;
      Object.assign(q, {
        select: chain,
        eq: () => q,
        is: () => q,
        in: () => q,
        order: () => q,
        limit: () => q,
        then: (res: (v: unknown) => unknown) => res({ data: table === 'mi_admin_grants' && h.membershipGrant ? [h.membershipGrant] : [], error: null }),
        insert: async (row: Record<string, unknown>) => {
          if (table !== 'access_grants') return { error: null };
          if (h.fallbackFails) return { error: { message: 'db down: Key (email)=(member@example.com) could not be written' } };
          h.fallbackRows.push(row); return { error: null };
        },
        update: (u: Record<string, unknown>) => {
          if (table === 'user_profiles') h.profileUpdates.push(u);
          if (table === 'user_notification_settings') h.settingsUpdates.push(u);
          const failed = table === 'user_profiles' && h.profileFails;
          return { eq: async () => ({ error: failed ? { message: 'db down' } : null }) };
        },
      });
      return q;
    },
  }),
}));

const fhcItem = { price: { id: 'price_fhc', product: 'prod_TaiXlKb350EIQs', metadata: {} } };
const alertProItem = { price: { id: 'price_ap', product: 'prod_U9rOClXY6MFcRu', metadata: {} } };
const event = (id: string, type: string, status: string, item: unknown = fhcItem, subId = 'sub_fhc') => ({
  id, type, livemode: true,
  data: { object: { id: subId, customer: 'cus_1', status, metadata: {}, items: { data: [item] } } },
});

async function post(evt: unknown) {
  const { POST } = await import('./route');
  return POST(new NextRequest('http://localhost/api/stripe-webhook', { method: 'POST', body: JSON.stringify(evt), headers: { 'stripe-signature': 't=1,v1=x' } }));
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://sb.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  h.kvDeleted = []; h.profileUpdates = []; h.audits = []; h.purchases = []; h.otherSubs = [];
  h.membershipGrant = null; h.membershipRevokes = [];
  h.deferredCancellations.clear(); h.dedupeRegistryAlert = false; h.deferredWriteFails = false;
  h.settingsUpdates = []; h.opsAlerts = []; h.listFails = false; h.kvFails = false;
  h.customers = [{ id: 'cus_1', email: 'Member@Example.com' }]; h.subsByCustomer = {}; h.proRevoked = []; h.customerEmail = 'Member@Example.com'; h.osproKv = null; h.kvGetFails = false; h.profileFails = false; h.advocate = false;
  h.memberGrantFails = false; h.proRevokeFails = false; h.deferredSets = []; h.deferredDeleted = []; h.fallbackRows = []; h.fallbackFails = false;
});

describe('FHC subscription end (Stripe webhook)', () => {
  it('past_due is NOT an end: no flag is touched (the silent-downgrade bug)', async () => {
    const r = await post(event('evt_pd', 'customer.subscription.updated', 'past_due'));
    expect(await r.json()).toMatchObject({ action: 'subscription_not_ended' });
    expect(h.profileUpdates).toEqual([]);
    expect(h.kvDeleted).toEqual([]);
  });

  it('canceled with a Hunter Pro purchase: Hunter Pro is kept (flag and KV), Market Assassin revoked, audit recorded', async () => {
    h.purchases = [{ product_id: 'opportunity-hunter-pro', product_name: 'Opportunity Hunter Pro', tier: 'hunter_pro', status: 'completed' }];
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

  it('revokes independent FHC access before asking Stripe to retry the membership decision', async () => {
    h.advocate = null;
    h.membershipGrant = { actor_email: MEMBERSHIP_GRANT_ACTOR, action: 'grant', tier: 'pro' };
    const cancellation = event('evt_fhc_registry_retry', 'customer.subscription.deleted', 'canceled');

    const first = await post(cancellation);
    expect(first.status).toBe(503);
    expect(h.profileUpdates[0]).toMatchObject({ access_hunter_pro: false, access_assassin_standard: false });
    expect(h.kvDeleted).toEqual(expect.arrayContaining(['ma:member@example.com', 'ospro:member@example.com']));
    expect(await first.json()).toMatchObject({ received: false, retry: 'membership_pro', reason: 'advocate_registry_unavailable' });

    expect(h.membershipRevokes).toEqual([]);
    h.advocate = false;
    const replay = await post(cancellation);
    expect(replay.status).toBe(200);
    expect((await replay.json()).action).toBe('revoked');
    expect(h.membershipRevokes).toEqual([expect.objectContaining({ targetEmail: 'member@example.com', tier: 'pro', action: 'revoke' })]);
  });

  it('registry outage on an FHC/Pro Member cancel: the FHC revocation still runs, the answer is 503 (Stripe retries), ops is alerted; the replay succeeds', async () => {
    h.advocate = null;
    const first = await post(event('evt_c3_outage', 'customer.subscription.deleted', 'canceled'));
    expect(first.status).toBe(503);
    expect(await first.json()).toMatchObject({ action: 'revoked', revoked: ['access_hunter_pro', 'access_assassin_standard'], retry: 'membership_pro', reason: 'advocate_registry_unavailable' });
    expect(h.profileUpdates[0]).toMatchObject({ access_hunter_pro: false, access_assassin_standard: false });
    expect(h.opsAlerts.some((a) => /waiting on the private account registry/.test(String(a.subject)))).toBe(true);
    h.advocate = false; // registry restored; Stripe redelivers the SAME event
    const replay = await post(event('evt_c3_outage', 'customer.subscription.deleted', 'canceled'));
    expect(replay.status).toBe(200);
  });

  it('a REFUNDED Hunter Pro purchase does not keep the flag (completed purchases only)', async () => {
    h.purchases = [{ product_id: 'opportunity-hunter-pro', product_name: 'Opportunity Hunter Pro', tier: 'hunter_pro', status: 'refunded' }];
    const r = await post(event('evt_rf', 'customer.subscription.deleted', 'canceled'));
    expect(await r.json()).toMatchObject({ action: 'revoked', revoked: ['access_hunter_pro', 'access_assassin_standard'], kept: [] });
    expect(h.kvDeleted).toContain('ospro:member@example.com');
  });

  it('FHC end keeps Alert Pro (KV and daily frequency) while their own Alert Pro subscription is live', async () => {
    h.otherSubs = [{ id: 'sub_ap', status: 'active', items: { data: [alertProItem] } }];
    const r = await post(event('evt_ap1', 'customer.subscription.deleted', 'canceled'));
    expect(await r.json()).toMatchObject({ action: 'revoked', keptAlertPro: true });
    expect(h.kvDeleted).not.toContain('alertpro:member@example.com');
    expect(h.kvDeleted).toContain('ma:member@example.com');
    expect(h.settingsUpdates).toEqual([]);
  });

  it('Alert Pro end keeps Alert Pro while an FHC membership (which includes it) is live', async () => {
    h.otherSubs = [{ id: 'sub_fhc', status: 'active', items: { data: [fhcItem] } }];
    const r = await post(event('evt_ap2', 'customer.subscription.deleted', 'canceled', alertProItem, 'sub_ap'));
    expect(await r.json()).toMatchObject({ action: 'alert_pro_kept', plan: { keep: 'live_fhc_subscription' } });
    expect(h.kvDeleted).toEqual([]);
    expect(h.settingsUpdates).toEqual([]);
  });

  it('Alert Pro end with no other source revokes Alert Pro AND the Hunter Pro it gave (ospro: + access_hunter_pro)', async () => {
    h.osproKv = 'true'; // what Alert Pro checkout writes
    const r = await post(event('evt_ap3', 'customer.subscription.deleted', 'canceled', alertProItem, 'sub_ap'));
    expect(await r.json()).toMatchObject({ action: 'alert_pro_revoked', revokedHunterPro: true });
    expect(h.kvDeleted).toEqual(['alertpro:member@example.com', 'ospro:member@example.com']);
    expect(h.profileUpdates).toHaveLength(1);
    expect(h.profileUpdates[0]).toMatchObject({ access_hunter_pro: false });
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({ email: 'member@example.com', capability: 'alert_pro', action: 'revoke', wroteKv: true, wroteProfile: true });
  });

  it('a failed source check keeps access AND raises an ops alert (Stripe will not redeliver a 200)', async () => {
    h.listFails = true;
    const r = await post(event('evt_cf', 'customer.subscription.deleted', 'canceled'));
    expect(await r.json()).toMatchObject({ action: 'fhc_access_kept', plan: { keep: 'check_failed' } });
    expect(h.profileUpdates).toEqual([]);
    expect(h.kvDeleted).toEqual([]);
    expect(h.opsAlerts).toHaveLength(1);
  });

  it('the audit row records the real KV outcome (wroteKv false when KV fails)', async () => {
    h.kvFails = true;
    await post(event('evt_kv', 'customer.subscription.deleted', 'canceled'));
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({ wroteKv: false });
  });

  it('another live FHC sub under a DIFFERENTLY-CASED Stripe customer is found (Stripe email filter is case-sensitive)', async () => {
    h.customers = [{ id: 'cus_1', email: 'Member@Example.com' }, { id: 'cus_2', email: 'Member@Example.com' }];
    h.subsByCustomer = { cus_2: [{ id: 'sub_fhc_b', status: 'active', items: { data: [fhcItem] } }] };
    const r = await post(event('evt_case', 'customer.subscription.deleted', 'canceled'));
    expect(await r.json()).toMatchObject({ action: 'fhc_access_kept', plan: { keep: 'other_live_fhc_subscription' } });
    expect(h.profileUpdates).toEqual([]);
  });

  it('a SUPERSEDED (duplicate) purchase row does not keep a flag', async () => {
    h.purchases = [{ product_id: 'opportunity-hunter-pro', product_name: 'Opportunity Hunter Pro', tier: 'hunter_pro', status: 'completed', superseded_by: 'p_2' }];
    const r = await post(event('evt_sup', 'customer.subscription.deleted', 'canceled'));
    expect(await r.json()).toMatchObject({ action: 'revoked', revoked: ['access_hunter_pro', 'access_assassin_standard'] });
  });

  it('more than 100 Stripe customers for one person = check failed: access kept, ops alert', async () => {
    h.customers = Array.from({ length: 101 }, (_, i) => ({ id: `cus_x${i}`, email: 'Member@Example.com' }));
    const r = await post(event('evt_many', 'customer.subscription.deleted', 'canceled'));
    expect(await r.json()).toMatchObject({ action: 'fhc_access_kept', plan: { keep: 'check_failed' } });
    expect(h.profileUpdates).toEqual([]);
    expect(h.opsAlerts).toHaveLength(1);
  });
});

describe('Mindy app subscription end (Stripe webhook): which purchases keep Pro', () => {
  const appItem = { price: { id: 'price_app', product: 'prod_UI5RXVGKsdywuf', metadata: {} } };
  const appEnd = (id: string) => event(id, 'customer.subscription.deleted', 'canceled', appItem, 'sub_app');

  it('a cancel during a registry outage answers 503 (Stripe retries); the replay with the registry back revokes', async () => {
    h.advocate = null; // outage
    const first = await post(appEnd('evt_app_outage'));
    expect(first.status).toBe(503);
    expect((await first.json())).toMatchObject({ received: false, reason: 'advocate_registry_unavailable' });
    expect(h.proRevoked).toEqual([]);
    h.advocate = false; // registry restored; Stripe redelivers the SAME event
    const replay = await post(appEnd('evt_app_outage'));
    expect(replay.status).toBe(200);
    expect((await replay.json()).result).toMatchObject({ revokedPro: true });
    expect(h.proRevoked).toEqual(['member@example.com']);
  });

  it('records each deferred cancellation exactly once even when only one daily alert is sent', async () => {
    h.advocate = null;
    h.dedupeRegistryAlert = true;
    const app = { ...appEnd('evt_deferred_app'), created: 1800000000 };
    const member = { ...event('evt_deferred_member', 'customer.subscription.deleted', 'canceled'), created: 1800000001 };

    expect((await post(app)).status).toBe(503);
    expect((await post(member)).status).toBe(503);
    expect((await post(app)).status).toBe(503);

    expect([...h.deferredCancellations.values()]).toEqual([
      { mode: 'live', eventId: 'evt_deferred_app', subscriptionId: 'sub_app', kind: 'Mindy app', eventCreated: 1800000000 },
      { mode: 'live', eventId: 'evt_deferred_member', subscriptionId: 'sub_fhc', kind: 'Pro Member (Mindy Pro)', eventCreated: 1800000001 },
    ]);
    expect(h.opsAlerts.filter((a) => a.alertKey === 'stripe_webhook_registry_unavailable_retry')).toHaveLength(1);
  });

  it('keeps the test-mode record and daily alert separate from live mode', async () => {
    h.advocate = null;
    h.dedupeRegistryAlert = true;
    const cancellation = { ...appEnd('evt_deferred_modes'), created: 1800000000 };

    expect((await post({ ...cancellation, livemode: false })).status).toBe(503);
    expect((await post(cancellation)).status).toBe(503);

    expect([...h.deferredCancellations.keys()]).toEqual([
      'stripe:deferred-cancellation:test:evt_deferred_modes',
      'stripe:deferred-cancellation:live:evt_deferred_modes',
    ]);
    expect(h.opsAlerts.map((a) => a.alertKey)).toEqual([
      'stripe_webhook_registry_unavailable_retry_test',
      'stripe_webhook_registry_unavailable_retry',
    ]);
  });

  it('both stores down after the daily alert: still 503, the event ID is logged, and it alerts under its OWN per-event key (Reviewer B #3098 item 2)', async () => {
    h.advocate = null;
    h.dedupeRegistryAlert = true;
    await post(appEnd('evt_deferred_before_store_outage'));
    h.deferredWriteFails = true;
    h.fallbackFails = true;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await post(appEnd('evt_deferred_store_outage'))).status).toBe(503);
      expect(log).toHaveBeenCalledWith('[stripe-webhook] deferred cancellation record was not persisted:', 'evt_deferred_store_outage', expect.arrayContaining([expect.stringMatching(/^kv:/), expect.stringMatching(/^supabase:/)]));
      expect(h.opsAlerts.filter((a) => a.alertKey === 'stripe_webhook_registry_unavailable_retry')).toHaveLength(1);
      const unpersisted = h.opsAlerts.filter((a) => a.alertKey === 'stripe_webhook_registry_unavailable_retry_unpersisted');
      expect(unpersisted).toHaveLength(1);
      expect(String(unpersisted[0].html)).toMatch(/evt_deferred_store_outage/);
      expect(String(unpersisted[0].subject)).toMatch(/NO durable record/);
    } finally {
      log.mockRestore();
    }
  });

  // Reviewer B (Gemini) on #3098: alertRegistryRetry put the customer's email into the Slack ops alert.
  describe('registry-retry ops alert carries Stripe ids only, never the customer email', () => {
    const allAlertText = () => JSON.stringify(h.opsAlerts);
    const FHC_EMAIL = 'member@example.com';

    it('Mindy app cancel, record persisted: the alert names the subscription and event, not the email', async () => {
      h.advocate = null;
      expect((await post(appEnd('evt_pii_app'))).status).toBe(503);
      const alerts = h.opsAlerts.filter((a) => /waiting on the private account registry/.test(String(a.subject)));
      expect(alerts).toHaveLength(1);
      expect(String(alerts[0].html)).toMatch(/sub_app/);
      expect(String(alerts[0].html)).toMatch(/evt_pii_app/);
      expect(allAlertText()).not.toContain(FHC_EMAIL);
      expect(allAlertText()).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/i);
    });

    it('FHC/Pro Member cancel during the outage: no email in the alert', async () => {
      h.advocate = null;
      expect((await post(event('evt_pii_fhc', 'customer.subscription.deleted', 'canceled'))).status).toBe(503);
      expect(h.opsAlerts.some((a) => /waiting on the private account registry/.test(String(a.subject)))).toBe(true);
      expect(allAlertText()).not.toContain(FHC_EMAIL);
    });

    it('no durable record could be written and the store error echoes the email: the alert still has no email', async () => {
      h.advocate = null;
      h.deferredWriteFails = true;
      h.fallbackFails = true;
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        expect((await post(appEnd('evt_pii_unpersisted'))).status).toBe(503);
      } finally {
        log.mockRestore();
      }
      const unpersisted = h.opsAlerts.filter((a) => a.alertKey === 'stripe_webhook_registry_unavailable_retry_unpersisted');
      expect(unpersisted).toHaveLength(1);
      expect(String(unpersisted[0].html)).toMatch(/\[email removed\]/);
      expect(String(unpersisted[0].html)).toMatch(/evt_pii_unpersisted/);
      expect(allAlertText()).not.toContain(FHC_EMAIL);
    });
  });

  it('app cancel during a registry outage also alerts ops (Stripe only retries for about 3 days)', async () => {
    h.advocate = null;
    const r = await post(appEnd('evt_app_outage_alert'));
    expect(r.status).toBe(503);
    expect(h.opsAlerts.some((a) => /Mindy app subscription end is waiting on the private account registry/.test(String(a.subject)))).toBe(true);
  });

  it('a completed lifetime bundle purchase keeps Pro', async () => {
    h.purchases = [{ product_id: 'ultimate-govcon-bundle', product_name: 'Ultimate GovCon Bundle', status: 'completed' }];
    const r = await post(appEnd('evt_app1'));
    expect((await r.json()).result).toMatchObject({ action: 'kept', keep: 'lifetime_purchase' });
    expect(h.proRevoked).toEqual([]);
  });

  it('a REFUNDED lifetime bundle purchase does not keep Pro: Pro is revoked', async () => {
    h.purchases = [{ product_id: 'ultimate-govcon-bundle', product_name: 'Ultimate GovCon Bundle', status: 'refunded' }];
    const r = await post(appEnd('evt_app2'));
    expect((await r.json()).result).toMatchObject({ revokedPro: true });
    expect(h.proRevoked).toEqual(['member@example.com']);
  });

  it('a SUPERSEDED duplicate lifetime row does not keep Pro either', async () => {
    h.purchases = [{ product_id: 'ultimate-govcon-bundle', product_name: 'Ultimate GovCon Bundle', status: 'completed', superseded_by: 'p_9' }];
    await post(appEnd('evt_app3'));
    expect(h.proRevoked).toEqual(['member@example.com']);
  });

  it('a WILDCARD customer email (*@…) never keeps Pro on another buyer\'s purchase', async () => {
    h.customerEmail = '*@Example.com';
    h.customers = [{ id: 'cus_1', email: '*@Example.com' }];
    h.purchases = [{ user_email: 'victim@example.com', product_id: 'ultimate-govcon-bundle', product_name: 'Ultimate GovCon Bundle', status: 'completed' }];
    await post(appEnd('evt_app4'));
    expect(h.proRevoked).toEqual(['*@example.com']);
  });

  it('a WILDCARD customer email (%…) never keeps FHC flags on another buyer\'s purchase', async () => {
    h.customerEmail = '%@example.com';
    h.customers = [{ id: 'cus_1', email: '%@example.com' }];
    h.purchases = [{ user_email: 'victim@example.com', product_id: 'opportunity-hunter-pro', tier: 'hunter_pro', status: 'completed' }];
    const r = await post(event('evt_wc', 'customer.subscription.deleted', 'canceled'));
    expect(await r.json()).toMatchObject({ action: 'revoked', revoked: ['access_hunter_pro', 'access_assassin_standard'], kept: [] });
  });

  it('a failed other-source check on the app path keeps Pro AND raises an ops alert', async () => {
    h.listFails = true;
    const r = await post(appEnd('evt_app5'));
    expect((await r.json()).result).toMatchObject({ action: 'kept', keep: 'check_failed' });
    expect(h.proRevoked).toEqual([]);
    expect(h.opsAlerts).toHaveLength(1);
  });
});

describe('Alert Pro cancellation gaps (replaces #1675/#1676)', () => {
  const apEnd = (id: string, status = 'canceled') => event(id, 'customer.subscription.deleted', status, alertProItem, 'sub_ap');

  it('a completed Hunter Pro purchase keeps ospro: and access_hunter_pro; Alert Pro itself still ends', async () => {
    h.osproKv = 'true';
    h.purchases = [{ product_id: 'opportunity-hunter-pro', product_name: 'Opportunity Hunter Pro', tier: 'hunter_pro', status: 'completed' }];
    const r = await post(apEnd('evt_g1'));
    expect(await r.json()).toMatchObject({ action: 'alert_pro_revoked', revokedHunterPro: false, hunterKeptBy: 'purchase' });
    expect(h.kvDeleted).toEqual(['alertpro:member@example.com']);
    expect(h.profileUpdates).toEqual([]);
  });

  it('a bundle that includes Hunter Pro keeps it too', async () => {
    h.purchases = [{ product_id: 'ultimate-govcon-bundle', product_name: 'Ultimate GovCon Bundle', bundle: 'ultimate', status: 'completed' }];
    const r = await post(apEnd('evt_g2'));
    expect(await r.json()).toMatchObject({ revokedHunterPro: false, hunterKeptBy: 'purchase' });
    expect(h.kvDeleted).not.toContain('ospro:member@example.com');
  });

  it('an ospro: value written by an access-code purchase / admin grant (an object, not the checkout\'s "true") is kept', async () => {
    h.osproKv = { email: 'member@example.com', grantedAt: '2026-01-01' };
    const r = await post(apEnd('evt_g3'));
    expect(await r.json()).toMatchObject({ revokedHunterPro: false, hunterKeptBy: 'kv_grant' });
    expect(h.kvDeleted).toEqual(['alertpro:member@example.com']);
    expect(h.profileUpdates).toEqual([]);
  });

  it('a REFUNDED Hunter Pro purchase does not keep it', async () => {
    h.purchases = [{ product_id: 'opportunity-hunter-pro', product_name: 'Opportunity Hunter Pro', tier: 'hunter_pro', status: 'refunded' }];
    const r = await post(apEnd('evt_g4'));
    expect(await r.json()).toMatchObject({ revokedHunterPro: true });
    expect(h.kvDeleted).toContain('ospro:member@example.com');
  });

  it('a failed purchases or KV read keeps everything and raises an ops alert (fail safe)', async () => {
    h.kvGetFails = true;
    const r = await post(apEnd('evt_g5'));
    expect(await r.json()).toMatchObject({ action: 'alert_pro_kept', plan: { keep: 'check_failed' } });
    expect(h.kvDeleted).toEqual([]);
    expect(h.profileUpdates).toEqual([]);
    expect(h.opsAlerts).toHaveLength(1);
  });

  it('cancelling never resets the alert-frequency preference (Alert Pro)', async () => {
    await post(apEnd('evt_g6'));
    expect(h.settingsUpdates).toHaveLength(1);
    expect(h.settingsUpdates[0]).toMatchObject({ subscription_status: 'canceled' });
    expect(h.settingsUpdates[0]).not.toHaveProperty('alert_frequency');
  });

  it('cancelling never resets the alert-frequency preference (FHC)', async () => {
    await post(event('evt_g7', 'customer.subscription.deleted', 'canceled'));
    expect(h.settingsUpdates).toHaveLength(1);
    expect(h.settingsUpdates[0]).not.toHaveProperty('alert_frequency');
  });

  it('a KV delete failure during Alert Pro revocation returns 500, and Stripe\'s retry of the same event is processed', async () => {
    h.kvFails = true;
    const r1 = await post(apEnd('evt_g8'));
    expect(r1.status).toBe(500);
    expect(await r1.json()).toMatchObject({ action: 'revocation_incomplete' });
    expect(h.audits[0]).toMatchObject({ wroteKv: false });
    h.kvFails = false;
    const r2 = await post(apEnd('evt_g8'));
    expect(r2.status).toBe(200);
    expect(await r2.json()).toMatchObject({ action: 'alert_pro_revoked' });
    expect(h.kvDeleted).toEqual(['alertpro:member@example.com', 'ospro:member@example.com']);
  });

  it('a KV delete failure during FHC revocation returns 500 (it returned 200, so Stripe never retried), and the retry is processed', async () => {
    h.kvFails = true;
    const r1 = await post(event('evt_g9', 'customer.subscription.deleted', 'canceled'));
    expect(r1.status).toBe(500);
    expect(await r1.json()).toMatchObject({ action: 'revocation_incomplete' });
    h.kvFails = false;
    const r2 = await post(event('evt_g9', 'customer.subscription.deleted', 'canceled'));
    expect(r2.status).toBe(200);
    expect(await r2.json()).toMatchObject({ action: 'revoked' });
    expect(h.kvDeleted).toContain('ma:member@example.com');
  });

  it('unpaid is an end (main\'s policy): Alert Pro and its Hunter Pro are revoked', async () => {
    const r = await post(event('evt_g10', 'customer.subscription.updated', 'unpaid', alertProItem, 'sub_ap'));
    expect(await r.json()).toMatchObject({ action: 'alert_pro_revoked', revokedHunterPro: true });
  });

  it('past_due is not an end: nothing is revoked', async () => {
    const r = await post(event('evt_g11', 'customer.subscription.updated', 'past_due', alertProItem, 'sub_ap'));
    expect(await r.json()).toMatchObject({ action: 'subscription_not_ended' });
    expect(h.kvDeleted).toEqual([]);
  });
});

describe('a failed profile-flag write during revocation makes Stripe retry (review follow-up on #2981)', () => {
  it('Alert Pro: a failed access_hunter_pro write returns 500 (it returned 200), and the retry of the same event is processed', async () => {
    h.profileFails = true;
    const r1 = await post(event('evt_pf1', 'customer.subscription.deleted', 'canceled', alertProItem, 'sub_ap'));
    expect(r1.status).toBe(500);
    expect(await r1.json()).toMatchObject({ action: 'revocation_incomplete', profileFailed: true, kvFailed: false });
    expect(h.audits[0]).toMatchObject({ wroteProfile: false });
    h.profileFails = false;
    const r2 = await post(event('evt_pf1', 'customer.subscription.deleted', 'canceled', alertProItem, 'sub_ap'));
    expect(r2.status).toBe(200);
    expect(await r2.json()).toMatchObject({ action: 'alert_pro_revoked', revokedHunterPro: true });
  });

  it('Alert Pro: when Hunter Pro is kept no profile write happens, so nothing can fail it', async () => {
    h.profileFails = true;
    h.purchases = [{ product_id: 'opportunity-hunter-pro', product_name: 'Opportunity Hunter Pro', tier: 'hunter_pro', status: 'completed' }];
    const r = await post(event('evt_pf2', 'customer.subscription.deleted', 'canceled', alertProItem, 'sub_ap'));
    expect(r.status).toBe(200);
    expect(h.profileUpdates).toEqual([]);
  });

  it('FHC: a failed profile-flag write returns 500 (it returned 200), and the retry is processed', async () => {
    h.profileFails = true;
    const r1 = await post(event('evt_pf3', 'customer.subscription.deleted', 'canceled'));
    expect(r1.status).toBe(500);
    expect(await r1.json()).toMatchObject({ action: 'revocation_incomplete', profileFailed: true, kvFailed: false });
    h.profileFails = false;
    const r2 = await post(event('evt_pf3', 'customer.subscription.deleted', 'canceled'));
    expect(r2.status).toBe(200);
    expect(await r2.json()).toMatchObject({ action: 'revoked' });
  });
});

describe('a revocation still failing after an hour of Stripe retries alerts ops (Reviewer B follow-up on #2988)', () => {
  const aged = (e: ReturnType<typeof event>, secondsAgo: number) => ({ ...e, created: Math.floor(Date.now() / 1000) - secondsAgo });
  const revAlerts = () => h.opsAlerts.filter((a) => a.alertKey === 'stripe_revocation_incomplete');

  it('Alert Pro: a profile write still failing on a 2h-old event sends one gated ops alert and still returns 500', async () => {
    h.profileFails = true;
    const r = await post(aged(event('evt_ra1', 'customer.subscription.deleted', 'canceled', alertProItem, 'sub_ap'), 7200));
    expect(r.status).toBe(500);
    expect(revAlerts()).toHaveLength(1);
    expect(revAlerts()[0]).toMatchObject({ dedupe: { key: 'stripe_revocation_incomplete:sub_ap' } });
    expect(String(revAlerts()[0].html)).toContain('profile write failed');
  });

  it('FHC: a KV delete still failing on a 2h-old event sends one gated ops alert', async () => {
    h.kvFails = true;
    const r = await post(aged(event('evt_ra2', 'customer.subscription.deleted', 'canceled'), 7200));
    expect(r.status).toBe(500);
    expect(revAlerts()).toHaveLength(1);
    expect(revAlerts()[0]).toMatchObject({ dedupe: { key: 'stripe_revocation_incomplete:sub_fhc' } });
    expect(String(revAlerts()[0].html)).toContain('kv write failed');
  });

  it('a first-attempt failure (fresh event) does not alert: Stripe retries first', async () => {
    h.profileFails = true;
    const r = await post(aged(event('evt_ra3', 'customer.subscription.deleted', 'canceled'), 5));
    expect(r.status).toBe(500);
    expect(revAlerts()).toHaveLength(0);
  });
});

describe('a failed Pro revocation is never acknowledged (Reviewer B #3080 item 1)', () => {
  const memberGrant = () => { h.membershipGrant = { actor_email: MEMBERSHIP_GRANT_ACTOR, action: 'grant', tier: 'pro' }; };

  it('Pro Member: a failed revoke write keeps FHC revoked, answers non-2xx, and the redelivery revokes Pro', async () => {
    memberGrant();
    h.memberGrantFails = true;
    const cancellation = event('evt_member_write_fail', 'customer.subscription.deleted', 'canceled');

    const first = await post(cancellation);
    expect(first.status).toBe(500);
    expect(await first.json()).toMatchObject({ received: false, action: 'revocation_incomplete', retry: 'membership_pro', reason: 'membership_revoke_failed' });
    // The independent FHC work was preserved, not skipped.
    expect(h.profileUpdates[0]).toMatchObject({ access_hunter_pro: false, access_assassin_standard: false });
    expect(h.kvDeleted).toEqual(expect.arrayContaining(['ma:member@example.com', 'ospro:member@example.com']));
    expect(h.membershipRevokes).toEqual([]);

    h.memberGrantFails = false; // write recovers; Stripe redelivers the SAME event
    const replay = await post(cancellation);
    expect(replay.status).toBe(200);
    expect((await replay.json()).action).toBe('revoked');
    expect(h.membershipRevokes).toEqual([expect.objectContaining({ targetEmail: 'member@example.com', tier: 'pro', action: 'revoke' })]);
  });

  it('Pro Member: a revoke that keeps failing stays retryable on EVERY redelivery until the entitlement is removed', async () => {
    memberGrant();
    h.memberGrantFails = true;
    const cancellation = event('evt_member_keeps_failing', 'customer.subscription.deleted', 'canceled');
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await post(cancellation);
      expect(r.status).toBe(500);
      expect(h.membershipRevokes).toEqual([]);
    }
    h.memberGrantFails = false;
    expect((await post(cancellation)).status).toBe(200);
    expect(h.membershipRevokes).toHaveLength(1);
    // Once removed, a further delivery is the ordinary idempotent one.
    expect((await post(cancellation)).status).toBe(200);
  });

  it('Pro Member: a revoke that THROWS is also non-2xx (it used to be swallowed as a kept check)', async () => {
    memberGrant();
    const { applyMemberGrant } = await import('@/lib/admin/member-grants');
    vi.mocked(applyMemberGrant).mockRejectedValueOnce(new Error('supabase timeout'));
    const first = await post(event('evt_member_throw', 'customer.subscription.deleted', 'canceled'));
    expect(first.status).toBe(500);
    expect(await first.json()).toMatchObject({ reason: 'membership_revoke_failed' });
  });

  it('Pro Member: a failed revoke is not hidden when FHC has nothing to revoke (purchases keep both tool flags)', async () => {
    memberGrant();
    h.memberGrantFails = true;
    h.purchases = [
      { product_id: 'opportunity-hunter-pro', product_name: 'Opportunity Hunter Pro', tier: 'hunter_pro', status: 'completed' },
      { product_id: 'market-assassin-standard', product_name: 'Market Assassin Standard', tier: 'standard', status: 'completed' },
    ];
    const r = await post(event('evt_member_nothing_fhc', 'customer.subscription.deleted', 'canceled'));
    expect(h.profileUpdates).toEqual([]);
    expect(r.status).toBe(500);
    expect(await r.json()).toMatchObject({ reason: 'membership_revoke_failed' });
  });

  it('Mindy app: a failed Pro revoke write answers 500 (it answered 200 with a check_failed alert), and the redelivery revokes', async () => {
    const appItem = { price: { id: 'price_app', product: 'prod_UI5RXVGKsdywuf', metadata: {} } };
    const appEnd = event('evt_app_write_fail', 'customer.subscription.deleted', 'canceled', appItem, 'sub_app');
    h.proRevokeFails = true;
    const first = await post(appEnd);
    expect(first.status).toBe(500);
    expect(await first.json()).toMatchObject({ received: false, action: 'revocation_incomplete' });
    expect(h.proRevoked).toEqual([]);

    h.proRevokeFails = false;
    const replay = await post(appEnd);
    expect(replay.status).toBe(200);
    expect((await replay.json()).result).toMatchObject({ revokedPro: true });
    expect(h.proRevoked).toEqual(['member@example.com']);
  });
});

describe('every deferred cancellation has a durable record (Reviewer B #3080 item 2)', () => {
  const appItem = { price: { id: 'price_app', product: 'prod_UI5RXVGKsdywuf', metadata: {} } };

  it('app path: the 503 writes one nx KV record keyed by mode and event id; the completing redelivery removes it', async () => {
    const cancel = event('evt_defer_app', 'customer.subscription.deleted', 'canceled', appItem, 'sub_app');
    h.advocate = null;
    expect((await post(cancel)).status).toBe(503);
    expect(h.deferredSets).toEqual([{
      key: 'stripe:deferred-cancellation:live:evt_defer_app',
      value: expect.objectContaining({ eventId: 'evt_defer_app', subscriptionId: 'sub_app', kind: 'Mindy app' }),
      opts: { nx: true },
    }]);
    expect(JSON.stringify(h.deferredSets[0].value)).not.toMatch(/example\.com/);
    expect(h.deferredDeleted).toEqual([]);

    h.advocate = false;
    expect((await post(cancel)).status).toBe(200);
    expect(h.deferredDeleted).toEqual(['stripe:deferred-cancellation:live:evt_defer_app']);
  });

  it('Pro Member path: the 503 writes a record and the independent FHC revocation still runs', async () => {
    h.advocate = null;
    h.membershipGrant = { actor_email: MEMBERSHIP_GRANT_ACTOR, action: 'grant', tier: 'pro' };
    const cancel = event('evt_defer_member', 'customer.subscription.deleted', 'canceled');
    expect((await post(cancel)).status).toBe(503);
    expect(h.deferredSets.map((x) => x.key)).toEqual(['stripe:deferred-cancellation:live:evt_defer_member']);
    expect(h.profileUpdates[0]).toMatchObject({ access_hunter_pro: false });

    h.advocate = false;
    expect((await post(cancel)).status).toBe(200);
    expect(h.deferredDeleted).toEqual(['stripe:deferred-cancellation:live:evt_defer_member']);
  });

  it('KV store down: the record falls back to a durable Supabase row, and Stripe still gets a retryable 503', async () => {
    h.advocate = null;
    h.deferredWriteFails = true;
    const r = await post(event('evt_defer_kv_down', 'customer.subscription.deleted', 'canceled', appItem, 'sub_app'));
    expect(r.status).toBe(503);
    expect(h.fallbackRows).toEqual([expect.objectContaining({
      capability: 'stripe_cancellation_deferred', action: 'deferred',
      metadata: expect.objectContaining({ event_id: 'evt_defer_kv_down', subscription_id: 'sub_app', mode: 'live' }),
    })]);
  });
});
