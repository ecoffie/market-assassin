// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/**
 * The profile stats bar shows a sign-in or unavailable state, never a 0, when the API refuses (401), fails, or reports
 * a degraded (partly fallback-zero) count. The real component is rendered in jsdom; only the network is stubbed.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OK = {
  success: true,
  hasProfile: true,
  message: '',
  stats: { totalActiveMatching: 42, matchesToday: 3, matchesThisWeek: 9, weeklyChange: 0, trend: 'neutral', forecastsMatching: 5, briefingsThisWeek: 1 },
};

let container: HTMLDivElement;
let root: Root;
let calls: Array<{ url: string; headers: Headers }>;

function stub(status: number, body: unknown) {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: new Headers(init?.headers) });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }));
}

async function render() {
  const { default: ProfileStatsBar } = await import('@/components/briefings/ProfileStatsBar');
  await act(async () => { root.render(<ProfileStatsBar email="owner@example.com" />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return container.textContent || '';
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  try { localStorage.clear(); } catch { /* jsdom */ }
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('ProfileStatsBar states', () => {
  it('401: asks to sign in, shows no number', async () => {
    stub(401, { error: 'Sign in required', auth_required: true });
    const text = await render();
    expect(text).toContain('Sign in to see how many opportunities match your profile.');
    expect(text).not.toMatch(/\d/);
  });

  it('a failed request: unavailable, no number', async () => {
    stub(503, { success: false, error: 'Profile stats are unavailable right now' });
    const text = await render();
    expect(text).toContain('Profile match stats are unavailable right now.');
    expect(text).not.toMatch(/\d/);
  });

  it('a degraded count (some numbers are fallback zeros): unavailable, never 0', async () => {
    stub(200, { ...OK, degraded: true, stats: { ...OK.stats, totalActiveMatching: 0 } });
    const text = await render();
    expect(text).toContain('Profile match stats are unavailable right now.');
    expect(text).not.toMatch(/\d/);
  });

  it('a good answer shows the numbers, as today, and the request names the owner', async () => {
    stub(200, OK);
    const text = await render();
    expect(text).toContain('42');
    expect(calls[0].url).toBe('/api/briefings/profile-stats?email=owner%40example.com');
    expect(calls[0].headers.get('x-user-email')).toBe('owner@example.com');
  });

  it('no profile: hidden, as today', async () => {
    stub(200, { success: true, hasProfile: false, message: '', stats: null });
    expect(await render()).toBe('');
  });
});
