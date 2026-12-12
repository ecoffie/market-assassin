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
const live = vi.hoisted(() => ({ email: null as string | null, fireSignedIn: false, signedInSync: false, onGetSession: null as null | (() => void), outage: false }));
vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => ({
    auth: {
      getSession: async () => {
        // One-shot hook: something another tab does WHILE this tab awaits supabase-js.
        const hook = live.onGetSession;
        live.onGetSession = null;
        if (hook) { await Promise.resolve(); hook(); }
        // A refresh outage: supabase-js keeps the stored session but returns none, with a retryable error.
        if (live.outage) return { data: { session: null }, error: { name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' } };
        return {
          data: { session: live.email ? { access_token: 'sb-access', user: { email: live.email } } : null },
          error: null,
        };
      },
      // A magic-link landing: Supabase reports SIGNED_IN shortly after the listener attaches.
      onAuthStateChange: (cb: (event: string, session: unknown) => void) => {
        if (live.fireSignedIn && live.email) {
          const email = live.email;
          const fire = () => cb('SIGNED_IN', { access_token: 'sb-access', user: { email } });
          // signedInSync: Supabase reports the session while the listener attaches (before the
          // mount bootstrap captures its guard), so both paths mint under the SAME generation.
          if (live.signedInSync) fire(); else setTimeout(fire, 0);
        }
        return { data: { subscription: { unsubscribe() {} } } };
      },
      // An outage: supabase-js returns the refresh error BEFORE removing the stored session.
      signOut: async () => (live.outage ? { error: { name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' } } : { error: null }),
    },
  }),
}));

// Mindy's Supabase project: its stored session key is sb-test-auth-token (supabase-js derivation).
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co';
import AppPage from './page';
import { AUTH_UNAVAILABLE_EXHAUSTED_MESSAGE, AUTH_UNAVAILABLE_MESSAGE, AUTH_UNAVAILABLE_RELOAD_MESSAGE } from '@/lib/app/session-outage';
import { PENDING_NEXT_KEY, encodePendingNext } from '@/lib/mindy/sign-in-return';

const EMAIL = 'person@example.test';
/** An MI token whose (unverified) payload names `email` — what tokenEmail() decodes. */
const miToken = (email: string) => `${btoa(JSON.stringify({ email }))}.sig`;
const TOKEN = miToken(EMAIL);

type Reply = number | 'throw' | ((url: string, init?: RequestInit) => Response);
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

async function mount(url = '/app') {
  window.history.replaceState(null, '', url);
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
  live.fireSignedIn = false;
  live.signedInSync = false;
  live.onGetSession = null;
  live.outage = false;
  fetchUrls = [];
  routes = {
    '/api/access/check': () => json(200, { success: true, tier: 'pro', needsOnboarding: false }),
    '/api/auth/mindy-session': () => okMint(),
    '/api/auth/refresh-mi-session': () => okMint(),
  };
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : input.url;
    fetchUrls.push(url);
    const key = Object.keys(routes).find((p) => url.startsWith(p));
    const reply = key ? routes[key] : 200;
    if (reply === 'throw') throw new TypeError('Failed to fetch');
    if (typeof reply === 'function') return reply(url, init);
    return json(reply, reply === 200 ? {} : { success: false, error: 'x' });
  }) as unknown as typeof fetch;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  try { act(() => root.unmount()); } catch { /* a test may have unmounted already */ }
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

const OTHER = 'other@example.test';
const OTHER_TOKEN = miToken(OTHER);

/** Password sign-in through the real form (the controlled inputs are read via FormData). */
async function passwordSignIn(email: string) {
  routes['/api/auth/mindy-login'] = () => json(200, { success: true, sessionToken: miToken(email), authenticatedAt: new Date().toISOString() });
  const form = host.querySelector('input[name="password"]')!.closest('form') as HTMLFormElement;
  const set = (el: HTMLInputElement, v: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  await act(async () => {
    set(form.querySelector('input[name="email"]') as HTMLInputElement, email);
    set(form.querySelector('input[name="password"]') as HTMLInputElement, 'pw');
  });
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await settle();
}

describe('a pending outage retry never touches a NEWER sign-in (Codex P1)', () => {
  it('retry pending → password sign-in → timer fires: the retry is cancelled, new token intact', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    live.email = EMAIL;
    routes['/api/auth/mindy-session'] = () => json(503, { success: false, error: 'auth_unavailable', retryable: true });
    await mount();
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_MESSAGE);

    await passwordSignIn(OTHER);
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(OTHER_TOKEN);
    // Supabase now refuses the old session: a stale retry would CLEAR the new token.
    routes['/api/auth/mindy-session'] = () => json(401, { success: false, error: 'Invalid or expired session' });
    await act(async () => { await vi.advanceTimersByTimeAsync(130_000); });
    await settle();
    expect(calls('/api/auth/mindy-session')).toBe(1); // the retry never ran
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(OTHER_TOKEN);
    expect($('panel')).not.toBeNull();
  });

  it.each([
    ['a successful mint for the old account', () => okMint()],
    ['a definitive 401', () => json(401, { success: false, error: 'x' })],
  ])('retry IN FLIGHT when a password sign-in lands, then resolves with %s → new token intact', async (_l, late) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    live.email = EMAIL;
    let release: (r: Response) => void = () => {};
    let mints = 0;
    routes['/api/auth/mindy-session'] = () => {
      mints += 1;
      if (mints === 1) return json(503, { success: false, error: 'auth_unavailable', retryable: true });
      return new Promise<Response>((r) => { release = r; }) as unknown as Response;
    };
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); }); // retry starts, mint hangs
    expect(mints).toBe(2);

    await passwordSignIn(OTHER);
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(OTHER_TOKEN);
    await act(async () => { release(late()); });
    await settle();
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(OTHER_TOKEN);
    expect(localStorage.getItem('mi_beta_email')).toBe(OTHER);
  });
});

