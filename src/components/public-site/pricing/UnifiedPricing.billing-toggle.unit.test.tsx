/**
 * /mcp/pricing "All plans" billing-toggle "Save up to X%" label.
 *
 * Bug (Guardian, 2026-12-13): the "All plans" billing toggle on /mcp/pricing advertised
 * "Save up to 33%" — the app Team plan's annual discount (TEAM_ANNUAL_PCT) — even though
 * /mcp/pricing renders ONLY the MCP credit plans (Entry/Mid/Growth), whose annual
 * discount is 17%. Every visible plan pill read "-17%", so "Save up to 33%" was a claim
 * the page did not back up. The label must reflect the maximum annual discount among the
 * plans actually shown on the page.
 *
 * The app /pricing page (non-mcpOnly) still exposes the Team plan at 33%, so its label
 * stays "Save up to 33%" — guarded here so the fix does not regress it.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import UnifiedPricing from './UnifiedPricing';

const baseProps = {
  initialTab: 'mcp' as const,
  proCredits: 1500,
  teamCredits: 7000,
  signupCredits: 100,
  forecastsLabel: '33,000+',
  faqs: [] as { q: string; a: string }[],
};

function render(mcpOnly?: boolean) {
  const html = renderToStaticMarkup(<UnifiedPricing {...baseProps} mcpOnly={mcpOnly} />);
  return new JSDOM(`<!doctype html><body>${html}</body>`).window.document;
}

describe('/mcp/pricing billing-toggle "Save up to" label', () => {
  it("mcpOnly page advertises the MCP plans' max annual discount (17%), not the app Team 33%", () => {
    const doc = render(true);
    const text = doc.body.textContent ?? '';
    // The MCP credit plans all carry a -17% annual pill.
    expect(text).toContain('-17%');
    // The "All plans" billing toggle must not promise a discount no visible plan offers.
    expect(text).not.toContain('Save up to 33%');
    expect(text).toContain('Save up to 17%');
  });

  it('non-mcpOnly page still advertises the app Team plan 33% discount', () => {
    const doc = render(false);
    const text = doc.body.textContent ?? '';
    expect(text).toContain('Save up to 33%');
  });
});
