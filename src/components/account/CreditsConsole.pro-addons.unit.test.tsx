// @vitest-environment jsdom
/**
 * CreditsConsole — ProCreditAddons ("Get more credits every month — Adds to your plan's monthly
 * credits") renders only for Pro members. Free users and Team members do not see it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@/components/billing/SubscriptionsCard', () => ({ default: () => null }));
vi.mock('@/components/account/team-section', () => ({ TeamSection: () => null }));
vi.mock('@/app/mcp/catalog-ui', () => ({ McpNav: () => null, MCP_URL: 'https://getmindy.ai/api/mcp' }));
vi.mock('@/app/mcp/usage-charts', () => ({
  UsageKpis: () => null,
  UsageOverTime: () => null,
  SpendByTool: () => null,
  ActivityLog: () => null,
}));

import CreditsConsole from './CreditsConsole';
import { PENDING_ADDON_KEY, addonById } from '@/lib/billing/pro-credit-addons';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('CreditsConsole — ProCreditAddons gating', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    window.history.replaceState({}, '', '/app?panel=settings&section=credits&tab=billing');
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function stubPlan(plan: 'free' | 'pro' | 'team', subscriptions: Array<{ creditAddonIds: string[] }> | null = []) {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/mcp/session')) {
        return new Response(JSON.stringify({ success: true, email: 'user@example.com' }), { status: 200 });
      }
      if (url.startsWith('/api/app/me')) {
        return new Response(JSON.stringify({ email: 'user@example.com', plan }), { status: 200 });
      }
      if (url.startsWith('/api/app/billing/subscriptions')) {
        return new Response(JSON.stringify({ success: true, subscriptions }), { status: 200 });
      }
      if (url.startsWith('/api/mcp/account')) {
        return new Response(JSON.stringify({ success: true, balance: 1500, recentCalls: [], usage: null }), { status: 200 });
      }
      if (url.startsWith('/api/mcp/autorecharge')) {
        return new Response(JSON.stringify({ success: true, settings: { enabled: false, hasCard: false } }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, keys: [], history: [] }), { status: 200 });
    }));
  }

  it('hides ProCreditAddons for free users', async () => {
    stubPlan('free');
    await act(async () => { root.render(<CreditsConsole embedded />); });
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector('[data-testid="pro-credit-addons"]')).toBeNull();
  });

  it('shows ProCreditAddons for Pro members on the Billing tab', async () => {
    stubPlan('pro');
    await act(async () => { root.render(<CreditsConsole embedded />); });
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector('[data-testid="pro-credit-addons"]')).not.toBeNull();
  });

  it('clears the checkout selection and offers no second checkout for the purchased add-on', async () => {
    localStorage.setItem(PENDING_ADDON_KEY, 'mid');
    stubPlan('pro', [{ creditAddonIds: ['mid'] }]);
    await act(async () => { root.render(<CreditsConsole embedded />); });
    await act(async () => { await Promise.resolve(); });

    expect(localStorage.getItem(PENDING_ADDON_KEY)).toBeNull();
    expect(host.textContent).not.toContain('Add it below to finish');
    const mid = addonById('mid')!;
    const links = [...host.querySelectorAll('a')].map((a) => a.href);
    expect(links.some((href) => href.startsWith(mid.monthlyHref) || href.startsWith(mid.annualHref))).toBe(false);
  });

  it('preserves the selection and offers no checkout when subscription ownership is unavailable', async () => {
    localStorage.setItem(PENDING_ADDON_KEY, 'mid');
    stubPlan('pro', null);
    await act(async () => { root.render(<CreditsConsole embedded />); });
    await act(async () => { await Promise.resolve(); });

    expect(localStorage.getItem(PENDING_ADDON_KEY)).toBe('mid');
    const panel = host.querySelector('[data-testid="pro-credit-addons"]');
    expect(panel?.textContent).toContain('Could not verify add-ons');
    expect(panel?.querySelector('a[href*="stripe.com"]')).toBeNull();
  });

  it('hides ProCreditAddons for Team members', async () => {
    stubPlan('team');
    await act(async () => { root.render(<CreditsConsole embedded />); });
    await act(async () => { await Promise.resolve(); });
    expect(host.querySelector('[data-testid="pro-credit-addons"]')).toBeNull();
  });
});