describe('a mint that succeeds but whose profile load fails keeps the profile notice (Codex P2)', () => {
  it('mint 200, access-check unreachable → the reload notice is shown, not wiped', async () => {
    live.email = EMAIL;
    routes['/api/access/check'] = 'throw';
    await mount();
    expect(calls('/api/auth/mindy-session')).toBe(1);
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_RELOAD_MESSAGE);
  });
});

describe('a magic-link sign-in that recovers on retry completes like an immediate one (Codex P2)', () => {
  it('first mint 503, retry 200 → hash stripped and the remembered destination consumed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    live.email = EMAIL;
    live.fireSignedIn = true;
    localStorage.setItem(PENDING_NEXT_KEY, encodePendingNext('/learn/some-tutorial', Date.now()));
    // Both the mount bootstrap and the SIGNED_IN handler mint during the outage.
    let outage = true;
    routes['/api/auth/mindy-session'] = () => (outage
      ? json(503, { success: false, error: 'auth_unavailable', retryable: true })
      : okMint());
    await mount('/app#access_token=abc&type=magiclink');
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_MESSAGE);
    expect(localStorage.getItem(PENDING_NEXT_KEY)).not.toBeNull();
    expect(window.location.hash).toContain('access_token');

    outage = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    await settle();
    expect(window.location.hash).toBe('');
    // returnToNextAfterSignIn({ fromMagicLink: true }) ran: it reads and removes the pending destination.
    expect(localStorage.getItem(PENDING_NEXT_KEY)).toBeNull();
  });
});

describe('access-check 401 + a refresh that returns 200 without a token (Codex P2)', () => {
  it('is not a rejection: credentials kept, unreachable notice shown', async () => {
    storeSession(true);
    routes['/api/access/check'] = 401;
    routes['/api/auth/refresh-mi-session'] = () => json(200, {});
    await mount();
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(TOKEN);
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_RELOAD_MESSAGE);
    expect(host.textContent).not.toMatch(/session expired/i);
  });
});

