// @vitest-environment jsdom
/**
 * /app sign-in bootstrap, BEHAVIOUR (not source text). Customer bug: in Settings, clicking "Billing & credits"
 * bounced back to "Alerts & matching", and reloading a non-map panel dropped people on the home panel.
 *
 * Root cause: Settings tabs and panel switches rewrite the URL in place with `history.replaceState`. Next.js
 * syncs that into `useSearchParams`, which then returns a NEW object. The bootstrap effect depended on that
 * object, so every tab click re-ran sign-in -> `loadUserProfile` -> `setIsLoading(true)`, the loader replaced the
 * dashboard and Settings remounted on its default tab.
 *
 * This renders the real `AppPage` (src/app/app/page.tsx) with:
 *   - `useSearchParams` that, like Next, hands out a new URLSearchParams after every `history.replaceState`;
 *   - a stub `PanelContainer` that counts how often the open panel MOUNTS and has a "tab" button doing the same
 *     `replaceState` call the Settings panel makes;
 *   - a mocked network (/api/access/check) and no Supabase session. No real auth, no network.
 * Fails when the bootstrap effect depends on the `searchParams` object (tests 1-3); passes on main as merged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useEffect, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ── Next's navigation hook: a new URLSearchParams object after every replaceState (what Next does). ──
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

// ── Stub the heavy children; PanelContainer exposes what the bug was about. ──
const panel = vi.hoisted(() => ({ mounts: 0, lastPanel: '' as string }));
vi.mock('@/components/app/panels', () => ({
  default: function PanelContainerStub(props: { activePanel: string }) {
    panel.lastPanel = props.activePanel;
    useEffect(() => { panel.mounts += 1; }, []); // counts MOUNTS of the open panel (a remount resets Settings' tab)
    return (
      <div data-testid="panel" data-panel={props.activePanel}>
        <button data-testid="tab-billing" onClick={() => window.history.replaceState(null, '', '/app?panel=settings&section=billing')} />
        <button data-testid="tab-alerts" onClick={() => window.history.replaceState(null, '', '/app?panel=settings&section=alerts')} />
      </div>
    );
  },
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
vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => null })); // no live OAuth session
vi.mock('@/lib/supabase/auth', () => ({ signInWithGoogle: async () => {}, signInWithMicrosoft: async () => {} }));

import AppPage from './page';

let host: HTMLDivElement;
let root: Root;
let fetchUrls: string[];
const realReplaceState = window.history.replaceState.bind(window.history);
const $ = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const accessChecks = () => fetchUrls.filter((u) => u.startsWith('/api/access/check')).length;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 25)); });

function signedInStorage() {
  localStorage.setItem('mi_beta_email', 'person@example.test');
  localStorage.setItem('mi_beta_authenticated_at', new Date().toISOString());
  localStorage.setItem('mi_beta_auth_token', 'token');
}

async function mountAt(url: string) {
  realReplaceState(null, '', url);
  nav.refresh();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<AppPage />); });
  await settle();
}

beforeEach(() => {
  panel.mounts = 0;
  panel.lastPanel = '';
  fetchUrls = [];
  localStorage.clear();
  sessionStorage.clear();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : input.url;
    fetchUrls.push(url);
    if (url.startsWith('/api/access/check')) {
      return new Response(JSON.stringify({ success: true, tier: 'pro', needsOnboarding: false }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  // A reload: Navigation Timing says so. (Main reset every non-map panel to home on this.)
  vi.spyOn(performance, 'getEntriesByType').mockImplementation(((type: string) =>
    type === 'navigation' ? [{ type: 'reload' }] : []) as typeof performance.getEntriesByType);
  // Like Next: every in-place URL rewrite hands useSearchParams a new object.
  window.history.replaceState = ((data: unknown, unused: string, url?: string | URL | null) => {
    realReplaceState(data, unused, url);
    nav.refresh();
  }) as typeof window.history.replaceState;
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.history.replaceState = realReplaceState;
  vi.restoreAllMocks();
});

describe('/app sign-in bootstrap survives in-place URL rewrites', () => {
  it('(1) a signed-in user clicking Settings tabs does not re-run sign-in, show the loader, or remount Settings', async () => {
    signedInStorage();
    await mountAt('/app?panel=settings');
    expect($('panel')?.dataset.panel).toBe('settings');
    expect(accessChecks()).toBe(1); // the one sign-in check
    expect(panel.mounts).toBe(1);

    for (const tab of ['tab-billing', 'tab-alerts', 'tab-billing']) {
      await act(async () => { $(tab)!.click(); });
      await settle();
      expect($('loader')).toBeNull(); // no setIsLoading(true) flash
      expect($('panel')?.dataset.panel).toBe('settings');
    }
    expect(window.location.search).toBe('?panel=settings&section=billing'); // the URL really did change
    expect(accessChecks()).toBe(1); // sign-in was NOT re-run by 3 tab clicks
    expect(panel.mounts).toBe(1); // Settings was never remounted on its default tab
  });

  it('(2) the bootstrap runs once per ?email= value, does not loop, and does run again for a new value', async () => {
    signedInStorage();
    await mountAt('/app?panel=settings&email=person@example.test');
    expect(accessChecks()).toBe(1);

    // Several in-place URL rewrites plus a forced re-render with the same ?email= value.
    for (let i = 0; i < 3; i++) {
      // A tab rewrite that keeps the same ?email= value (the unchanged input).
      await act(async () => { window.history.replaceState(null, '', `/app?panel=settings&section=tab${i}&email=person@example.test`); });
      await act(async () => { root.render(<AppPage />); });
    }
    await settle();
    expect(accessChecks()).toBe(1);

    // A real change of ?email= is a different input: the check runs again, once.
    await act(async () => { window.history.replaceState(null, '', '/app?panel=settings&email=other@example.test'); });
    await settle();
    expect(accessChecks()).toBe(2);
    await settle();
    await settle();
    expect(accessChecks()).toBe(2); // and it does not keep going
  });

  it('(2b) arriving with ?email= and then clicking a tab (which drops ?email=) does not re-run sign-in or remount Settings', async () => {
    signedInStorage();
    await mountAt('/app?panel=settings&email=person@example.test');
    expect(accessChecks()).toBe(1);
    expect(panel.mounts).toBe(1);

    // The tab buttons rewrite the URL to /app?panel=settings&section=... — no ?email=. Removing the parameter is not a new input.
    for (const tab of ['tab-billing', 'tab-alerts']) {
      await act(async () => { $(tab)!.click(); });
      await settle();
      expect($('loader')).toBeNull();
    }
    expect(window.location.search).not.toContain('email=');
    expect(accessChecks()).toBe(1);
    expect(panel.mounts).toBe(1);

    // A genuinely new ?email= value still re-runs it, once.
    await act(async () => { window.history.replaceState(null, '', '/app?panel=settings&email=other@example.test'); });
    await settle();
    expect(accessChecks()).toBe(2);
  });

  it('(3) a reload keeps the open panel instead of dropping to the home panel', async () => {
    signedInStorage();
    const writes: string[] = [];
    const inner = window.history.replaceState;
    window.history.replaceState = ((d: unknown, u: string, url?: string | URL | null) => {
      writes.push(String(url));
      inner(d, u, url);
    }) as typeof window.history.replaceState;
    await mountAt('/app?panel=proposals');
    expect(panel.lastPanel).toBe('proposals');
    expect(window.location.search).toBe('?panel=proposals');
    expect(writes).not.toContain('/app'); // main rewrote the URL to bare /app on reload
  });

  it('(4) a signed-out visit takes the same sign-in path: no access check, the sign-in form, ?email= prefilled', async () => {
    await mountAt('/app?email=Person@Example.test');
    expect($('panel')).toBeNull();
    expect($('loader')).toBeNull();
    expect(host.textContent).toContain('Sign in to Mindy');
    expect(accessChecks()).toBe(0); // nothing is asked of the server for a signed-out visitor
    expect(fetchUrls.filter((u) => u.startsWith('/api/'))).toEqual([]);
    const input = host.querySelector('input[type="email"]') as HTMLInputElement | null;
    expect(input?.value).toBe('person@example.test'); // the ?email= param, normalised, as before
  });
});
