// @vitest-environment jsdom
/**
 * A Supabase / sign-in OUTAGE must not sign anyone out of /app.
 *
 * Before this fix, /app treated ANY failure to mint or refresh the Mindy session as "your
 * session is bad": the bootstrap cleared stored auth when /api/auth/mindy-session failed for
 * any reason (incl. a network error or the server's inability to reach Supabase), and the
 * 401-recovery cleared auth + showed "Your session expired" whenever the refresh did not
 * succeed — a 5xx or a thrown fetch included.
 *
 * Renders the real AppPage (src/app/app/page.tsx) like panel-url-behavior.unit.test.tsx, with a
 * stubbed Supabase client and a scripted network. Only a definitive 401/403 may clear.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let snapshot: URLSearchParams | null = null;
  return {
    read(): URLSearchParams {
      if (!snapshot) snapshot = new URLSearchParams(window.location.search);
      return snapshot;
    },
    refresh() { snapshot = new URLSearchParams(window.location.search); listeners.forEach((l) => l()); },
    subscribe(cb: () => void) { listeners.add(cb); return () => { listeners.delete(cb); }; },
  };
});
vi.mock('next/navigation', () => ({
  useSearchParams: () => useSyncExternalStore(nav.subscribe, nav.read, nav.read),
}));

vi.mock('@/components/app/panels', () => ({
  default: (props: { activePanel: string }) => <div data-testid="panel" data-panel={props.activePanel} />,
}));
vi.mock('@/components/app/MindyLoader', () => ({ default: () => <div data-testid="loader">loading</div> }));
const nothing = vi.hoisted(() => () => ({ default: () => null }));
vi.mock('@/components/app/UnifiedSidebar', nothing);
vi.mock('@/components/app/AppNavTabs', nothing);
vi.mock('@/components/app/AskMindyFab', nothing);
vi.mock('@/components/app/GlobalLookup', nothing);
vi.mock('@/components/app/ProductTour', nothing);
vi.mock('@/components/app/ClientWorkspaceBanner', nothing);
vi.mock('@/components/public-site/PublicAccountMenu', nothing);
vi.mock('@/components/app/CapabilityNudge', nothing);
vi.mock('@/components/app/voice/VoiceCaptureModal', nothing);
vi.mock('@/components/app/TrialOfferBanner', nothing);
vi.mock('@/components/app/Toast', () => ({ ToastHost: ({ children }: { children?: unknown }) => <>{children as never}</>, useToast: () => ({ toast: () => {} }) }));
vi.mock('@/components/app/track', () => ({ sendAppEngagement: () => {} }));
vi.mock('@/lib/supabase/auth', () => ({ signInWithGoogle: async () => {}, signInWithMicrosoft: async () => {} }));

// A live Supabase (OAuth) session for `live.email`, or none.
const live = vi.hoisted(() => ({ email: null as string | null }));
vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => ({
    auth: {
      getSession: async () => ({
        data: { session: live.email ? { access_token: 'sb-access', user: { email: live.email } } : null },
        error: null,
      }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async () => ({ error: null }),
    },
  }),
}));

import AppPage from './page';
import { AUTH_UNAVAILABLE_MESSAGE, AUTH_UNAVAILABLE_RELOAD_MESSAGE } from '@/lib/app/session-outage';

const EMAIL = 'person@example.test';
/** An MI token whose (unverified) payload names `email` — what tokenEmail() decodes. */
const miToken = (email: string) => `${btoa(JSON.stringify({ email }))}.sig`;
const TOKEN = miToken(EMAIL);

type Reply = number | 'throw' | ((url: string) => Response);
let routes: Record<string, Reply>;
let fetchUrls: string[];
let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 25)); });
const calls = (prefix: string) => fetchUrls.filter((u) => u.startsWith(prefix)).length;

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}
const okMint = () => json(200, { success: true, email: EMAIL, sessionToken: miToken(EMAIL), authenticatedAt: new Date().toISOString() });

/** Stored MI session. `fresh` = inside the 12h fast-path window; stale forces the Supabase bootstrap. */
function storeSession(fresh: boolean) {
  localStorage.setItem('mi_beta_email', EMAIL);
  localStorage.setItem('mi_beta_auth_token', TOKEN);
  localStorage.setItem('mi_beta_authenticated_at', new Date(Date.now() - (fresh ? 60_000 : 20 * 3600_000)).toISOString());
}