const sentToken = (init?: RequestInit) => new Headers(init?.headers).get('x-mi-auth-token');

describe('round 2 — a profile load never applies after a newer sign-out/in (Codex P1)', () => {
  it('mint ok, sign-out while /api/access/check is pending → the old account is not restored', async () => {
    live.email = EMAIL;
    let release: (r: Response) => void = () => {};
    routes['/api/access/check'] = () => new Promise<Response>((r) => { release = r; }) as unknown as Response;
    await mount();
    expect(calls('/api/access/check')).toBe(1); // the bootstrap's profile load is waiting

    const w = window as unknown as { __mindySignOut: () => Promise<void> };
    await act(async () => { await w.__mindySignOut(); });
    expect(localStorage.getItem('mi_beta_auth_token')).toBeNull();

    await act(async () => { release(json(200, { success: true, tier: 'pro', needsOnboarding: false })); });
    await settle();
    expect(localStorage.getItem('mi_beta_email')).toBeNull();
    expect(localStorage.getItem('mi_beta_authenticated_at')).toBeNull();
    expect($('panel')).toBeNull(); // still signed out
  });

  it('a password sign-in while the cached-token fallback awaits the access check → that result is dropped', async () => {
    storeSession(false);
    live.email = EMAIL;
    routes['/api/auth/mindy-session'] = () => json(503, { success: false, error: 'auth_unavailable', retryable: true });
    let release: (r: Response) => void = () => {};
    let first = true;
    routes['/api/access/check'] = (url) => {
      if (first && url.includes(encodeURIComponent(EMAIL))) {
        first = false;
        return new Promise<Response>((r) => { release = r; }) as unknown as Response;
      }
      return json(200, { success: true, tier: 'free', needsOnboarding: false });
    };
    await mount();
    // The fallback's access check is hanging; the sign-in form is not shown, so drive the
    // other sign-in path the shell exposes: sign out, then a password sign-in for OTHER.
    const w = window as unknown as { __mindySignOut: () => Promise<void> };
    await act(async () => { await w.__mindySignOut(); });
    await passwordSignIn(OTHER);
    expect(localStorage.getItem('mi_beta_email')).toBe(OTHER);

    await act(async () => { release(json(200, { success: true, tier: 'pro', needsOnboarding: false })); });
    await settle();
    expect(localStorage.getItem('mi_beta_email')).toBe(OTHER);
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(OTHER_TOKEN);
  });
});

describe('round 2 — an expired cached token during an outage is not a sign-out (Codex P2)', () => {
  it('mint 503 + cached token refused (access 401, refresh 401) → nothing cleared, retry mints and signs in', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    storeSession(false);
    live.email = EMAIL;
    let outage = true;
    routes['/api/auth/mindy-session'] = () => (outage
      ? json(503, { success: false, error: 'auth_unavailable', retryable: true })
      : json(200, { success: true, email: EMAIL, sessionToken: `${btoa(JSON.stringify({ email: EMAIL }))}.fresh`, authenticatedAt: new Date().toISOString() }));
    // The cached token is expired: the server refuses it; a freshly minted one works.
    routes['/api/access/check'] = (_url, init) => (sentToken(init) === TOKEN
      ? json(401, { success: false, error: 'expired' })
      : json(200, { success: true, tier: 'pro', needsOnboarding: false }));
    routes['/api/auth/refresh-mi-session'] = 401;
    await mount();

    expect(localStorage.getItem('mi_beta_auth_token')).toBe(TOKEN); // NOT cleared
    expect(host.textContent).not.toMatch(/session expired/i);
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_MESSAGE);

    outage = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    await settle();
    expect(calls('/api/auth/mindy-session')).toBe(2); // the retry chain kept going
    expect(localStorage.getItem('mi_beta_auth_token')).toMatch(/\.fresh$/);
    expect($('panel')).not.toBeNull();
  });
});

