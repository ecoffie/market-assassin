// @vitest-environment jsdom
/**
 * A trialing subscription must say when the trial ENDS, not "Renews" (customer call 2026-12-08: a trial customer
 * asked when the 14-day trial ends and the card only said "Trial · Renews …"). An active plan still says "Renews".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

let payload: Record<string, unknown> = {};
vi.mock('@/components/app/authHeaders', () => ({
  authedFetch: vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, ...payload }) })),
}));
vi.mock('@/components/NoRefundNote', () => ({ default: () => null }));

import SubscriptionsCard from './SubscriptionsCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function render(): Promise<HTMLElement> {
  const el = document.createElement('div');
  document.body.appendChild(el);
  await act(async () => { createRoot(el).render(<SubscriptionsCard email="pat@example.com" />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return el;
}
const base = { id: 'sub_1', kind: 'app', planName: 'Mindy Pro', amount: null, interval: 'month', cancelAtPeriodEnd: false, billedTo: 'pat@example.com' };

beforeEach(() => { document.body.innerHTML = ''; });

describe('Your subscriptions: trial end date', () => {
  it('trialing: shows "Trial ends <trial end date>" and never "Renews"', async () => {
    payload = { plan: 'pro', planLabel: 'Pro', subscriptions: [{ ...base, status: 'trialing', trialEnd: '2031-12-20T12:00:00.000Z', currentPeriodEnd: '2031-12-20T12:00:00.000Z' }] };
    const el = await render();
    expect(el.textContent).toContain('Trial ends Dec 20, 2031');
    expect(el.textContent).not.toContain('Renews');
  });

  it('trialing without trialEnd: falls back to the current period end (in Stripe the trial is the current period)', async () => {
    payload = { plan: 'pro', planLabel: 'Pro', subscriptions: [{ ...base, status: 'trialing', currentPeriodEnd: '2031-12-21T12:00:00.000Z' }] };
    const el = await render();
    expect(el.textContent).toContain('Trial ends Dec 21, 2031');
    expect(el.textContent).not.toContain('Renews');
  });

  it('active: still shows "Renews <date>"', async () => {
    payload = { plan: 'pro', planLabel: 'Pro', subscriptions: [{ ...base, status: 'active', currentPeriodEnd: '2032-01-15T12:00:00.000Z' }] };
    const el = await render();
    expect(el.textContent).toContain('Renews Jan 15, 2032');
    expect(el.textContent).not.toContain('Trial ends');
  });
});
