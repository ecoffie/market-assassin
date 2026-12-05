/**
 * Homepage "From signup to your first contracts in 3 minutes" section.
 *
 * Its button read "Start step 1 now" right under "STEP 1 Tell Mindy what you sell", but it goes
 * straight to the Pro trial checkout (a card form), not to a place to describe your business.
 * A beginner expected to type what they sell and hit a payment page instead.
 *
 * The button must say what it does (start the 14-day trial) and a note must say the next screen
 * asks for a card. The link and its trial tracking stay unchanged.
 *
 * Renders the real page component so the test covers the call site.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@/components/public-site/PublicHeader', () => ({ default: () => null }));
vi.mock('./HomeTrialClicks', () => ({ default: () => null }));
vi.mock('./FirstRunGuide', () => ({ default: () => null }));

import HomePage from './page';
import { PRO_TRIAL_MONTHLY } from '@/components/public-site/pricing/app-plan-links';

function stepsSection(html: string): string {
  const start = html.indexOf('From signup to your first contracts in 3 minutes');
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf('</section>', start);
  return html.slice(start, end);
}

describe('homepage steps-section trial button', () => {
  const html = renderToStaticMarkup(<HomePage />);
  const section = stepsSection(html);
  const button = section.match(/<a [^>]*data-trial="home_steps"[^>]*>([^<]*)<\/a>/);

  it('keeps the same trial checkout link and tracking placement', () => {
    expect(button).not.toBeNull();
    expect(button![0]).toContain(`href="${PRO_TRIAL_MONTHLY}"`);
  });

  it('does not pretend the button opens step 1', () => {
    expect(section).not.toContain('Start step 1 now');
    expect(button![1]).not.toMatch(/step 1/i);
  });

  it('says it starts the 14-day free trial', () => {
    expect(button![1]).toBe('Start my 14-day free trial');
  });

  it('tells the reader the next screen asks for a card, and when they are charged', () => {
    const after = section.slice(section.indexOf(button![0]));
    expect(after).toContain('Next: enter a card · Not charged until day 14 · Cancel anytime');
  });

  it('keeps the no-refund note under the button', () => {
    expect(section).toContain('data-no-refund-note=""');
  });
});