describe('round 2 — whichever magic-link mint wins finishes the landing (Codex P2)', () => {
  it.each([['the first mint resolves first', 0], ['the second mint resolves first', 1]])(
    '%s → hash stripped, remembered destination consumed',
    async (_l, fastIndex) => {
      live.email = EMAIL;
      live.fireSignedIn = true;
      live.signedInSync = true;
      localStorage.setItem(PENDING_NEXT_KEY, encodePendingNext('/learn/some-tutorial', Date.now())!);
      let n = 0;
      routes['/api/auth/mindy-session'] = () => {
        const mine = n++;
        const delay = mine === fastIndex ? 0 : 40;
        return new Promise<Response>((r) => setTimeout(() => r(okMint()), delay)) as unknown as Response;
      };
      await mount('/app#access_token=abc&type=magiclink');
      await settle();
      await settle();
      expect(calls('/api/auth/mindy-session')).toBe(2); // both paths minted
      expect(window.location.hash).toBe('');
      expect(localStorage.getItem(PENDING_NEXT_KEY)).toBeNull();
    },
  );
});

describe('round 3 (Codex)', () => {
  it('P2: magic-link landing + mint outage + a working same-account cached token → the landing is finished', async () => {
    storeSession(false);
    live.email = EMAIL;
    live.fireSignedIn = true;
    localStorage.setItem(PENDING_NEXT_KEY, encodePendingNext('/learn/some-tutorial', Date.now())!);
    routes['/api/auth/mindy-session'] = () => json(503, { success: false, error: 'auth_unavailable', retryable: true });
    await mount('/app#access_token=abc&type=magiclink');
    await settle();
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(TOKEN); // worked on the cached token
    expect($('panel')).not.toBeNull();
    expect(window.location.hash).toBe('');
    expect(localStorage.getItem(PENDING_NEXT_KEY)).toBeNull();
  });

  it('P2: effect cleaned up while a retry awaits its mint → a late success writes nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    live.email = EMAIL;
    let release: (r: Response) => void = () => {};
    let mints = 0;
    routes['/api/auth/mindy-session'] = () => {
      mints += 1;
      if (mints === 1) return json(503, { success: false, error: 'auth_unavailable', retryable: true });
      return new Promise<Response>((r) => { release = r; }) as unknown as Response;
    };
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); }); // retry's mint hangs
    expect(mints).toBe(2);
    const checksBefore = calls('/api/access/check');

    act(() => root.unmount()); // the bootstrap effect is cleaned up
    await act(async () => { release(okMint()); });
    await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
    expect(localStorage.getItem('mi_beta_auth_token')).toBeNull();
    expect(localStorage.getItem('mi_beta_email')).toBeNull();
    expect(calls('/api/access/check')).toBe(checksBefore); // no profile load either
  });

  it('P3: retries exhausted → "still can\'t reach sign-in, reload" and credentials kept', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    live.email = EMAIL;
    localStorage.setItem('mi_beta_auth_token', OTHER_TOKEN); // another account's token: never used, never cleared
    routes['/api/auth/mindy-session'] = () => json(503, { success: false, error: 'auth_unavailable', retryable: true });
    await mount();
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_MESSAGE);
    for (let i = 0; i < 6; i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    }
    await settle();
    expect(calls('/api/auth/mindy-session')).toBe(5); // 1 + 4 retries
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_EXHAUSTED_MESSAGE);
    expect(host.textContent).not.toContain(AUTH_UNAVAILABLE_MESSAGE);
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(OTHER_TOKEN);
  });
});

