// @vitest-environment jsdom
/**
 * Pro credit add-on picker on /pricing (SimplePricing):
 *   - Selecting +3,000 credits updates the Pro card price ($149 → $398) and usage (1,500 → 4,500),
 *     and submits via a POST form to /api/checkout/pro-credits (never a GET link that crawlers can hit).
 *   - Switching to Annual updates the combined price ($332/mo) and hidden billing=annual input.
 *   - Deselecting returns to the plain Pro trial link.
 *   - Repeat-trial guard & unreadable-eligibility guard on BOTH desktop (1280px) and mobile (390px)
 *     for BOTH the Pro card form and the comparison table footer form.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import SimplePricing from './SimplePricing';
import { trialStartHref } from './app-plan-links';
import { TRIAL_AGAIN_URL, TRIAL_STARTED_KEY, trialNav } from '@/lib/billing/trial-repeat-guard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('/pricing Pro credit add-on picker', () => {
  let host: HTMLDivElement;
  let root: Root;

  async function mount(viewportWidth = 1280) {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: viewportWidth });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(<SimplePricing proCredits={1500} teamCredits={1000} forecastsLabel="33,000+" faqs={[]} />);
    });
    await act(async () => { await Promise.resolve(); });
  }

  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(trialNav, 'go').mockImplementation(() => {});
  });

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const proCard = () => [...host.querySelectorAll('article.card')].find((a) => a.querySelector('h2')?.textContent?.startsWith('Pro'))!;
  const pickAddon = (label: string) => [...proCard().querySelectorAll<HTMLButtonElement>('.addon-pick button')].find((b) => b.textContent?.includes(label))!;
  const billingBtn = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Billing period"] button')].find((b) => b.textContent?.startsWith(label))!;
  const tableProForm = () => host.querySelector<HTMLFormElement>('section.cmp tfoot form')!;

  it('defaults to the plain Pro trial link and switches to a POST checkout form when an add-on is picked', async () => {
    await mount(1280);
    expect(proCard().querySelector('.price .now')?.textContent).toBe('$149');
    expect(proCard().querySelector('a.cta')?.getAttribute('href')).toBe(trialStartHref('pro-monthly'));
    expect(proCard().querySelector('form')).toBeNull();

    await act(async () => { pickAddon('+3,000 credits').click(); });

    expect(proCard().querySelector('.price .now')?.textContent).toBe('$398');
    expect(proCard().querySelector('.usage')?.textContent).toContain('4,500 credits / month');
    const form = proCard().querySelector<HTMLFormElement>('form')!;
    expect(form).not.toBeNull();
    expect(form.getAttribute('method')).toBe('POST');
    expect(form.getAttribute('action')).toBe('/api/checkout/pro-credits?addon=mid&billing=monthly');
    expect(form.querySelector<HTMLInputElement>('input[name="addon"]')?.value).toBe('mid');
    expect(form.querySelector<HTMLInputElement>('input[name="billing"]')?.value).toBe('monthly');

    await act(async () => { billingBtn('Annual').click(); });
    expect(proCard().querySelector('.price .now')?.textContent).toBe('$332');
    expect(form.querySelector<HTMLInputElement>('input[name="billing"]')?.value).toBe('annual');

    await act(async () => { pickAddon('1,500 credits').click(); });
    expect(proCard().querySelector('form')).toBeNull();
    expect(proCard().querySelector('a.cta')).not.toBeNull();
  });

  it.each([
    ['desktop', 1280],
    ['mobile', 390],
  ] as const)('%s (%dpx): blocks both Pro card and compare-table add-on forms when a recent trial marker is set', async (_label, width) => {
    window.localStorage.setItem(TRIAL_STARTED_KEY, String(Date.now() - 60_000));
    await mount(width);
    await act(async () => { pickAddon('+3,000 credits').click(); });

    const cardForm = proCard().querySelector<HTMLFormElement>('form')!;
    const cardEvent = new Event('submit', { bubbles: true, cancelable: true });
    await act(async () => { cardForm.dispatchEvent(cardEvent); });
    expect(cardEvent.defaultPrevented).toBe(true);
    expect(trialNav.go).toHaveBeenCalledWith(TRIAL_AGAIN_URL);

    vi.mocked(trialNav.go).mockClear();
    const tblForm = tableProForm();
    const tblEvent = new Event('submit', { bubbles: true, cancelable: true });
    await act(async () => { tblForm.dispatchEvent(tblEvent); });
    expect(tblEvent.defaultPrevented).toBe(true);
    expect(trialNav.go).toHaveBeenCalledWith(TRIAL_AGAIN_URL);
  });

  it.each([
    ['desktop', 1280, 'HTTP 503', () => new Response(JSON.stringify({ error: 'auth_unavailable' }), { status: 503 })],
    ['mobile', 390, 'HTTP 503', () => new Response(JSON.stringify({ error: 'auth_unavailable' }), { status: 503 })],
    ['desktop', 1280, 'degraded trialCheckoutEligible=null', () => new Response(JSON.stringify({ email: 'u@example.com', plan: 'free', proFeatures: false, trialCheckoutEligible: null }), { status: 200 })],
    ['mobile', 390, 'degraded trialCheckoutEligible=null', () => new Response(JSON.stringify({ email: 'u@example.com', plan: 'free', proFeatures: false, trialCheckoutEligible: null }), { status: 200 })],
  ] as const)('%s (%dpx): fails closed on both forms when a signed-in user has an unreadable /api/app/me eligibility result (%s)', async (_label, width, _case, mkResponse) => {
    window.localStorage.setItem('mi_beta_auth_token', 'signed.token');
    vi.stubGlobal('fetch', vi.fn(async () => mkResponse()));
    await mount(width);
    await act(async () => { pickAddon('+5,000 credits').click(); });

    const cardForm = proCard().querySelector<HTMLFormElement>('form')!;
    expect(cardForm.querySelector<HTMLInputElement>('input[name="mi_token"]')?.value).toBe('signed.token');
    const cardEvent = new Event('submit', { bubbles: true, cancelable: true });
    await act(async () => { cardForm.dispatchEvent(cardEvent); });
    expect(cardEvent.defaultPrevented).toBe(true);
    expect(proCard().querySelector('[role="alert"]')?.textContent).toContain('could not verify your current plan');

    const tblForm = tableProForm();
    const tblEvent = new Event('submit', { bubbles: true, cancelable: true });
    await act(async () => { tblForm.dispatchEvent(tblEvent); });
    expect(tblEvent.defaultPrevented).toBe(true);
    expect(host.querySelector('section.cmp tfoot [role="alert"]')?.textContent).toContain('could not verify your current plan');
  });
});
