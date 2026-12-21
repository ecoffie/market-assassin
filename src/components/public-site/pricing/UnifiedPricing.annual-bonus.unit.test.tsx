/**
 * /mcp/pricing annual bonus clarity (Guardian, 2026-12-13): the "Annual bonus
 * credits" row and card section present +N (creditsPerMonth × 2) with a "+"
 * prefix and the word "bonus", which reads as EXTRA credits on top of the
 * 12× upfront grant.  But the +N is the two-free-months share ALREADY INSIDE
 * the 12× upfront number (annual.credits === creditsPerMonth × 12).  A buyer
 * who adds the row to the upfront figure expects 7,000 / 42,000 / 70,000
 * instead of the 6,000 / 36,000 / 60,000 they actually receive.
 *
 * The page must make clear the bonus is included in the upfront credits, not
 * additive.  These tests assert the SSR output of the pricing component does
 * not use a "+" prefix or the bare phrase "bonus credits" for the annual
 * bonus, and that the copy says the bonus is in the upfront grant.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import UnifiedPricing from './UnifiedPricing';

describe('/mcp/pricing annual bonus is not presented as extra credits', () => {
  const html = renderToStaticMarkup(
    <UnifiedPricing
      mcpOnly
      initialTab="mcp"
      proCredits={1500}
      teamCredits={7000}
      signupCredits={100}
      forecastsLabel="33,000+"
      faqs={[]}
    />,
  );
  const doc = new JSDOM(`<!doctype html><body>${html}</body>`).window.document;
  const text = doc.body.textContent ?? '';

  it('compare table labels the annual bonus as included in upfront', () => {
    expect(text).toContain('Annual bonus (in upfront)');
    expect(text).not.toContain('Annual bonus credits');
  });

  it('compare table bonus values have no + prefix (not additive)', () => {
    // The bonus row must not prefix values with "+", which reads as "extra".
    expect(text).not.toContain('+1,000');
    expect(text).not.toContain('+6,000');
    expect(text).not.toContain('+10,000');
  });

  it('card annual bonus item says the credits are 2 months free in the upfront grant', () => {
    expect(text).toContain('2 months free');
    expect(text).toContain('in upfront');
    // The bare phrase "bonus credits" implies an extra grant; the copy must
    // avoid it.
    expect(text).not.toContain('bonus credits');
  });
});