describe('round 4 (Codex)', () => {
  it("P1: Supabase account changes A->B during backoff -> B's 503 never loads A's cached dashboard", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    storeSession(false); // A's cached MI token
    live.email = EMAIL; // session A
    routes['/api/auth/mindy-session'] = () => json(503, { success: false, error: 'auth_unavailable', retryable: true });
    routes['/api/auth/refresh-mi-session'] = 503;
    // A's cached token cannot be checked at first (the check 401s and the refresh is unreachable).
    routes['/api/access/check'] = 401;
    await mount();
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_MESSAGE);
    expect($('panel')).toBeNull();

    // Now A's cached token WOULD pass — but the Supabase session has switched to B.
    routes['/api/access/check'] = () => json(200, { success: true, tier: 'pro', needsOnboarding: false });
    live.email = OTHER;
    const checksBefore = calls('/api/access/check');
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    await settle();
    expect(calls('/api/auth/mindy-session')).toBe(2); // B's retry minted (503)
    expect(calls('/api/access/check')).toBe(checksBefore); // A's cache was not tried for B
    expect($('panel')).toBeNull(); // A's dashboard NOT loaded
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_MESSAGE);
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(TOKEN); // nothing cleared
  });

  it('P2: magic-link retry mints but the profile load fails -> the landing is NOT completed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    live.email = EMAIL;
    live.fireSignedIn = true;
    localStorage.setItem(PENDING_NEXT_KEY, encodePendingNext('/learn/some-tutorial', Date.now())!);
    let outage = true;
    routes['/api/auth/mindy-session'] = () => (outage
      ? json(503, { success: false, error: 'auth_unavailable', retryable: true })
      : okMint());
    routes['/api/access/check'] = 'throw'; // access cannot be established yet
    await mount('/app#access_token=abc&type=magiclink');
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_MESSAGE);

    outage = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    await settle();
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(miToken(EMAIL)); // the mint landed
    expect(localStorage.getItem(PENDING_NEXT_KEY)).not.toBeNull(); // destination NOT consumed
    expect(window.location.hash).toContain('access_token'); // landing not finished
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_RELOAD_MESSAGE);
    expect($('panel')).toBeNull();
  });
});

describe('round 5 (Codex) — the cached fallback owns its credential', () => {
  it('P1: another tab replaces the token mid access-check → no render, no email write, no landing', async () => {
    storeSession(false); // A's cached token
    live.email = EMAIL;
    live.fireSignedIn = true;
    localStorage.setItem(PENDING_NEXT_KEY, encodePendingNext('/learn/some-tutorial', Date.now())!);
    routes['/api/auth/mindy-session'] = () => json(503, { success: false, error: 'auth_unavailable', retryable: true });
    const releases: Array<(r: Response) => void> = [];
    routes['/api/access/check'] = () => new Promise<Response>((r) => { releases.push(r); }) as unknown as Response;
    await mount('/app#access_token=abc&type=magiclink');
    expect(releases.length).toBeGreaterThanOrEqual(1); // the fallback's check is in flight

    // Another tab signs in as OTHER: shared storage changes, this tab's generation does not.
    localStorage.setItem('mi_beta_auth_token', OTHER_TOKEN);
    localStorage.setItem('mi_beta_email', OTHER);
    await act(async () => { releases.forEach((r) => r(json(200, { success: true, tier: 'pro', needsOnboarding: false }))); });
    await settle();
    expect($('panel')).toBeNull(); // A's dashboard not rendered
    expect(localStorage.getItem('mi_beta_email')).toBe(OTHER); // not overwritten with A
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(OTHER_TOKEN);
    expect(localStorage.getItem(PENDING_NEXT_KEY)).not.toBeNull(); // landing not completed
    expect(window.location.hash).toContain('access_token');
  });

  it('P2: the fallback rotates the token via its own refresh, then a 5xx → the mint retry is still scheduled', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    storeSession(false);
    live.email = EMAIL;
    const ROTATED = `${btoa(JSON.stringify({ email: EMAIL }))}.rotated`;
    let outage = true;
    routes['/api/auth/mindy-session'] = () => (outage
      ? json(503, { success: false, error: 'auth_unavailable', retryable: true })
      : okMint());
    routes['/api/auth/refresh-mi-session'] = () => json(200, { success: true, email: EMAIL, sessionToken: ROTATED, authenticatedAt: new Date().toISOString() });
    let checks = 0;
    routes['/api/access/check'] = () => {
      checks += 1;
      if (checks === 1) return json(401, { success: false, error: 'expired' });
      if (checks === 2) return json(503, { success: false, error: 'down' });
      return json(200, { success: true, tier: 'pro', needsOnboarding: false });
    };
    await mount();
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(ROTATED); // the fallback's own rotation
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_MESSAGE); // retrying, not stuck

    outage = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    await settle();
    expect(calls('/api/auth/mindy-session')).toBe(2); // the retry was scheduled and ran
    expect($('panel')).not.toBeNull();
  });
});

