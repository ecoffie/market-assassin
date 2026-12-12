import { describe, expect, it } from 'vitest';
import type Stripe from 'stripe';
import { describeSubscription, subscriptionKind } from './subscription-list';
import { SUBSCRIPTION_PLANS } from '@/lib/mcp/packages';
import { MINDY_APP_PRODUCT, MINDY_TEAM_PRICES } from './app-subscription-end';
import { TEAM_SEAT_MONTHLY_PRICE_IDS } from './team-seat-plans';

function sub(over: {
  priceId?: string;
  meta?: Record<string, string>;
  cancel?: boolean;
  status?: string;
  product?: string;
  amount?: number;
} = {}) {
  return {
    id: 'sub_1',
    status: over.status ?? 'active',
    cancel_at_period_end: !!over.cancel,
    metadata: over.meta ?? {},
    items: {
      data: [
        {
          current_period_end: 1_800_000_000,
          price: { id: over.priceId ?? 'price_app_pro', product: over.product ?? MINDY_APP_PRODUCT, unit_amount: over.amount ?? 14900, currency: 'usd', nickname: null, recurring: { interval: 'month' } },
        },
      ],
    },
  } as unknown as Stripe.Subscription;
}

describe('subscription list', () => {
  it('an MCP credits plan is recognised by its Stripe price id', () => {
    const mcpPrice = SUBSCRIPTION_PLANS[0].monthly.priceId;
    expect(subscriptionKind(sub({ priceId: mcpPrice }))).toBe('mcp');
  });

  it('…or by the mcp_subscription checkout metadata', () => {
    expect(subscriptionKind(sub({ meta: { type: 'mcp_subscription' } }))).toBe('mcp');
  });

  it('anything else is the Mindy app subscription', () => {
    expect(subscriptionKind(sub())).toBe('app');
  });

  it('describes price, renewal, cancel state and who it is billed to', () => {
    const row = describeSubscription(sub({ cancel: true }), 'Mindy Pro', 'a@b.com');
    expect(row).toMatchObject({ kind: 'app', planName: 'Mindy Pro', amount: 149, interval: 'month', cancelAtPeriodEnd: true, billedTo: 'a@b.com' });
    expect(row.currentPeriodEnd).toBe(new Date(1_800_000_000 * 1000).toISOString());
  });

  it('a trialing plan carries its Stripe trial_end so the card can say when the trial ends', () => {
    const s = { ...sub({ status: 'trialing' }), trial_end: 1_799_000_000 } as unknown as Stripe.Subscription;
    expect(describeSubscription(s, 'Mindy Pro', 'a@b.com').trialEnd).toBe(new Date(1_799_000_000 * 1000).toISOString());
    expect(describeSubscription(sub(), 'Mindy Pro', 'a@b.com').trialEnd).toBeNull();
  });

  describe('appTier (structured Mindy tier; planName is "Mindy Ai" for both Pro and Team)', () => {
    it('Mindy Pro is pro', () => {
      const row = describeSubscription(sub(), 'Mindy Ai', 'a@b.com');
      expect(row.appTier).toBe('pro');
    });

    it('classic Team (Team price id, and the $499 / $4,027 amounts) is team', () => {
      const [teamPriceId] = [...MINDY_TEAM_PRICES];
      expect(describeSubscription(sub({ priceId: teamPriceId, amount: 49900 }), 'Mindy Ai', 'a@b.com').appTier).toBe('team');
      expect(describeSubscription(sub({ priceId: 'price_x', amount: 402700 }), 'Mindy Ai', 'a@b.com').appTier).toBe('team');
      expect(describeSubscription(sub({ priceId: 'price_x', meta: { tier: 'team' } }), 'Mindy Ai', 'a@b.com').appTier).toBe('team');
    });

    it('seat-based Team on the Mindy app product (planName "Mindy Ai") is team', () => {
      const row = describeSubscription(
        sub({ priceId: TEAM_SEAT_MONTHLY_PRICE_IDS[3], status: 'trialing', amount: 123400 }),
        'Mindy Ai',
        'a@b.com',
      );
      expect(row).toMatchObject({ kind: 'app', planName: 'Mindy Ai', appTier: 'team' });
    });

    it('a non-Mindy product on the shared Stripe account is null, whatever its price or name', () => {
      const fhc = sub({ product: 'prod_TPVg3YGHuYHE08', status: 'trialing' });
      expect(describeSubscription(fhc, 'Pro Member Group (Free Trial) - Monthly', 'a@b.com')).toMatchObject({ kind: 'app', appTier: null });
      const academy = sub({ product: 'prod_academy_course', priceId: 'price_academy', amount: 9900 });
      expect(describeSubscription(academy, 'Academy', 'a@b.com').appTier).toBeNull();
      const teamNamed = sub({ product: 'prod_other', amount: 49900 });
      expect(describeSubscription(teamNamed, 'Team Coaching', 'a@b.com').appTier).toBeNull();
    });

    it('an MCP credits plan is null', () => {
      const mcpPrice = SUBSCRIPTION_PLANS[0].monthly.priceId;
      expect(describeSubscription(sub({ priceId: mcpPrice, product: 'prod_mcp' }), 'Mindy MCP', 'a@b.com')).toMatchObject({ kind: 'mcp', appTier: null });
      expect(describeSubscription(sub({ meta: { type: 'mcp_subscription' } }), 'Mindy MCP', 'a@b.com').appTier).toBeNull();
    });
  });
});
