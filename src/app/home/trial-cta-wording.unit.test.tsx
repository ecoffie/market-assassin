/**
 * Homepage trial CTAs (merged from #2807 + #2884 with Eric's 2026-12-05 wording):
 * every homepage trial button opens Stripe Pro trial checkout (which collects a card), so
 * each CTA reads "Start my 14-day free trial" with "Card required; cancel anytime" directly
 * under it. Checkout link, price, trial length, no-refund note, and /mcp/setup links stay intact.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@/components/public-site/PublicHeader', () => ({ default: () => null }));
vi.mock('./HomeTrialClicks', () => ({ default: () => null }));
vi.mock('./FirstRunGuide', () => ({ default: () => null }));

import HomePage from './page';
import { PRO_TRIAL_MONTHLY } from '@/components/public-site/pricing/app-plan-links';

const html = renderToStaticMarkup(<HomePage />);

describe('homepage trial CTA wording', () => {
  it.each(['home_hero', 'home_steps', 'home_final'])('%s reads "Start my 14-day free trial" with "Card required; cancel anytime" directly under it', (placement) => {
    const ctaRe = new RegExp(
      `<div class="ctas ctas-center"><a [^>]*href="${PRO_TRIAL_MONTHLY.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*data-trial="${placement}">([^<]+)<\\/a>(?:<a [^>]*data-demo="${placement}"[^>]*>[^<]+<\\/a>)?<\\/div>\\n<p class="fine">([^<]+)<\\/p>\\n<p class="refund" data-no-refund-note="">`,
    );
    const match = html.match(ctaRe);
    expect(match, `missing expected CTA + card-required block for ${placement}`).not.toBeNull();
    expect(match![1]).toBe('Start my 14-day free trial');
    expect(match![2]).toBe('Card required; cancel anytime');
  });

  it('removes the old misleading trial button labels', () => {
    expect(html).not.toContain('>Find my contracts<');
    expect(html).not.toContain('>Start step 1 now<');
  });

  it('preserves #2576 /mcp/setup links', () => {
    expect(html).toContain('href="/mcp/setup"');
  });
});
