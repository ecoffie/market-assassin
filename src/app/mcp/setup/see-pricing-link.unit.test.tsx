import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import McpSetupPage from './page';

/**
 * The setup guide's trial steps say "Start a 14-day free trial of Pro or Team first at
 * getmindy.ai/pricing", but the footer "See pricing" link opened /mcp/pricing (credit-only
 * plans for AI agents). The footer link must point at the same page the steps name.
 */
describe('setup guide footer "See pricing" link', () => {
  const html = renderToStaticMarkup(<McpSetupPage />);

  it('goes to /pricing (the Pro/Team trial page the steps name), tagged with src', () => {
    const link = html.match(/<a [^>]*href="([^"]*)"[^>]*>See pricing<\/a>/);
    expect(link?.[1]).toBe('/pricing?src=mcp_setup');
  });

  it('has no link to the credit-only /mcp/pricing page', () => {
    expect(html).not.toContain('href="/mcp/pricing"');
  });
});