async function mount() {
  window.history.replaceState(null, '', '/app');
  nav.refresh();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<AppPage />); });
  await settle();
  await settle();
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  live.email = null;
  fetchUrls = [];
  routes = {
    '/api/access/check': () => json(200, { success: true, tier: 'pro', needsOnboarding: false }),
    '/api/auth/mindy-session': () => okMint(),
    '/api/auth/refresh-mi-session': () => okMint(),
  };
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : input.url;
    fetchUrls.push(url);
    const key = Object.keys(routes).find((p) => url.startsWith(p));
    const reply = key ? routes[key] : 200;
    if (reply === 'throw') throw new TypeError('Failed to fetch');
    if (typeof reply === 'function') return reply(url);
    return json(reply, reply === 200 ? {} : { success: false, error: 'x' });
  }) as unknown as typeof fetch;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('bootstrap (/api/auth/mindy-session) during an outage', () => {
  it('503 auth_unavailable with a cached token for the same account → stays signed in on it', async () => {
    storeSession(false); // >12h old → goes through the Supabase bootstrap
    live.email = EMAIL;
    routes['/api/auth/mindy-session'] = () => json(503, { success: false, error: 'auth_unavailable', retryable: true });
    await mount();

    expect(calls('/api/auth/mindy-session')).toBe(1);
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(TOKEN); // NOT cleared
    expect(calls('/api/access/check')).toBe(1); // worked on the cached MI token
    expect($('panel')).not.toBeNull(); // in the app, not the sign-in form
    expect(host.textContent).not.toMatch(/expired/i);
  });

  it('a thrown mint fetch (network) behaves the same — never clears', async () => {
    storeSession(false);
    live.email = EMAIL;
    routes['/api/auth/mindy-session'] = 'throw';
    await mount();
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(TOKEN);
    expect($('panel')).not.toBeNull();
  });

  it('503 with no cached token → non-destructive notice, nothing cleared, and a retry signs in', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    live.email = EMAIL;
    localStorage.setItem('mindy_unrelated', 'keep');
    let mints = 0;
    routes['/api/auth/mindy-session'] = () => (++mints === 1
      ? json(503, { success: false, error: 'auth_unavailable', retryable: true })
      : okMint());
    await mount();

    expect(host.textContent).toContain(AUTH_UNAVAILABLE_MESSAGE);
    expect(host.textContent).not.toMatch(/expired/i);
    expect($('panel')).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    await settle();
    expect(mints).toBe(2);
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(miToken(EMAIL));
    expect($('panel')).not.toBeNull();
    expect(host.textContent).not.toContain(AUTH_UNAVAILABLE_MESSAGE);
  });

  it('a definitive 401 from the mint still clears stored auth (unchanged)', async () => {
    storeSession(false);
    live.email = EMAIL;
    routes['/api/auth/mindy-session'] = () => json(401, { success: false, error: 'Invalid or expired session' });
    await mount();
    expect(localStorage.getItem('mi_beta_auth_token')).toBeNull();
    expect(localStorage.getItem('mi_beta_email')).toBeNull();
    expect($('panel')).toBeNull();
  });
});

describe('access-check refresh (loadUserProfile) during an outage', () => {
  it('access 401 + refresh 503 → keeps the session and says sign-in is unreachable, not expired', async () => {
    storeSession(true);
    routes['/api/access/check'] = 401;
    routes['/api/auth/refresh-mi-session'] = 503;
    await mount();
    // The shell's fetch wrapper and loadUserProfile each try one refresh (pre-existing).
    expect(calls('/api/auth/refresh-mi-session')).toBeGreaterThanOrEqual(1);
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(TOKEN);
    expect(localStorage.getItem('mi_beta_email')).toBe(EMAIL);
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_RELOAD_MESSAGE);
    expect(host.textContent).not.toMatch(/session expired/i);
  });

  it('access-check itself 5xx or unreachable → keeps the session', async () => {
    storeSession(true);
    routes['/api/access/check'] = 'throw';
    await mount();
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(TOKEN);
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_RELOAD_MESSAGE);
  });

  it('access 401 + refresh 401 → clears and says the session expired (unchanged)', async () => {
    storeSession(true);
    routes['/api/access/check'] = 401;
    routes['/api/auth/refresh-mi-session'] = 401;
    await mount();
    expect(localStorage.getItem('mi_beta_auth_token')).toBeNull();
    expect(host.textContent).toMatch(/session expired/i);
  });
});

describe('global 401 recovery (handleAppSessionExpired) during an outage', () => {
  async function signedInThen401(refresh: Reply) {
    storeSession(true);
    await mount();
    expect($('panel')).not.toBeNull();
    routes['/api/app/thing'] = 401;
    routes['/api/auth/refresh-mi-session'] = refresh;
    await act(async () => { await window.fetch(`/api/app/thing?email=${encodeURIComponent(EMAIL)}`); });
    await settle();
  }

  it.each([['503', 503 as Reply], ['500', 500 as Reply], ['network error', 'throw' as Reply]])(
    'refresh %s → still signed in, credentials kept',
    async (_l, refresh) => {
      await signedInThen401(refresh);
      expect(calls('/api/auth/refresh-mi-session')).toBe(1);
      expect(localStorage.getItem('mi_beta_auth_token')).toBe(TOKEN);
      expect(localStorage.getItem('mi_beta_email')).toBe(EMAIL);
      expect($('panel')).not.toBeNull();
      expect(host.textContent).not.toMatch(/expired/i);
    },
  );

  it('refresh 401 → genuinely signed out (unchanged)', async () => {
    await signedInThen401(401);
    expect(localStorage.getItem('mi_beta_auth_token')).toBeNull();
    expect($('panel')).toBeNull();
    expect(host.textContent).toMatch(/session expired/i);
  });
});
