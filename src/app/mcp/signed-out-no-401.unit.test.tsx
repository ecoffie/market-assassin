// @vitest-environment jsdom
/**
 * The public "Mindy in your AI" pages (/mcp and /mcp/gallery) must not fire a request that
 * can only answer 401 for a signed-out visitor: with no sign-in token in this browser, the
 * session / prompts routes are skipped and the page renders signed-out directly (no failed
 * request in the console). With a token, the request still goes out with that token.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { hasMIAuth } from '@/components/app/authHeaders';
import { GALLERY_ITEMS } from '@/lib/mcp/gallery';

vi.mock('@/components/public-site/MemberProof', () => ({ default: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let calls: Array<{ url: string; headers: Headers }> = [];
let roots: Root[] = [];

// Unmount everything a test mounted. The gallery composer runs a typing loop on setTimeout;
// a root left mounted keeps scheduling React work after jsdom is torn down
// ("window is not defined" as an unhandled error under parallel load).
afterEach(async () => {
  const mounted = roots;
  roots = [];
  await act(async () => { for (const r of mounted) r.unmount(); });
  document.body.innerHTML = '';
});

beforeEach(() => {
  calls = [];
  localStorage.clear();
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: new Headers(init?.headers) });
    if (url === '/api/mcp/catalog') {
      return { ok: true, status: 200, json: async () => ({ success: true, tools: [], packages: [], subscriptionPlans: [] }) };
    }
    return { ok: false, status: 401, json: async () => ({}) };
  }) as unknown as typeof fetch;
});

async function render(node: React.ReactElement) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push(root);
  await act(async () => { root.render(node); });
  await act(async () => {});
  await act(async () => {});
  return el;
}

describe('hasMIAuth', () => {
  it('is false for no token and true for any token the server verifies', () => {
    expect(hasMIAuth({})).toBe(false);
    expect(hasMIAuth({ 'x-mi-auth-token': 't' })).toBe(true);
    expect(hasMIAuth({ 'x-mi-2fa-token': 't' })).toBe(true);
    expect(hasMIAuth({ authorization: 'Bearer t' })).toBe(true);
  });
});

describe('/mcp console (call site)', () => {
  it('signed out: never calls /api/mcp/session and shows the signed-out state', async () => {
    const { default: McpConsole } = await import('./mcp-console');
    const el = await render(<McpConsole />);
    expect(calls.map((c) => c.url)).not.toContain('/api/mcp/session');
    expect(el.textContent).not.toContain('Checking your session');
  });

  it('with a sign-in token: asks /api/mcp/session with that token', async () => {
    localStorage.setItem('mi_beta_auth_token', 'abc.def');
    const { default: McpConsole } = await import('./mcp-console');
    await render(<McpConsole />);
    const session = calls.find((c) => c.url === '/api/mcp/session');
    expect(session?.headers.get('x-mi-auth-token')).toBe('abc.def');
  });
});

describe('/mcp/gallery (call site)', () => {
  it('signed out: never calls the prompts route and shows the sign-in note', async () => {
    window.history.replaceState(null, '', `/mcp/gallery?example=${GALLERY_ITEMS[0].id}`);
    const { default: Gallery } = await import('./gallery/Gallery');
    const el = await render(<Gallery items={GALLERY_ITEMS} />);
    window.history.replaceState(null, '', '/mcp/gallery');
    expect(calls.map((c) => c.url)).not.toContain('/api/mcp/gallery/prompts');
    expect(document.body.textContent).toContain('Sign in to see the exact prompt');
    expect(el).toBeTruthy();
  });

  it('with a sign-in token: asks the prompts route with that token', async () => {
    localStorage.setItem('mi_beta_auth_token', 'abc.def');
    const { default: Gallery } = await import('./gallery/Gallery');
    await render(<Gallery items={GALLERY_ITEMS} />);
    const req = calls.find((c) => c.url === '/api/mcp/gallery/prompts');
    expect(req?.headers.get('x-mi-auth-token')).toBe('abc.def');
  });
});
