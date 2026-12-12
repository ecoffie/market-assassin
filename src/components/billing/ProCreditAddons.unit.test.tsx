// @vitest-environment jsdom
/**
 * ProCreditAddons buys through the server (POST /api/app/billing/pro-addon-checkout), never a
 * reusable Stripe Payment Link, so a Billing tab that loaded before another tab bought the add-on
 * (STALE TAB) cannot sell it a second time: the server re-checks and refuses, and the tab then
 * shows the add-on as already owned.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import ProCreditAddons from './ProCreditAddons';
import { addonById } from '@/lib/billing/pro-credit-addons';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };

describe('ProCreditAddons: server-created checkout', () => {
  let host: HTMLDivElement;
  let root: Root;
  let assign: ReturnType<typeof vi.fn>;
  let checkoutResponse: () => Response;
  let checkoutBodies: Array<Record<string, unknown>>;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    assign = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, assign } });
    checkoutBodies = [];
    checkoutResponse = () => new Response(JSON.stringify({ success: true, url: 'https://checkout.stripe.com/c/pay/cs_test_1' }), { status: 200 });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/app/billing/subscriptions')) {
        // The tab's view: no add-on owned.
        return new Response(JSON.stringify({ success: true, subscriptions: [{ creditAddonIds: [] }] }), { status: 200 });
      }
      if (url.startsWith('/api/app/billing/pro-addon-checkout')) {
        checkoutBodies.push(JSON.parse(String(init?.body)));
        return checkoutResponse();
      }
      return new Response('{}', { status: 404 });
    }));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const buttonFor = (credits: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(`Add +${credits}`));

  it('offers no Stripe Payment Link at all', async () => {
    await act(async () => { root.render(<ProCreditAddons email="buyer@example.com" />); });
    await flush();
    expect(host.querySelectorAll('a[href*="buy.stripe.com"]')).toHaveLength(0);
    expect(buttonFor('3,000')).toBeTruthy();
  });

  it('sends the add-on and billing period to the server and follows the Stripe URL it returns', async () => {
    await act(async () => { root.render(<ProCreditAddons email="buyer@example.com" />); });
    await flush();
    await act(async () => { buttonFor('3,000')!.click(); });
    await flush();
    expect(checkoutBodies).toEqual([{ email: 'buyer@example.com', addon: 'mid', billing: 'monthly' }]);
    expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_test_1');
  });

  it('STALE TAB: the server refuses (409), nothing navigates, and the add-on flips to owned', async () => {
    await act(async () => { root.render(<ProCreditAddons email="buyer@example.com" />); });
    await flush();
    expect(buttonFor('3,000')).toBeTruthy(); // the stale view still offers it
    // Another tab completed Pro + 3,000 meanwhile: the server knows, this tab does not.
    checkoutResponse = () => new Response(JSON.stringify({ success: false, code: 'addon_already_active', error: 'You already have this add-on. Manage it in Billing.' }), { status: 409 });
    await act(async () => { buttonFor('3,000')!.click(); });
    await flush();

    expect(assign).not.toHaveBeenCalled();
    expect(buttonFor('3,000')).toBeUndefined();
    expect(host.textContent).toContain('Manage existing add-on in Billing');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('already have this add-on');
    // The other add-ons are unaffected.
    expect(buttonFor('500')).toBeTruthy();
    expect(addonById('mid')).toBeTruthy();
  });

  it('a refused or failed checkout (503, network error) shows a message and never navigates', async () => {
    await act(async () => { root.render(<ProCreditAddons email="buyer@example.com" />); });
    await flush();
    checkoutResponse = () => new Response(JSON.stringify({ success: false, code: 'ownership_unverified', error: 'We could not confirm your current add-ons.' }), { status: 503 });
    await act(async () => { buttonFor('500')!.click(); });
    await flush();
    expect(assign).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('could not confirm');
    expect(buttonFor('500')).toBeTruthy();

    checkoutResponse = () => { throw new Error('offline'); };
    await act(async () => { buttonFor('500')!.click(); });
    await flush();
    expect(assign).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('unavailable');
  });
});
