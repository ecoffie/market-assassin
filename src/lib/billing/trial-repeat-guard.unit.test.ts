import { describe, expect, it } from 'vitest';
import { PRO_TRIAL_ANNUAL, PRO_TRIAL_MONTHLY, TEAM_TRIAL_MONTHLY } from '@/components/public-site/pricing/app-plan-links';
import {
  clearTrialStarted, isPostCheckoutPage, isTrialCheckoutHref, markTrialStarted, TRIAL_STARTED_KEY, trialStartedRecently,
} from './trial-repeat-guard';

function mem() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
}
const DAY = 86_400_000;

describe('isTrialCheckoutHref', () => {
  it('matches every trial link, with or without a query string', () => {
    expect(isTrialCheckoutHref(PRO_TRIAL_MONTHLY)).toBe(true);
    expect(isTrialCheckoutHref(PRO_TRIAL_ANNUAL)).toBe(true);
    expect(isTrialCheckoutHref(TEAM_TRIAL_MONTHLY)).toBe(true);
    expect(isTrialCheckoutHref(`${PRO_TRIAL_MONTHLY}?prefilled_email=a%40b.com`)).toBe(true);
    expect(isTrialCheckoutHref('/api/checkout/pro-credits?addon=mid&billing=monthly')).toBe(true);
    expect(isTrialCheckoutHref('https://getmindy.ai/api/checkout/pro-credits?addon=growth&billing=annual')).toBe(true);
  });
  it('leaves paid checkouts, credit packs and site links alone', () => {
    expect(isTrialCheckoutHref('https://buy.stripe.com/dRmfZi9UO3MS20RdpefnO0C')).toBe(false);
    expect(isTrialCheckoutHref('https://buy.stripe.com/28EfZi5Ey97cgVL3OEfnO15')).toBe(false);
    expect(isTrialCheckoutHref('/pricing')).toBe(false);
    expect(isTrialCheckoutHref('')).toBe(false);
    expect(isTrialCheckoutHref(null)).toBe(false);
  });
});

describe('isPostCheckoutPage', () => {
  it('is the page Stripe redirects to after a trial checkout', () => {
    expect(isPostCheckoutPage('/app/signup', '?paid=1')).toBe(true);
    expect(isPostCheckoutPage('/app/signup/', '?paid=1&utm_source=x')).toBe(true);
    expect(isPostCheckoutPage('/app', '?trial=started')).toBe(true);
    expect(isPostCheckoutPage('/app/', '?trial=started&utm_source=x')).toBe(true);
    expect(isPostCheckoutPage('/app', '?trial=other')).toBe(false);
    expect(isPostCheckoutPage('/app/signup', '')).toBe(false);
    expect(isPostCheckoutPage('/pricing', '?paid=1')).toBe(false);
  });
});

describe('trial started record', () => {
  it('blocks a repeat for 14 days, then lets it through', () => {
    const s = mem();
    const t0 = Date.UTC(2026, 10, 28);
    expect(trialStartedRecently(s, t0)).toBe(false);
    markTrialStarted(s, t0);
    expect(trialStartedRecently(s, t0 + 1000)).toBe(true);
    expect(trialStartedRecently(s, t0 + 13 * DAY)).toBe(true);
    expect(trialStartedRecently(s, t0 + 14 * DAY)).toBe(false);
  });
  it('clears for "starting a trial for someone else"', () => {
    const s = mem();
    markTrialStarted(s, 1000);
    clearTrialStarted(s);
    expect(trialStartedRecently(s, 2000)).toBe(false);
  });
  it('ignores junk and never throws when storage is blocked', () => {
    const s = mem();
    s.setItem(TRIAL_STARTED_KEY, 'nope');
    expect(trialStartedRecently(s, 5)).toBe(false);
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
    expect(() => markTrialStarted(blocked)).not.toThrow();
    expect(() => clearTrialStarted(blocked)).not.toThrow();
    expect(trialStartedRecently(blocked)).toBe(false);
  });
});
