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
