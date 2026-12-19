/**
 * /mcp/pricing annual card monthly rate (Guardian, 2026-12-14): an annual MCP
 * plan card printed "$990/yr · 6,000 credits upfront" and, immediately below it,
 * "+ 500 credits / month". The leading "+" read as an EXTRA grant on top of the
 * 12× upfront credits, but the Stripe webhook grants ONLY the 12× upfront
 * (annual.credits === creditsPerMonth × 12) and nothing more — a buyer who adds
 * the two rows expects 12,000 credits a year and receives 6,000.
 *
 * Fix: in the annual state the monthly rate is shown WITHOUT the additive "+"
 * and is labelled as included in the upfront grant ("incl. in 6,000 upfront").
 * Monthly plans keep the "+" (the monthly grant really is N/month). App cards
 * (Pro/Teams) keep the "+" (their "MCP credits / month" is a real monthly
 * allowance, not an upfront grant).
 *
 * Found by MiniMax M3.1 Flash, written by GLM-5.2 — needs a different-LLM
 * reviewer before merge.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import UnifiedPricing from './UnifiedPricing';

describe('/mcp/pricing annual card monthly rate is not additive', () => {
  // mcpOnly renders only the MCP credit cards; annual is the default state
  // (useState(true)), so SSR shows the annual cards — the buggy surface.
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
  const text = new JSDOM(`<!doctype html><body>${html}</body>`).window.document.body.textContent ?? '';

  it('annual MCP cards do not prefix the monthly rate with a "+" (was additive)', () => {
    // Before the fix every annual card read "+ 500 credits / month" directly
    // under "6,000 credits upfront", so the two added up to a grant that does
    // not exist. The "+" must be gone in the annual state. (The Agency plan
    // renders as a custom "Enterprise / API" card with no credits line, so only
    // Entry / Mid / Growth — 6,000 / 36,000 / 60,000 upfront — carry the label.)
    expect(text).not.toContain('+500 credits');
    expect(text).not.toContain('+3,000 credits');
    expect(text).not.toContain('+5,000 credits');
  });

  it('annual MCP cards label the monthly rate as included in the upfront grant', () => {
    // annual.credits === creditsPerMonth × 12 (6,000 / 36,000 / 60,000).
    expect(text).toContain('incl. in 6,000 upfront');
    expect(text).toContain('incl. in 36,000 upfront');
    expect(text).toContain('incl. in 60,000 upfront');
  });

  it('annual MCP cards still state the upfront grant and keep the monthly figure', () => {
    // The upfront grant (note) is unchanged; the monthly figure is still named.
    expect(text).toContain('6,000 credits upfront');
    expect(text).toContain('500 credits');
  });
});
