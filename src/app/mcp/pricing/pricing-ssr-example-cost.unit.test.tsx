/**
 * /mcp/pricing ships server-rendered HTML. Before hydration the page has no MCP
 * catalog, so every catalog-derived credit estimate fell back to a blanket 1 credit
 * per tool name. The finder's per-task costs (exampleCost) therefore showed
 * "1 cr / 2 cr / 1 cr / 2 cr / 3 cr / 3 cr" in the raw HTML / pre-hydration flash,
 * then snapped to the real "5 / 30 / 5 / 20 / 40 / 75 cr" once the client fetched
 * the catalog — a 5-25× understatement that changed under the buyer.
 *
 * The fix passes the server-side tool registry (listPublicMcpTools → TOOL_CREDITS)
 * into the page as initialTools, so exampleCost derives the correct per-task cost at
 * SSR time. This test renders the server component to static markup (no useEffect /
 * no fetch) and asserts the correct per-task numbers are present at first paint —
 * it fails on `main` where the blanket 1-credit fallback is used.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import McpPricingPage from '@/app/mcp/pricing/page';

describe('/mcp/pricing SSR per-task credit cost', () => {
  it('uses the live catalog per-task costs, not the blanket 1-credit fallback', () => {
    const html = renderToStaticMarkup(<McpPricingPage />);

    // Real per-task costs from the live catalog (TOOL_CREDITS), asserted by the
    // task's own note text so they cannot match an unrelated number elsewhere:
    //   Vet the incumbent: get_solicitation_incumbent(20) + get_contractor_profile(10) = 30
    //   Draft the proposal: extract_compliance_matrix(20) + draft_proposal(40)
    //                       + referee_proposal_compliance(15) = 75
    expect(html).toContain('contractor profile · 30 cr');
    expect(html).toContain('compliance referee · 75 cr');

    // The stale 1-credit-per-tool fallback must NOT appear in the task labels.
    // On main the incumbent task shows "2 cr" (2 tools × 1) and the proposal task
    // shows "3 cr" (3 tools × 1).
    expect(html).not.toContain('contractor profile · 2 cr');
    expect(html).not.toContain('compliance referee · 3 cr');
  });
});
