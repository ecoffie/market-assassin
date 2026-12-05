/**
 * Every homepage trial button ("Find my contracts" in the hero and the final band, "Start step 1 now"
 * under the steps) goes straight to the Stripe Pro trial checkout, which asks for a card. The copy next
 * to those buttons never said a card is needed, so a beginner hit an unexpected payment form.
 * /pricing already states it ("Card required for the trial. No charge for 14 days...").
 *
 * Renders the real page component so the test covers the call site.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@/components/public-site/PublicHeader', () => ({ default: () => null }));
vi.mock('./HomeTrialClicks', () => ({ default: () => null }));

import HomePage from './page';

const html = renderToStaticMarkup(<HomePage />);

/** Text of the section that holds a trial button. */
function sectionOf(dataTrial: string): string {
  const at = html.indexOf(`data-trial="${dataTrial}"`);
  expect(at, dataTrial).toBeGreaterThan(-1);
  const sectionStart = html.lastIndexOf('<section', at);
  const sectionEnd = html.indexOf('</section>', at);
  return html.slice(sectionStart, sectionEnd).replace(/<[^>]+>/g, ' ');
}

describe('homepage trial buttons say a card is required', () => {
  // The steps-section button ("Start step 1 now") is handled by its own change (ecoffie/market-assassin#2884),
  // which renames it and adds "Next: enter a card" under it, so this change leaves that section alone.
  it.each(['home_hero', 'home_final'])('%s section mentions the card', (cta) => {
    expect(sectionOf(cta)).toMatch(/Card required/);
  });

  it('hero fine print', () => {
    const fine = '<p class="fine">14-day free trial · Card required, not charged until day 14 · Cancel anytime</p>';
    expect(html.split(fine).length - 1).toBe(1);
  });

  it('final band copy', () => {
    expect(html).toContain('<p>Free for 14 days. Card required; you’re not charged until the trial ends. Cancel anytime.</p>');
  });
});
