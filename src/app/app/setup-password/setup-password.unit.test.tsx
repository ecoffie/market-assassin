// @vitest-environment jsdom
/**
 * Regression (customer report 2026-12-03, Pro trial buyer: "Can't sign in or set up account"):
 * an expired or already-used setup link reaches this page as
 * `#error=access_denied&error_code=otp_expired`, never as a session. The page ignored it and
 * showed "Loading your setup session" forever. It must say the link is spent and offer ways in
 * that do not depend on it — and a session that DOES load must keep the form (never replaced
 * by the timeout fallback mid-typing, the reset-password bug of 2026-10-05).
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupLinkErrorFromUrl, SETUP_LINK_EXPIRED_MESSAGE } from '@/lib/mindy/setup-link-error';

let sessionResult: { data: { session: unknown } } = { data: { session: null } };
const getSessionSpy = vi.fn(() => Promise.resolve(sessionResult));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement('a', { href, ...rest }, children),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/mindy/MindyLogo', () => ({ MindyLogo: () => null }));
vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => ({
    auth: {
      getSession: getSessionSpy,
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  }),
}));

import MISetupPasswordPage from './page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

async function mount() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(React.createElement(MISetupPasswordPage));
  });
  await act(async () => {
    await Promise.resolve();
  });
}

const links = () => Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href'));

beforeEach(() => {
  vi.useFakeTimers();
  sessionResult = { data: { session: null } };
  getSessionSpy.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe('setup-password: spent or expired link', () => {
  it('says the link expired and offers a new link + OAuth, instead of loading forever', async () => {
    window.history.replaceState(
      null,
      '',
      '/app/setup-password#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired',
    );
    await mount();

    expect(container.textContent).toContain(SETUP_LINK_EXPIRED_MESSAGE);
    expect(container.textContent).not.toContain('Loading your setup session');
    expect(links()).toEqual(expect.arrayContaining(['/setup-account', '/app']));
    expect(container.querySelector('input[type="password"]')).toBeNull();
    // A known-bad link never waits on Supabase.
    expect(getSessionSpy).not.toHaveBeenCalled();
  });

  it('reads an error carried in the query string too', async () => {
    window.history.replaceState(null, '', '/app/setup-password?error=access_denied&error_code=otp_expired');
    await mount();
    expect(container.textContent).toContain(SETUP_LINK_EXPIRED_MESSAGE);
  });

  it('turns a session that never arrives into the recovery state after 8s', async () => {
    window.history.replaceState(null, '', '/app/setup-password');
    await mount();
    expect(container.textContent).toContain('Loading your setup session');

    await act(async () => {
      vi.advanceTimersByTime(8000);
    });
    expect(container.querySelector('[data-testid="setup-link-failed"]')).not.toBeNull();
    expect(links()).toEqual(expect.arrayContaining(['/setup-account', '/app']));
  });

  it('keeps the password form after 8s once the setup session has loaded', async () => {
    sessionResult = { data: { session: { access_token: 't' } } };
    window.history.replaceState(null, '', '/app/setup-password');
    await mount();
    expect(container.querySelector('input[type="password"]')).not.toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(9000);
    });
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="setup-link-failed"]')).toBeNull();
  });
});

describe('setupLinkErrorFromUrl', () => {
  it('returns null for a normal token hash or an empty URL', () => {
    expect(setupLinkErrorFromUrl('#access_token=a&type=invite', '')).toBeNull();
    expect(setupLinkErrorFromUrl('', '?next=%2Fopportunity-map')).toBeNull();
    expect(setupLinkErrorFromUrl('', '')).toBeNull();
  });

  it('maps an unrecognised error to a generic message with the detail', () => {
    expect(setupLinkErrorFromUrl('#error=server_error&error_description=Database+error', '')).toBe(
      'This setup link did not work (Database error).',
    );
  });
});
