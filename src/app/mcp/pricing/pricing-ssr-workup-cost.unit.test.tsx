/**
 * /mcp/pricing ships server-rendered HTML. Before hydration the page has no MCP
 * catalog, so every catalog-derived credit estimate fell back to a hardcoded
 * number. The "opportunity work-ups" estimate used a stale `workupCost = 30`
 * while the live catalog prices a work-up at 50 (find_opportunities 10 +
 * get_solicitation_incumbent 20 + find_capable_contractors 20). Buyers therefore
 * saw "≈ 16 / ≈ 100 / ≈ 166 opp work-ups" and "A full work-up runs ~30 credits"
 * in the raw HTML / pre-hydration flash, then watched it snap to "≈ 10 / ≈ 60 /
 * ≈ 100" and "~50 credits" once the client fetched the catalog.
 *
 * The fix derives the server-rendered work-up cost from the SAME source the
 * catalog API uses (listPublicMcpTools → TOOL_CREDITS) and passes it into the
 * page, so the SSR number already matches the hydrated number. This test renders
 * the server component to static markup (no useEffect / no fetch) and asserts the
 * correct numbers are present at first paint — it fails on `main` where the stale
 * `30` fallback is used.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import McpPricingPage from '@/app/mcp/pricing/page';

describe('/mcp/pricing SSR work-up cost estimate', () => {
  it('uses the live catalog work-up cost (50), not the stale 30 fallback', () => {
    const html = renderToStaticMarkup(<McpPricingPage />);

    // Entry 500 / 50 = 10, Mid 3000 / 50 = 60 — the numbers the hydrated page shows.
    expect(html).toContain('≈ 10');
    expect(html).toContain('≈ 60');
    // The finder hint reflects the real cost too.
    expect(html).toContain('~50 credits');

    // The stale pre-hydration fallback (workupCost = 30) must NOT appear:
    // Entry 500/30 ≈ 16, Growth 5000/30 ≈ 166, and the "~30 credits" hint.
    expect(html).not.toContain('≈ 16');
    expect(html).not.toContain('≈ 166');
    expect(html).not.toContain('~30 credits');
  });
});
