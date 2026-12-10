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

const NOW = Date.UTC(2026, 11, 10, 15, 0, 0);
const MID = addonById('mid')!;
const ENTRY = addonById('entry')!;

interface FakeSub { id: string; status: string; items: { data: Array<{ price: { id: string } }>; has_more?: boolean } }

function makeStripe() {
  const state = {
    customers: [] as Array<{ id: string; email: string }>,
    subs: new Map<string, FakeSub[]>(),
    sessions: [] as Array<Record<string, unknown> & { id: string; status: string; url: string; metadata: Record<string, string> }>,
    idempotent: new Map<string, unknown>(),
    sessionCreates: 0,
    customerHasMore: false,
    failSubscriptionsList: false,
    failSessionsList: false,
  };
  const withKey = async <T,>(key: string | undefined, make: () => T): Promise<T> => {
    if (key && state.idempotent.has(key)) return state.idempotent.get(key) as T;
    const made = make();
    if (key) state.idempotent.set(key, made);
    return made;
  };
  const stripe = {
    customers: {
      list: vi.fn(async ({ email }: { email: string }) => ({ data: state.customers.filter((c) => c.email === email), has_more: state.customerHasMore })),
      create: vi.fn(async (params: { email: string }, opts?: { idempotencyKey?: string }) =>
        withKey(opts?.idempotencyKey, () => {
          const c = { id: `cus_${state.customers.length + 1}`, email: params.email };
          state.customers.push(c);
          return c;
        })),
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
        create: vi.fn(async (params: Record<string, unknown>, opts?: { idempotencyKey?: string }) =>
          withKey(opts?.idempotencyKey, () => {
            state.sessionCreates += 1;
            const s = { ...params, id: `cs_${state.sessionCreates}`, status: 'open', url: `https://checkout.stripe.com/c/pay/cs_${state.sessionCreates}` } as (typeof state.sessions)[number];
            state.sessions.push(s);
            return s;
          })),
        expire: vi.fn(async (id: string) => {
          const s = state.sessions.find((x) => x.id === id);
          if (s) s.status = 'expired';
          return s;
        }),
      },
    },
  };
  return { state, stripe: stripe as unknown as Stripe };
}

const sub = (status: string, ...priceIds: string[]): FakeSub => ({ id: `sub_${priceIds.join('_')}`, status, items: { data: priceIds.map((id) => ({ price: { id } })) } });
const input = (over: Partial<Parameters<typeof createProAddonCheckout>[1]> = {}) => ({
  callerEmail: 'buyer@example.com', emails: ['buyer@example.com'], addon: MID, annual: false, now: NOW, ...over,
});

let fake: ReturnType<typeof makeStripe>;
beforeEach(() => {
  fake = makeStripe();
  fake.state.customers.push({ id: 'cus_pro', email: 'buyer@example.com' });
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
  it('two simultaneous clicks produce one session, both get the same URL', async () => {
    const [a, b] = await Promise.all([
      createProAddonCheckout(fake.stripe, input()),
      createProAddonCheckout(fake.stripe, input()),
    ]);
    expect(fake.state.sessionCreates).toBe(1);
    expect(a).toMatchObject({ ok: true });
    expect(b).toMatchObject({ ok: true });
    expect((a as { url: string }).url).toBe((b as { url: string }).url);
  });

  it('an outstanding open session for the same add-on and interval is returned, not duplicated', async () => {
    const first = await createProAddonCheckout(fake.stripe, input());
    const later = await createProAddonCheckout(fake.stripe, input({ now: NOW + 10 * 60_000 }));
    expect(fake.state.sessionCreates).toBe(1);
    expect(later).toMatchObject({ ok: true, reused: true, url: (first as { url: string }).url });
  });

  it('switching interval expires the other open checkout first, so only one can ever complete', async () => {
    await createProAddonCheckout(fake.stripe, input({ annual: false }));
    const annual = await createProAddonCheckout(fake.stripe, input({ annual: true, now: NOW + 10 * 60_000 }));
    expect(annual).toMatchObject({ ok: true, reused: false });
    const open = fake.state.sessions.filter((s) => s.status === 'open');
    expect(open).toHaveLength(1);
    expect(open[0].metadata.interval).toBe('year');
  });

  it('open sessions for another add-on are left alone', async () => {
    await createProAddonCheckout(fake.stripe, input({ addon: ENTRY }));
    await createProAddonCheckout(fake.stripe, input({ addon: MID }));
    expect(fake.state.sessions.filter((s) => s.status === 'open')).toHaveLength(2);
  });

  it('with no Stripe customer yet, one customer is created (idempotently) and carries the session', async () => {
    fake.state.customers.length = 0;
    fake.state.subs.clear();
    const [a, b] = await Promise.all([
      createProAddonCheckout(fake.stripe, input()),
      createProAddonCheckout(fake.stripe, input()),
    ]);
    expect(a).toMatchObject({ ok: true });
    expect(b).toMatchObject({ ok: true });
    expect(fake.state.customers).toHaveLength(1);
    expect(fake.state.sessionCreates).toBe(1);
  });
});
