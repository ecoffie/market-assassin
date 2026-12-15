/**
 * GET /api/checkout/start — the instrumented entry point for the plain /pricing trial links.
 *
 * Pins: only allow-listed plan keys resolve (no open redirect), each one 302s to its existing
 * Stripe payment link with the other query params passed through, checkout_started is recorded,
 * and the redirect still happens when recording throws.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  PRO_TRIAL_ANNUAL, PRO_TRIAL_MONTHLY, TEAM_TRIAL_ANNUAL, TEAM_TRIAL_MONTHLY,
} from '@/components/public-site/pricing/app-plan-links';

const h = vi.hoisted(() => ({ scheduleCheckoutStarted: vi.fn() }));
vi.mock('@/lib/signup-events', () => ({
  scheduleCheckoutStarted: (...args: unknown[]) => h.scheduleCheckoutStarted(...args),
}));

import { GET } from './route';

const get = (qs: string) => GET(new NextRequest(`https://getmindy.ai/api/checkout/start${qs}`));

beforeEach(() => {
  h.scheduleCheckoutStarted.mockReset();
});

describe('/api/checkout/start', () => {
  it.each([
    ['pro-monthly', PRO_TRIAL_MONTHLY],
    ['pro-annual', PRO_TRIAL_ANNUAL],
    ['team-monthly', TEAM_TRIAL_MONTHLY],
    ['team-annual', TEAM_TRIAL_ANNUAL],
  ])('plan=%s redirects 302 to its payment link', async (plan, link) => {
    const res = await get(`?plan=${plan}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(link);
  });

  it('records checkout_started for the plan', async () => {
    await get('?plan=pro-annual');
    expect(h.scheduleCheckoutStarted).toHaveBeenCalledTimes(1);
    expect(h.scheduleCheckoutStarted).toHaveBeenCalledWith('mindy-pro-year', 'pricing_trial_link', {
      plan: 'pro-annual', billing: 'annual', tier: 'briefings_annual',
    });
    await get('?plan=team-monthly');
    expect(h.scheduleCheckoutStarted).toHaveBeenLastCalledWith('mindy-team-month', 'pricing_trial_link', {
      plan: 'team-monthly', billing: 'monthly', tier: 'team_monthly',
    });
  });

  it('passes other query params through to the payment link unchanged', async () => {
    const res = await get('?plan=pro-monthly&prefilled_email=a%40b.com&client_reference_id=abc&utm_source=x');
    const loc = new URL(res.headers.get('location')!);
    expect(`${loc.origin}${loc.pathname}`).toBe(PRO_TRIAL_MONTHLY);
    expect(loc.searchParams.get('plan')).toBeNull();
    expect(loc.searchParams.get('prefilled_email')).toBe('a@b.com');
    expect(loc.searchParams.get('client_reference_id')).toBe('abc');
    expect(loc.searchParams.get('utm_source')).toBe('x');
  });

  it.each([
    '',
    '?plan=',
    '?plan=enterprise',
    '?plan=toString',
    '?plan=__proto__',
    '?plan=https://evil.example.com',
    '?plan=pro-monthly-x',
  ])('an unknown plan (%s) goes to /pricing, never off-site, and records nothing', async (qs) => {
    const res = await get(qs);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://getmindy.ai/pricing');
    expect(h.scheduleCheckoutStarted).not.toHaveBeenCalled();
  });

  it('never redirects to a URL taken from the query', async () => {
    const res = await get('?plan=pro-monthly&url=https://evil.example.com&redirect=https://evil.example.com');
    expect(new URL(res.headers.get('location')!).host).toBe(new URL(PRO_TRIAL_MONTHLY).host);
  });

  it('still redirects when recording throws', async () => {
    h.scheduleCheckoutStarted.mockImplementation(() => { throw new Error('db down'); });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await get('?plan=team-annual');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(TEAM_TRIAL_ANNUAL);
    err.mockRestore();
  });
});
