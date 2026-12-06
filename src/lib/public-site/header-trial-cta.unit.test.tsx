/**
 * The header "Start 14-day free trial" button must not be a no-op on /pricing (2026-12-06).
 * It used to link to "/pricing", so on /pricing a click just reloaded the page and a beginner
 * thought it was broken. It now links to "/pricing#plans", the anchor on the plan cards.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import SimplePricing from '@/components/public-site/pricing/SimplePricing';
import { MP_HEADER_SIGNUP_LINK } from './chrome';
import { siteTopHtml } from './site-nav';

const doc = (html: string) => new JSDOM(`<!doctype html><body>${html}</body>`).window.document;

describe('header trial button lands on the /pricing plan cards', () => {
  it('points to /pricing#plans', () => {
    expect(MP_HEADER_SIGNUP_LINK.href).toBe('/pricing#plans');
  });

  it('desktop and phone-menu trial buttons both use /pricing#plans', () => {
    const d = doc(siteTopHtml());
    const trial = [...d.querySelectorAll('a')].filter((a) => a.textContent?.trim() === MP_HEADER_SIGNUP_LINK.label);
    expect(trial.length).toBe(2);
    for (const a of trial) expect(a.getAttribute('href')).toBe('/pricing#plans');
  });

  it('the /pricing page renders the plan cards with id="plans"', () => {
    const d = doc(renderToStaticMarkup(<SimplePricing proCredits={1500} teamCredits={1000} forecastsLabel="33,000+" faqs={[]} />));
    const plans = d.getElementById('plans');
    expect(plans).not.toBeNull();
    expect(plans!.querySelectorAll('article.card').length).toBeGreaterThan(0);
  });
});

describe('phone menu closes when a menu link is tapped (same-page /pricing#plans)', () => {
  it('tapping the trial button in the open menu removes mp-menu-open and resets the burger', () => {
    const dom = new JSDOM(`<!doctype html><body>${siteTopHtml()}</body>`, { runScripts: 'dangerously' });
    const d = dom.window.document;
    const burger = d.querySelector<HTMLButtonElement>('.mp-burger')!;
    burger.click();
    expect(d.documentElement.classList.contains('mp-menu-open')).toBe(true);
    expect(burger.getAttribute('aria-expanded')).toBe('true');
    const trial = d.querySelector<HTMLAnchorElement>('#mp-menu a.mp-menu-su')!;
    expect(trial.getAttribute('href')).toBe('/pricing#plans');
    trial.addEventListener('click', (e) => e.preventDefault()); // jsdom: don't navigate
    trial.click();
    expect(d.documentElement.classList.contains('mp-menu-open')).toBe(false);
    expect(burger.getAttribute('aria-expanded')).toBe('false');
  });

  it('a click on the menu panel itself (not a link) leaves the menu open', () => {
    const dom = new JSDOM(`<!doctype html><body>${siteTopHtml()}</body>`, { runScripts: 'dangerously' });
    const d = dom.window.document;
    d.querySelector<HTMLButtonElement>('.mp-burger')!.click();
    d.querySelector<HTMLElement>('#mp-menu .mp-menu-h')!.click();
    expect(d.documentElement.classList.contains('mp-menu-open')).toBe(true);
  });
});