describe('round 6 (Codex)', () => {
  it('P2: mint ok, then the owned token is refused (access 401 + refresh 401) → spinner ends at sign-in', async () => {
    live.email = EMAIL;
    routes['/api/access/check'] = 401;
    routes['/api/auth/refresh-mi-session'] = 401;
    await mount();
    expect($('loader')).toBeNull(); // no permanent spinner
    expect($('panel')).toBeNull();
    expect(localStorage.getItem('mi_beta_auth_token')).toBeNull();
    expect(host.textContent).toMatch(/session expired/i);
  });

  it('P2: another tab SIGNS OUT mid-fallback → no spinner, resolves against the new (signed-out) state', async () => {
    storeSession(false);
    live.email = EMAIL;
    routes['/api/auth/mindy-session'] = () => json(503, { success: false, error: 'auth_unavailable', retryable: true });
    const releases: Array<(r: Response) => void> = [];
    routes['/api/access/check'] = () => new Promise<Response>((r) => { releases.push(r); }) as unknown as Response;
    await mount();
    expect(releases.length).toBe(1);
    const mintsBefore = calls('/api/auth/mindy-session');

    localStorage.removeItem('mi_beta_auth_token');
    localStorage.removeItem('mi_beta_email');
    await act(async () => { releases[0](json(200, { success: true, tier: 'pro', needsOnboarding: false })); });
    await settle();
    expect($('loader')).toBeNull();
    expect($('panel')).toBeNull(); // the old account was not rendered
    expect(calls('/api/auth/mindy-session')).toBe(mintsBefore + 1); // resolution re-ran
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_MESSAGE); // outage still: notice, not a spinner
  });

  it('P2: another tab signs in as OTHER mid-fallback → this tab resolves to OTHER', async () => {
    storeSession(false);
    live.email = EMAIL;
    routes['/api/auth/mindy-session'] = () => json(503, { success: false, error: 'auth_unavailable', retryable: true });
    const releases: Array<(r: Response) => void> = [];
    routes['/api/access/check'] = (url) => (url.includes(encodeURIComponent(OTHER))
      ? json(200, { success: true, tier: 'pro', needsOnboarding: false })
      : new Promise<Response>((r) => { releases.push(r); }) as unknown as Response);
    await mount();
    expect(releases.length).toBe(1);

    // The other tab's sign-in: shared MI storage AND the shared Supabase session now say OTHER.
    localStorage.setItem('mi_beta_auth_token', OTHER_TOKEN);
    localStorage.setItem('mi_beta_email', OTHER);
    localStorage.setItem('mi_beta_authenticated_at', new Date().toISOString());
    live.email = OTHER;
    await act(async () => { releases[0](json(200, { success: true, tier: 'pro', needsOnboarding: false })); });
    await settle();
    expect($('loader')).toBeNull();
    expect($('panel')).not.toBeNull();
    expect(localStorage.getItem('mi_beta_email')).toBe(OTHER);
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(OTHER_TOKEN);
    expect(fetchUrls.some((u) => u.startsWith('/api/access/check') && u.includes(encodeURIComponent(OTHER)))).toBe(true);
  });

  it('P3: a retry that ends in a definitive 401 replaces "Retrying…" with the expired message', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    live.email = EMAIL;
    let mints = 0;
    routes['/api/auth/mindy-session'] = () => (++mints === 1
      ? json(503, { success: false, error: 'auth_unavailable', retryable: true })
      : json(401, { success: false, error: 'Invalid or expired session' }));
    await mount();
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_MESSAGE);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    await settle();
    expect(mints).toBe(2);
    expect(host.textContent).not.toContain(AUTH_UNAVAILABLE_MESSAGE);
    expect(host.textContent).toMatch(/session expired/i);
    expect($('loader')).toBeNull();
  });
});

