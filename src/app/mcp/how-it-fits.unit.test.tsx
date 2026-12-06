// @vitest-environment jsdom
/**
 * /mcp "How Mindy and your AI fit together". A trial user could not tell whether to use the
 * Mindy website or their AI, or whether the AI does the work by itself. The block must say,
 * in plain words: both use the same Mindy account (the OAuth consent screen signs in with the
 * existing Mindy session: src/app/oauth/authorize/page.tsx), the AI only gets Mindy's data
 * after you connect (link to /mcp/setup), and without it the AI answers from what it already
 * knows. It must not promise anything about plans or credits.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@/components/public-site/MemberProof', () => ({ default: () => null }));
vi.mock('@/components/app/authHeaders', () => ({ getMIApiHeaders: () => ({}), hasMIAuth: () => false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Unmount every root a test mounted, so no React work or timer runs after jsdom is torn down
// ("window is not defined" as an unhandled error under parallel load).
const mounted: Root[] = [];
const track = (r: Root) => { mounted.push(r); return r; };
afterEach(async () => {
  const roots = mounted.splice(0);
  await act(async () => { for (const r of roots) r.unmount(); });
  document.body.innerHTML = '';
});

beforeEach(() => {
  globalThis.fetch = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) })) as unknown as typeof fetch;
});

describe('/mcp How Mindy and your AI fit together', () => {
  it('explains website vs AI, same account, and that the AI needs the connection', async () => {
    const { default: McpConsole } = await import('./mcp-console');
    const el = document.createElement('div');
    document.body.appendChild(el);
    await act(async () => { track(createRoot(el)).render(<McpConsole />); });
    await act(async () => {});

    const h2 = [...el.querySelectorAll('h2')].find((h) => h.textContent === 'How Mindy and your AI fit together');
    expect(h2).toBeTruthy();
    const section = h2!.closest('section')!;
    const text = section.textContent || '';
    expect(text).toMatch(/same Mindy account/);
    expect(text).toMatch(/only after you connect Mindy/);
    expect(text).toMatch(/what it already knows/);
    expect(text).not.toMatch(/\bcredits?\b|\bPro\b|\bTeam\b|\bplans?\b/i);

    const hrefs = [...section.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/app');
    expect(hrefs).toContain('/mcp/setup');

    // It sits before the connect card, so the question is answered before the steps.
    const connect = el.querySelector('#connect')!;
    expect(section.compareDocumentPosition(connect) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
