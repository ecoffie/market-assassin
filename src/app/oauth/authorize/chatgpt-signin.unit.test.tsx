// @vitest-environment jsdom
/**
 * The sign-in step of /oauth/authorize. A ChatGPT connect shows no trial, plan or pricing pitch (OpenAI's plugin
 * guidelines); every other client keeps it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OAUTH_RESOURCE, OAUTH_RESOURCE_CHATGPT } from '@/lib/mcp/oauth/resources';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => null }));

let root: Root | null = null;
let host: HTMLDivElement;

async function signinStep(resource: string | null) {
  const q = new URLSearchParams({ client_id: 'c', redirect_uri: 'https://client.example/cb', code_challenge: 'x' });
  if (resource) q.set('resource', resource);
  window.history.replaceState(null, '', `/oauth/authorize?${q}`);
  // Signed out: the server proves no email, so the page stays on the sign-in step.
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
  const { default: AuthorizePage } = await import('./page');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(<AuthorizePage />); });
  return { text: host.textContent ?? '', links: [...host.querySelectorAll('a')].map((a) => a.getAttribute('href')) };
}

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  host?.remove();
  vi.unstubAllGlobals();
});

describe('/oauth/authorize sign-in step', () => {
  it('shows a ChatGPT connect a plain sign-in, with no trial, plan or pricing', async () => {
    const { text, links } = await signinStep(OAUTH_RESOURCE_CHATGPT);
    expect(text).toContain('Sign in to Mindy');
    expect(text).not.toMatch(/trial|start for free|create an account|\bPro\b|\bTeam\b|pricing|\$\d/i);
    expect(links).toEqual(['/app', '/app/forgot-password']);
  });

  it.each([['the full endpoint', OAUTH_RESOURCE], ['no resource', null], ['a look-alike', `${OAUTH_RESOURCE_CHATGPT}-x`]])(
    'keeps the trial offer for %s',
    async (_name, resource) => {
      const { text, links } = await signinStep(resource);
      expect(text).toContain('Sign in or create an account');
      expect(text).toContain('14-day free trial');
      expect(links).toEqual(['/pricing', '/app', '/app/forgot-password']);
    },
  );
});