describe('round 7 (Codex) — a cross-tab token change is re-resolved, never orphaned', () => {
  /** Another tab signs in as OTHER: shared MI storage and the shared Supabase session both change. */
  function otherTabSignsIn() {
    localStorage.setItem('mi_beta_auth_token', OTHER_TOKEN);
    localStorage.setItem('mi_beta_email', OTHER);
    localStorage.setItem('mi_beta_authenticated_at', new Date().toISOString());
    live.email = OTHER;
  }

  it('token changes while /api/auth/mindy-session is pending → no stuck loading; resolves to the new account', async () => {
    live.email = EMAIL;
    let release: (r: Response) => void = () => {};
    routes['/api/auth/mindy-session'] = () => new Promise<Response>((r) => { release = r; }) as unknown as Response;
    await mount();
    expect($('loader')).not.toBeNull(); // initial loading while the mint is pending

    otherTabSignsIn();
    await act(async () => { release(okMint()); }); // A's mint lands late
    await settle();
    expect($('loader')).toBeNull();
    expect($('panel')).not.toBeNull();
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(OTHER_TOKEN); // A's late mint not written
    expect(localStorage.getItem('mi_beta_email')).toBe(OTHER);
  });

  it('token changes during retry backoff → the retry re-resolves; no orphaned "Retrying…"', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    live.email = EMAIL;
    routes['/api/auth/mindy-session'] = () => json(503, { success: false, error: 'auth_unavailable', retryable: true });
    await mount();
    expect(host.textContent).toContain(AUTH_UNAVAILABLE_MESSAGE);

    otherTabSignsIn();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    await settle();
    expect(host.textContent).not.toContain(AUTH_UNAVAILABLE_MESSAGE);
    expect($('loader')).toBeNull();
    expect($('panel')).not.toBeNull(); // signed in as the account the other tab stored
    expect(localStorage.getItem('mi_beta_email')).toBe(OTHER);
  });
});

describe('Q6 — another tab signing in during the initial session lookup is never wiped (Reviewer B on #3020)', () => {
  const OTHER = 'other@example.test';
  it('cached A, live B, and another tab stores B while the lookup awaits → B\'s fresh credential survives', async () => {
    storeSession(true); // this tab's cache: A (EMAIL)
    live.email = OTHER; // the live Supabase session is B
    live.onGetSession = () => {
      // Another tab finished signing in as B and wrote the shared storage.
      localStorage.setItem('mi_beta_email', OTHER);
      localStorage.setItem('mi_beta_auth_token', miToken(OTHER));
      localStorage.setItem('mi_beta_authenticated_at', new Date().toISOString());
    };
    await mount();
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(miToken(OTHER));
    expect(localStorage.getItem('mi_beta_email')).toBe(OTHER);
    // Re-resolved against the new storage: B's cache matches the live session → no clear, no re-mint.
    expect(calls('/api/auth/mindy-session')).toBe(0);
  });

  it('another tab SIGNS OUT during the lookup → nothing is re-minted over it from the stale read', async () => {
    storeSession(true);
    live.email = OTHER;
    live.onGetSession = () => {
      localStorage.removeItem('mi_beta_email');
      localStorage.removeItem('mi_beta_auth_token');
      localStorage.removeItem('mi_beta_authenticated_at');
    };
    await mount();
    // The stale "A cached, B live" read must not drive a clear+bootstrap; the re-resolution sees
    // no cache and bootstraps from the live session exactly once, as a fresh load would.
    expect(calls('/api/auth/mindy-session')).toBeLessThanOrEqual(1);
  });

  it('no other tab → the stale-cache rule is unchanged: cached A, live B → A is dropped and B is minted', async () => {
    storeSession(true);
    live.email = OTHER;
    routes['/api/auth/mindy-session'] = () => json(200, { success: true, email: OTHER, sessionToken: miToken(OTHER), authenticatedAt: new Date().toISOString() });
    await mount();
    expect(calls('/api/auth/mindy-session')).toBe(1);
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(miToken(OTHER));
  });
});

