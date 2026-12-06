// @vitest-environment jsdom
/**
 * Pro credit add-on picker on /pricing (SimplePricing):
 *   - Selecting +3,000 credits updates the Pro card price ($149 → $398) and usage (1,500 → 4,500),
 *     and submits via a POST form to /api/checkout/pro-credits (never a GET link that crawlers can hit).
 *   - Switching to Annual updates the combined price ($332/mo) and hidden billing=annual input.
 *   - Deselecting returns to the plain Pro trial link.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import SimplePricing from './SimplePricing';
import { PRO_TRIAL_MONTHLY } from './app-plan-links';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('/pricing Pro credit add-on picker', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(<SimplePricing proCredits={1500} teamCredits={1000} forecastsLabel="33,000+" faqs={[]} />);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const proCard = () => [...host.querySelectorAll('article.card')].find((a) => a.querySelector('h2')?.textContent?.startsWith('Pro'))!;
  const pickAddon = (label: string) => [...proCard().querySelectorAll<HTMLButtonElement>('.addon-pick button')].find((b) => b.textContent?.includes(label))!;
  const billingBtn = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Billing period"] button')].find((b) => b.textContent?.startsWith(label))!;

  it('defaults to the plain Pro trial link and switches to a POST checkout form when an add-on is picked', async () => {
    expect(proCard().querySelector('.price .now')?.textContent).toBe('$149');
    expect(proCard().querySelector('a.cta')?.getAttribute('href')).toBe(PRO_TRIAL_MONTHLY);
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
});
