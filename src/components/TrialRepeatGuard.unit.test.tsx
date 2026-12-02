// @vitest-environment jsdom
/**
 * TrialRepeatGuard in a browser DOM: landing on /app/signup?paid=1 records the trial, and a later click on a
 * trial checkout link goes back to "create your account" instead of Stripe. Other links are untouched.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PRO_TRIAL_MONTHLY } from '@/components/public-site/pricing/app-plan-links';
import { TRIAL_AGAIN_URL, TRIAL_STARTED_KEY, trialNav } from '@/lib/billing/trial-repeat-guard';

vi.mock('next/navigation', () => ({ usePathname: () => window.location.pathname }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement;

async function mountAt(url: string) {
  window.history.replaceState(null, '', url);
  const { default: TrialRepeatGuard } = await import('./TrialRepeatGuard');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(<TrialRepeatGuard />); });
}

function clickLink(href: string): MouseEvent {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = 'Start 14-day free trial';
  document.body.append(a);
  const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  a.dispatchEvent(ev);
  a.remove();
  return ev;
}

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(trialNav, 'go').mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  host?.remove();
  vi.restoreAllMocks();
});

describe('TrialRepeatGuard', () => {
  it('records the trial on the post-checkout page', async () => {
    await mountAt('/app/signup?paid=1');
    expect(Number(window.localStorage.getItem(TRIAL_STARTED_KEY))).toBeGreaterThan(0);
  });

  it('does not refresh the record on its own "again" redirect', async () => {
    await mountAt('/app/signup?paid=1&again=1');
    expect(window.localStorage.getItem(TRIAL_STARTED_KEY)).toBeNull();
  });

  it('sends a repeat trial click back to account setup instead of Stripe', async () => {
    window.localStorage.setItem(TRIAL_STARTED_KEY, String(Date.now() - 60_000));
    await mountAt('/pricing');
    const ev = clickLink(`${PRO_TRIAL_MONTHLY}?prefilled_email=a%40b.com`);
    expect(ev.defaultPrevented).toBe(true);
    expect(trialNav.go).toHaveBeenCalledWith(TRIAL_AGAIN_URL);
  });

  it('lets a signed-in (free) member through to checkout even after a trial was recorded in this browser', async () => {
    // Regression 2026-12-02: a free member was looped to "create your account" on /app/signup.
    window.localStorage.setItem(TRIAL_STARTED_KEY, String(Date.now() - 60_000));
    window.localStorage.setItem('mi_beta_auth_token', 'signed-in-token');
    await mountAt('/pricing');
    const ev = clickLink(PRO_TRIAL_MONTHLY);
    expect(ev.defaultPrevented).toBe(false);
    expect(trialNav.go).not.toHaveBeenCalled();
  });

  it('lets the first trial click through', async () => {
    await mountAt('/pricing');
    const ev = clickLink(PRO_TRIAL_MONTHLY);
    expect(ev.defaultPrevented).toBe(false);
    expect(trialNav.go).not.toHaveBeenCalled();
  });

  it('never touches non-trial links, even after a trial', async () => {
    window.localStorage.setItem(TRIAL_STARTED_KEY, String(Date.now()));
    await mountAt('/pricing');
    const ev = clickLink('https://buy.stripe.com/28EfZi5Ey97cgVL3OEfnO15');
    expect(ev.defaultPrevented).toBe(false);
    expect(trialNav.go).not.toHaveBeenCalled();
  });
});