// Codex on #3059 (P1): a refresh outage hides WHICH account the stored Supabase session is.
describe('refresh outage with a stored session for ANOTHER account', () => {
  it('never fast-paths into the cached Mindy credential of a different account', async () => {
    storeSession(true); // cached Mindy credential: EMAIL (account A), fresh
    localStorage.setItem('sb-test-auth-token', JSON.stringify({ access_token: 'x', user: { email: 'other@example.test' } }));
    live.outage = true;
    await mount();
    expect(calls('/api/access/check')).toBe(0); // A's profile/access was never loaded
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(TOKEN); // nothing wiped during the outage
  });
  it('the SAME account stored (or none) still fast-paths in during the outage (unchanged)', async () => {
    storeSession(true);
    localStorage.setItem('sb-test-auth-token', JSON.stringify({ access_token: 'x', user: { email: EMAIL } }));
    live.outage = true;
    await mount();
    expect(calls('/api/access/check')).toBeGreaterThan(0);
  });
});

// Codex round 2 on #3059
describe('#3059 round 2: sign-out, project scope, renewed timestamp', () => {
  it('(P0) sign-out during a refresh outage still removes the stored Supabase session on this device', async () => {
    storeSession(true);
    localStorage.setItem('sb-test-auth-token', JSON.stringify({ access_token: 'x', user: { email: EMAIL } }));
    localStorage.setItem('sb-test-auth-token-code-verifier', '"v"');
    await mount();
    live.outage = true; // signOut now returns an error before the SDK removes anything
    const w = window as unknown as { __mindySignOut: () => Promise<void> };
    await act(async () => { await w.__mindySignOut(); });
    expect(localStorage.getItem('sb-test-auth-token')).toBeNull();
    expect(localStorage.getItem('sb-test-auth-token-code-verifier')).toBeNull();
    expect(localStorage.getItem('mi_beta_auth_token')).toBeNull();
  });
  it('(P1) another Supabase project in the browser (Action Planner) is never read as Mindy\'s session', async () => {
    storeSession(true);
    localStorage.setItem('sb-planner-auth-token', JSON.stringify({ access_token: 'x', user: { email: 'other@example.test' } }));
    live.outage = true;
    await mount();
    expect(calls('/api/access/check')).toBeGreaterThan(0); // fast path kept: the planner session is not Mindy's
    expect(localStorage.getItem('sb-planner-auth-token')).not.toBeNull();
  });
  it('(P1) a renewal by another tab during the lookup (same token) is honoured, never sent down the no-cache path', async () => {
    storeSession(false); // stale timestamp when the lookup starts
    live.onGetSession = () => { localStorage.setItem('mi_beta_authenticated_at', new Date().toISOString()); };
    routes['/api/auth/mindy-session'] = () => json(503, { success: false, error: 'auth_unavailable', retryable: true });
    await mount();
    expect(localStorage.getItem('mi_beta_auth_token')).toBe(TOKEN); // the renewed session is kept
    expect(calls('/api/auth/mindy-session')).toBe(0); // decided on the RE-READ (fresh) timestamp: fast path
    expect(calls('/api/access/check')).toBeGreaterThan(0);
  });
});

