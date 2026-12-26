import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { applyLiveSubscriptionStamp, liveSubscriptionPeriod } from './live-subscription-stamp';

const NOW = Date.parse('2020-12-26T12:00:00Z');
const END = '2021-01-26T00:00:00.000Z';
const NONE = { briefingsAccess: 'none', briefingsExpiry: null };
const sub = (status: string, current_period_end: string | number | null = END, livemode: boolean | null = true) => ({ status, current_period_end, livemode });

describe('applyLiveSubscriptionStamp', () => {
  it('active or trialing, any price: subscription until the period ends', () => {
    expect(applyLiveSubscriptionStamp(NONE, [sub('active')], NOW)).toEqual({ briefingsAccess: 'subscription', briefingsExpiry: END });
    expect(applyLiveSubscriptionStamp(NONE, [sub('trialing')], NOW)).toEqual({ briefingsAccess: 'subscription', briefingsExpiry: END });
  });

  it('canceled, past_due, unpaid, test-mode, or an already-ended period: unchanged', () => {
    for (const s of [sub('canceled'), sub('past_due'), sub('unpaid'), sub('active', END, false), sub('active', '2020-12-01T00:00:00Z')]) {
      expect(applyLiveSubscriptionStamp(NONE, [s], NOW)).toBe(NONE);
    }
    expect(applyLiveSubscriptionStamp(NONE, [], NOW)).toBe(NONE);
  });

  it('keeps a stronger or longer grant', () => {
    const lifetime = { briefingsAccess: 'lifetime', briefingsExpiry: null };
    const excluded = { briefingsAccess: 'excluded', briefingsExpiry: null };
    const longer = { briefingsAccess: '1_year', briefingsExpiry: '2021-06-01T00:00:00.000Z' };
    const open = { briefingsAccess: '6_month', briefingsExpiry: null };
    for (const c of [lifetime, excluded, longer, open]) expect(applyLiveSubscriptionStamp(c, [sub('active')], NOW)).toBe(c);
  });

  it('replaces an expired or shorter grant, and dates a never-expiring subscription stamp to the period end', () => {
    expect(applyLiveSubscriptionStamp({ briefingsAccess: 'beta_preview', briefingsExpiry: '2020-06-30' }, [sub('active')], NOW))
      .toEqual({ briefingsAccess: 'subscription', briefingsExpiry: END });
    expect(applyLiveSubscriptionStamp({ briefingsAccess: 'subscription', briefingsExpiry: null }, [sub('active')], NOW))
      .toEqual({ briefingsAccess: 'subscription', briefingsExpiry: END });
  });

  it('uses the latest live period end, accepts Stripe seconds, and leaves an unknown end open', () => {
    expect(liveSubscriptionPeriod([sub('active'), sub('active', '2021-12-01T00:00:00Z'), sub('canceled', '2022-01-01T00:00:00Z')], NOW))
      .toEqual({ periodEnd: '2021-12-01T00:00:00.000Z' });
    expect(liveSubscriptionPeriod([sub('active', Date.parse(END) / 1000)], NOW)).toEqual({ periodEnd: END });
    expect(liveSubscriptionPeriod([sub('active', null)], NOW)).toEqual({ periodEnd: null });
  });
});

describe('every customer_classifications writer applies it', () => {
  // The webhook needs a signed Stripe event to invoke, so assert on the source (same approach as revoke-on-cancel).
  it('the Stripe webhook stamps after the price bands and product grants, before the upsert', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/app/api/webhooks/stripe/route.ts'), 'utf8');
    const at = src.indexOf('applyLiveSubscriptionStamp(classification');
    expect(at).toBeGreaterThan(src.indexOf('briefingGrantForPurchase(charge.description'));
    expect(at).toBeLessThan(src.indexOf("await supabase.from('customer_classifications').upsert({"));
  });
});
