import { describe, expect, it } from 'vitest';
import { PRO_TRIAL_ANNUAL, PRO_TRIAL_MONTHLY, TEAM_TRIAL_MONTHLY } from '@/components/public-site/pricing/app-plan-links';
import {
  clearTrialStarted, confirmSessionPlan, decideRepeatTrialClick, isPostCheckoutPage, readSessionToken, isTrialCheckoutHref, markTrialStarted, TRIAL_STARTED_KEY, trialStartedRecently,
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
    // The instrumented /pricing entry point (logs checkout_started, then 302s to the payment link).
    expect(isTrialCheckoutHref('/api/checkout/start?plan=pro-monthly')).toBe(true);
    expect(isTrialCheckoutHref('https://getmindy.ai/api/checkout/start?plan=team-annual')).toBe(true);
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

describe('readSessionToken', () => {
  it('returns the token or null, and never throws', () => {
    const s = mem();
    expect(readSessionToken(s)).toBeNull();
    s.setItem('mi_beta_auth_token', 'tok');
    expect(readSessionToken(s)).toBe('tok');
    expect(readSessionToken({ getItem: () => { throw new Error('blocked'); } })).toBeNull();
  });
});

describe('confirmSessionPlan: only a server-verified plan counts; unknown is null, never "free"', () => {
  const resp = (status: number, body: unknown) => (async () => ({ ok: status < 300, status, json: async () => body })) as unknown as typeof fetch;
  it('returns the plan /api/app/me verified', async () => {
    expect(await confirmSessionPlan('tok', resp(200, { email: 'a@b.com', plan: 'free', proFeatures: false, trialCheckoutEligible: true }))).toBe('free');
    expect(await confirmSessionPlan('tok', resp(200, { email: 'a@b.com', plan: 'pro', proFeatures: true, trialCheckoutEligible: false }))).toBe('pro');
    expect(await confirmSessionPlan('tok', resp(200, { email: 'a@b.com', plan: 'team', proFeatures: true, trialCheckoutEligible: false }))).toBe('team');
  });
  it('treats proFeatures=true or trialCheckoutEligible=false as paid even if plan degraded to free (never fails open)', async () => {
    expect(await confirmSessionPlan('tok', resp(200, { email: 'a@b.com', plan: 'free', proFeatures: true, trialCheckoutEligible: false }))).toBe('pro');
    expect(await confirmSessionPlan('tok', resp(200, { email: 'a@b.com', plan: null, proFeatures: true, trialCheckoutEligible: false }))).toBe('pro');
    expect(await confirmSessionPlan('tok', resp(200, { email: 'a@b.com', plan: 'free', proFeatures: false, trialCheckoutEligible: false }))).toBe('pro');
  });
  it('null for no token, a rejected/expired token, a failed lookup, unknown proFeatures/trialCheckoutEligible on free, or missing plan', async () => {
    expect(await confirmSessionPlan(null, resp(200, { email: 'a@b.com', plan: 'free', proFeatures: false, trialCheckoutEligible: true }))).toBeNull();
    expect(await confirmSessionPlan('tok', resp(401, { error: 'unauthorized' }))).toBeNull();
    expect(await confirmSessionPlan('tok', resp(503, { error: 'auth_unavailable' }))).toBeNull();
    expect(await confirmSessionPlan('tok', (async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toBeNull();
    expect(await confirmSessionPlan('tok', resp(200, { email: 'a@b.com', plan: null, proFeatures: false, trialCheckoutEligible: null }))).toBeNull();
    expect(await confirmSessionPlan('tok', resp(200, { email: 'a@b.com', plan: 'free', proFeatures: null, trialCheckoutEligible: null }))).toBeNull();
    expect(await confirmSessionPlan('tok', resp(200, { email: 'a@b.com', plan: 'free', proFeatures: false, trialCheckoutEligible: null }))).toBeNull();
    expect(await confirmSessionPlan('tok', resp(200, { email: 'a@b.com', plan: 'free', proFeatures: false }))).toBeNull();
    expect(await confirmSessionPlan('tok', resp(200, { email: 'a@b.com', plan: 'free' }))).toBeNull();
    expect(await confirmSessionPlan('tok', resp(200, { email: 'a@b.com', plan: '   ', proFeatures: false, trialCheckoutEligible: true }))).toBeNull();
    expect(await confirmSessionPlan('tok', resp(200, { plan: 'free', proFeatures: false, trialCheckoutEligible: true }))).toBeNull();
  });
  it('bounds a stalled /api/app/me lookup and falls back to unknown (null)', async () => {
    const neverSettles = (() => new Promise(() => {})) as unknown as typeof fetch;
    expect(await confirmSessionPlan('tok', neverSettles, undefined, 15)).toBeNull();
  });
});

describe('decideRepeatTrialClick', () => {
  it('Free → checkout; any confirmed paid/trial plan → billing; unknown → finish account', () => {
    expect(decideRepeatTrialClick('free')).toBe('checkout');
    for (const p of ['pro', 'team', 'enterprise']) expect(decideRepeatTrialClick(p)).toBe('billing');
    expect(decideRepeatTrialClick(null)).toBe('again');
  });
});
