// @vitest-environment jsdom
/**
 * /mcp shows "Start 14-day free trial" (→ /pricing, the app plans) next to a second link to
 * /mcp/pricing. That page is credit plans only — "Credit plans for using Mindy inside Claude,
 * ChatGPT, Cursor and any MCP agent … No app subscription needed." (UnifiedPricing mcpOnly).
 * A bare "See pricing" beside the trial button gave a beginner no hint the two differ, so the
 * link must say what it opens, in the hero and in the closing band.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@/components/public-site/MemberProof', () => ({ default: () => null }));
vi.mock('@/components/app/authHeaders', () => ({ getMIApiHeaders: () => ({}), hasMIAuth: () => false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Root[] = [];
afterEach(async () => {
  const roots = mounted.splice(0);
  await act(async () => { for (const r of roots) r.unmount(); });
  document.body.innerHTML = '';
});

beforeEach(() => {
  globalThis.fetch = vi.fn(async (url: string) => {
    if (url === '/api/mcp/catalog') {
      return { ok: true, status: 200, json: async () => ({ success: true, tools: [], packages: [], subscriptionPlans: [], signupCredits: 100, proMonthlyCredits: 1500 }) };
    }
    return { ok: false, status: 401, json: async () => ({}) };
  }) as unknown as typeof fetch;
});

describe('/mcp credit-plans link next to the free trial', () => {
  it('labels every /mcp/pricing link beside the trial as credit plans for AI agents, never bare "See pricing"', async () => {
    const { default: McpConsole } = await import('./mcp-console');
    const el = document.createElement('div');
    document.body.appendChild(el);
    await act(async () => { const r = createRoot(el); mounted.push(r); r.render(<McpConsole />); });
    await act(async () => {});
    await act(async () => {});

    const trials = [...el.querySelectorAll('a')].filter((a) => a.textContent === 'Start 14-day free trial');
    expect(trials.length).toBe(2); // hero + closing band (signed out)

    const creditLinks = [...el.querySelectorAll('a[href="/mcp/pricing"]')].filter((a) =>
      trials.some((t) => t.parentElement === a.parentElement),
    );
    expect(creditLinks.length).toBe(2);
    for (const a of creditLinks) expect(a.textContent).toBe('Credit plans for AI agents');

    for (const a of el.querySelectorAll('a')) expect(a.textContent?.trim()).not.toBe('See pricing');
  });
});
