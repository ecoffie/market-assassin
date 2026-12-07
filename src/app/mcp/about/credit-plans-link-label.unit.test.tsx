import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import McpAboutPage from './page';

/**
 * /mcp/about shows "Start 14-day free trial" (→ /pricing, the app plans) next to a link to
 * /mcp/pricing, which is credit plans only — "Credit plans for using Mindy inside Claude,
 * ChatGPT, Cursor and any MCP agent … No app subscription needed." (UnifiedPricing mcpOnly).
 * A bare "See pricing" there gave a beginner no hint the two differ; /mcp already says
 * "Credit plans for AI agents" (mcp-pricing-link-label.unit.test.tsx), so /mcp/about must too.
 */
describe('/mcp/about credit-plans link next to the free trial', () => {
  const html = renderToStaticMarkup(<McpAboutPage />);
  const label = (a: string) => a.replace(/<[^>]+>/g, '').trim();
  const links = [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({ href: m[1], text: label(m[2]) }));

  it('labels both CTA links to /mcp/pricing "Credit plans for AI agents"', () => {
    expect(links.filter((l) => l.text === 'Start 14-day free trial')).toHaveLength(2);
    const credit = links.filter((l) => l.text === 'Credit plans for AI agents');
    expect(credit).toHaveLength(2);
    for (const l of credit) expect(l.href).toBe('/mcp/pricing');
  });

  it('has no bare "See pricing" link', () => {
    expect(links.filter((l) => l.text === 'See pricing')).toHaveLength(0);
  });
});
