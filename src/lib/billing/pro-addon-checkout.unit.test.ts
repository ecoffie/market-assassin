/**
 * Standalone Pro add-on checkout (Settings → Billing): the server re-checks ownership at purchase
 * time, so a Billing tab that loaded BEFORE another tab bought the add-on cannot sell it again.
 *
 * Uses a small stateful fake of Stripe (customers, subscriptions, open Checkout Sessions, request
 * idempotency keys). Fixed `now` everywhere.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import { createProAddonCheckout, ADDON_CHECKOUT_SOURCE } from './pro-addon-checkout';
import { addonById } from './pro-credit-addons';

const MID = addonById('mid')!;
const ENTRY = addonById('entry')!;

interface FakeSub { id: string; status: string; items: { data: Array<{ price: { id: string } }>; has_more?: boolean } }
type FakeSession = Record<string, unknown> & { id: string; status: string; url: string; created: number; customer: string; metadata: Record<string, string> };

function makeStripe() {
  const state = {
    customers: [] as Array<{ id: string; email: string; created: number }>,
    subs: new Map<string, FakeSub[]>(),
    sessions: [] as FakeSession[],
    sessionCreates: 0,
    replay: new Map<string, FakeSession>(),
    clock: 1_800_000_000,
    customerHasMore: false,
    failSubscriptionsList: false,
    failSessionsList: false,
  };
  const stripe = {
    customers: {
      list: vi.fn(async ({ email }: { email: string }) => ({ data: state.customers.filter((c) => c.email === email), has_more: state.customerHasMore })),
      create: vi.fn(async (params: { email: string }) => {
        const c = { id: `cus_${state.customers.length + 1}`, email: params.email, created: state.clock };
        state.customers.push(c);
        return c;
      }),
    },
    subscriptions: {
      list: vi.fn(async ({ customer }: { customer: string }) => {
        if (state.failSubscriptionsList) throw new Error('stripe down');
        return { data: state.subs.get(customer) ?? [], has_more: false };
      }),
    },
    checkout: {
      sessions: {
        list: vi.fn(async ({ customer, status }: { customer: string; status: string }) => {
          if (state.failSessionsList) throw new Error('stripe down');
          return { data: state.sessions.filter((s) => s.customer === customer && s.status === status), has_more: false };
        }),
        // Like Stripe: the same idempotency key replays the first response, even if that session has since expired.
        create: vi.fn(async (params: Record<string, unknown>, opts?: { idempotencyKey?: string }) => {
          const replayed = opts?.idempotencyKey ? state.replay.get(opts.idempotencyKey) : undefined;
          if (replayed) return replayed;
          state.sessionCreates += 1;
          const s = { ...params, id: `cs_${String(state.sessionCreates).padStart(3, '0')}`, status: 'open', created: state.clock, url: `https://checkout.stripe.com/c/pay/cs_${state.sessionCreates}` } as FakeSession;
          state.sessions.push(s);
          if (opts?.idempotencyKey) state.replay.set(opts.idempotencyKey, s);
          return s;
        }),
        retrieve: vi.fn(async (id: string) => state.sessions.find((x) => x.id === id)),
        expire: vi.fn(async (id: string) => {
          const s = state.sessions.find((x) => x.id === id);
          if (!s || s.status !== 'open') throw new Error('Only open sessions can be expired');
          s.status = 'expired';
          return s;
        }),
      },
    },
  };
  return { state, stripe: stripe as unknown as Stripe };
}

const sub = (status: string, ...priceIds: string[]): FakeSub => ({ id: `sub_${priceIds.join('_')}`, status, items: { data: priceIds.map((id) => ({ price: { id } })) } });
const input = (over: Partial<Parameters<typeof createProAddonCheckout>[1]> = {}) => ({
  callerEmail: 'buyer@example.com', emails: ['buyer@example.com'], addon: MID, annual: false, ...over,
});
const openSessions = () => fake.state.sessions.filter((s) => s.status === 'open');

let fake: ReturnType<typeof makeStripe>;
beforeEach(() => {
  fake = makeStripe();
  fake.state.customers.push({ id: 'cus_pro', email: 'buyer@example.com', created: 1 });
  fake.state.subs.set('cus_pro', [sub('active', 'price_pro_mo')]);
});

describe('createProAddonCheckout: ownership is re-read from Stripe at purchase time', () => {
  it('creates one standalone checkout on the caller customer when the add-on is not owned', async () => {
    const res = await createProAddonCheckout(fake.stripe, input());
    expect(res).toMatchObject({ ok: true, reused: false });
    expect(fake.state.sessionCreates).toBe(1);
    expect(fake.state.sessions[0]).toMatchObject({
      mode: 'subscription',
      customer: 'cus_pro',
      line_items: [{ price: MID.monthlyPriceId, quantity: 1 }],
      metadata: { pro_addon: 'mid', interval: 'month', source: ADDON_CHECKOUT_SOURCE },
    });
  });

  it('STALE TAB: a combined Pro + add-on checkout finished after the tab loaded is refused (409), nothing created', async () => {
    // The Billing tab loaded with no add-on. Meanwhile another tab completed Pro + Mid (trialing).
    fake.state.subs.set('cus_pro', [sub('trialing', 'price_pro_mo', MID.monthlyPriceId)]);
    const res = await createProAddonCheckout(fake.stripe, input());
    expect(res).toMatchObject({ ok: false, code: 'addon_already_active', httpStatus: 409 });
    expect(fake.state.sessionCreates).toBe(0);
    expect(fake.stripe.customers.create).not.toHaveBeenCalled();
  });

  it('is idempotent: the same refusal every time, never a session', async () => {
    fake.state.subs.set('cus_pro', [sub('active', 'price_pro_mo'), sub('active', MID.monthlyPriceId)]);
    for (let i = 0; i < 3; i++) {
      expect(await createProAddonCheckout(fake.stripe, input())).toMatchObject({ ok: false, code: 'addon_already_active' });
    }
    expect(fake.state.sessionCreates).toBe(0);
  });

  it('refuses the add-on at either interval (an annual add-on blocks a monthly purchase)', async () => {
    fake.state.subs.set('cus_pro', [sub('active', 'price_pro_mo', MID.annualPriceId)]);
    expect(await createProAddonCheckout(fake.stripe, input({ annual: false }))).toMatchObject({ ok: false, code: 'addon_already_active' });
  });

  it('counts an add-on held on a verified LINKED email', async () => {
    fake.state.customers.push({ id: 'cus_work', email: 'work@example.com' });
    fake.state.subs.set('cus_work', [sub('trialing', 'price_pro_mo', MID.monthlyPriceId)]);
    const res = await createProAddonCheckout(fake.stripe, input({ emails: ['buyer@example.com', 'work@example.com'] }));
    expect(res).toMatchObject({ ok: false, code: 'addon_already_active' });
    expect(fake.state.sessionCreates).toBe(0);
  });

  it('counts an unpaid-first-invoice (incomplete) add-on subscription as owned; a canceled one is not', async () => {
    fake.state.subs.set('cus_pro', [sub('incomplete', MID.monthlyPriceId)]);
    expect(await createProAddonCheckout(fake.stripe, input())).toMatchObject({ ok: false, code: 'addon_already_active' });
    fake.state.subs.set('cus_pro', [sub('canceled', MID.monthlyPriceId), sub('incomplete_expired', MID.monthlyPriceId)]);
    expect(await createProAddonCheckout(fake.stripe, input())).toMatchObject({ ok: true });
  });

  it('a different add-on is still sellable', async () => {
    fake.state.subs.set('cus_pro', [sub('active', 'price_pro_mo', MID.monthlyPriceId)]);
    expect(await createProAddonCheckout(fake.stripe, input({ addon: ENTRY }))).toMatchObject({ ok: true });
  });
});

describe('createProAddonCheckout: fails closed', () => {
  it('refuses (503) and creates nothing when the subscription read fails', async () => {
    fake.state.failSubscriptionsList = true;
    const res = await createProAddonCheckout(fake.stripe, input());
    expect(res).toMatchObject({ ok: false, code: 'ownership_unverified', httpStatus: 503 });
    expect(fake.state.sessionCreates).toBe(0);
  });

  it('refuses when the customer list is incomplete', async () => {
    fake.state.customerHasMore = true;
    expect(await createProAddonCheckout(fake.stripe, input())).toMatchObject({ ok: false, code: 'ownership_unverified' });
    expect(fake.state.sessionCreates).toBe(0);
  });

  it('refuses when a subscription lists more items than one page returned', async () => {
    fake.state.subs.set('cus_pro', [{ id: 'sub_big', status: 'active', items: { data: [{ price: { id: 'price_pro_mo' } }], has_more: true } }]);
    expect(await createProAddonCheckout(fake.stripe, input())).toMatchObject({ ok: false, code: 'ownership_unverified' });
    expect(fake.state.sessionCreates).toBe(0);
  });

  it('refuses when the open-session listing fails', async () => {
    fake.state.failSessionsList = true;
    expect(await createProAddonCheckout(fake.stripe, input())).toMatchObject({ ok: false, code: 'checkout_unavailable', httpStatus: 503 });
    expect(fake.state.sessionCreates).toBe(0);
  });
});

describe('createProAddonCheckout: concurrent and outstanding attempts', () => {
  it('two simultaneous same-interval clicks leave ONE open session and both get its URL', async () => {
    const [a, b] = await Promise.all([createProAddonCheckout(fake.stripe, input()), createProAddonCheckout(fake.stripe, input())]);
    expect(openSessions()).toHaveLength(1);
    expect(a).toMatchObject({ ok: true });
    expect(b).toMatchObject({ ok: true });
    expect((a as { url: string }).url).toBe(openSessions()[0].url);
    expect((b as { url: string }).url).toBe(openSessions()[0].url);
  });

  it('RACE: simultaneous monthly + annual clicks can never leave two open sessions; the loser is told to retry', async () => {
    const [m, y] = await Promise.all([
      createProAddonCheckout(fake.stripe, input({ annual: false })),
      createProAddonCheckout(fake.stripe, input({ annual: true })),
    ]);
    expect(openSessions()).toHaveLength(1);
    const survivor = openSessions()[0];
    const results = [m, y];
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => r.ok)).toMatchObject({ url: survivor.url });
    expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, code: 'checkout_busy', httpStatus: 503 });
  });

  it('three-way race (monthly, annual, monthly) still ends with exactly one open session', async () => {
    await Promise.all([
      createProAddonCheckout(fake.stripe, input({ annual: false })),
      createProAddonCheckout(fake.stripe, input({ annual: true })),
      createProAddonCheckout(fake.stripe, input({ annual: false })),
    ]);
    expect(openSessions()).toHaveLength(1);
  });

  it('an outstanding open session for the same add-on and interval is returned, not duplicated', async () => {
    const first = await createProAddonCheckout(fake.stripe, input());
    fake.state.clock += 600;
    const later = await createProAddonCheckout(fake.stripe, input());
    expect(fake.state.sessionCreates).toBe(1);
    expect(later).toMatchObject({ ok: true, reused: true, url: (first as { url: string }).url });
  });

  it('SAME-MINUTE monthly -> annual -> monthly never returns an expired URL', async () => {
    const monthly1 = await createProAddonCheckout(fake.stripe, input({ annual: false }));
    const annual = await createProAddonCheckout(fake.stripe, input({ annual: true }));
    const monthly2 = await createProAddonCheckout(fake.stripe, input({ annual: false }));
    for (const r of [monthly1, annual, monthly2]) expect(r).toMatchObject({ ok: true });
    const survivor = openSessions();
    expect(survivor).toHaveLength(1);
    expect(survivor[0].metadata.interval).toBe('month');
    expect((monthly2 as { url: string }).url).toBe(survivor[0].url);
    expect((monthly2 as { url: string }).url).not.toBe((monthly1 as { url: string }).url);
    expect(fake.state.sessions.find((s) => s.url === (monthly1 as { url: string }).url)?.status).toBe('expired');
  });

  it('open sessions for another add-on are left alone', async () => {
    await createProAddonCheckout(fake.stripe, input({ addon: ENTRY }));
    await createProAddonCheckout(fake.stripe, input({ addon: MID }));
    expect(openSessions()).toHaveLength(2);
  });

  it('refuses (busy) when an outstanding session was paid while we were expiring it', async () => {
    const other = await createProAddonCheckout(fake.stripe, input({ annual: true }));
    const paid = fake.state.sessions.find((s) => s.url === (other as { url: string }).url)!;
    fake.stripe.checkout.sessions.list = vi.fn(async () => ({ data: [paid], has_more: false })) as never;
    paid.status = 'complete';
    expect(await createProAddonCheckout(fake.stripe, input({ annual: false }))).toMatchObject({ ok: false, code: 'checkout_busy' });
    expect(fake.state.sessionCreates).toBe(1);
  });
});

describe('createProAddonCheckout: several Stripe customers behind one account', () => {
  beforeEach(() => {
    // Duplicate record for the caller's own email (newest first in Stripe, empty), plus a linked email.
    fake.state.customers.push({ id: 'cus_dupe_empty', email: 'buyer@example.com', created: 50 });
    fake.state.customers.push({ id: 'cus_work', email: 'work@example.com', created: 20 });
  });
  const linked = () => input({ emails: ['buyer@example.com', 'work@example.com'] });

  it('attaches to the customer that holds the subscription, never creating another', async () => {
    const res = await createProAddonCheckout(fake.stripe, input());
    expect(res).toMatchObject({ ok: true });
    expect(fake.state.sessions[0].customer).toBe('cus_pro');
    expect(fake.stripe.customers.create).not.toHaveBeenCalled();
  });

  it('attaches to a linked email customer that holds the active subscription', async () => {
    fake.state.subs.clear();
    fake.state.subs.set('cus_work', [sub('active', 'price_pro_mo')]);
    await createProAddonCheckout(fake.stripe, linked());
    expect(fake.state.sessions[0].customer).toBe('cus_work');
  });

  it('finds and reuses an open session on a SIBLING duplicate customer', async () => {
    fake.state.sessions.push({ id: 'cs_old', status: 'open', url: 'https://checkout.stripe.com/c/pay/cs_old', created: 5, customer: 'cus_dupe_empty', metadata: { pro_addon: 'mid', interval: 'month', source: 'billing_pro_addon' } });
    const res = await createProAddonCheckout(fake.stripe, input());
    expect(res).toMatchObject({ ok: true, reused: true, url: 'https://checkout.stripe.com/c/pay/cs_old' });
    expect(fake.state.sessionCreates).toBe(0);
  });

  it('expires open sessions of the other interval on sibling AND linked-email customers, leaving one', async () => {
    const meta = (interval: string) => ({ pro_addon: 'mid', interval, source: 'billing_pro_addon' });
    fake.state.sessions.push(
      { id: 'cs_sib', status: 'open', url: 'u1', created: 5, customer: 'cus_dupe_empty', metadata: meta('year') },
      { id: 'cs_link', status: 'open', url: 'u2', created: 6, customer: 'cus_work', metadata: meta('year') },
    );
    const res = await createProAddonCheckout(fake.stripe, linked());
    expect(res).toMatchObject({ ok: true, reused: false });
    expect(openSessions()).toHaveLength(1);
    expect(openSessions()[0].metadata.interval).toBe('month');
    expect(fake.state.sessions.find((s) => s.id === 'cs_sib')?.status).toBe('expired');
    expect(fake.state.sessions.find((s) => s.id === 'cs_link')?.status).toBe('expired');
  });

  it('refuses when open sessions cannot be listed on every customer', async () => {
    fake.state.failSessionsList = true;
    expect(await createProAddonCheckout(fake.stripe, linked())).toMatchObject({ ok: false, code: 'checkout_unavailable' });
    expect(fake.state.sessionCreates).toBe(0);
  });

  it('with no Stripe customer anywhere, creates exactly one (get-or-create) and carries the session', async () => {
    fake.state.customers.length = 0;
    fake.state.subs.clear();
    const res = await createProAddonCheckout(fake.stripe, input());
    expect(res).toMatchObject({ ok: true });
    expect(fake.state.customers).toHaveLength(1);
    expect(fake.state.sessions[0].customer).toBe(fake.state.customers[0].id);
  });
});
