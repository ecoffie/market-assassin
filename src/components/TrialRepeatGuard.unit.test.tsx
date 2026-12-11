// @vitest-environment jsdom
/**
 * TrialRepeatGuard in a browser DOM: landing on /app/signup?paid=1 records the trial, and a later click on a
 * trial checkout link goes back to "create your account" instead of Stripe. Other links are untouched.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PRO_TRIAL_ANNUAL, PRO_TRIAL_MONTHLY } from '@/components/public-site/pricing/app-plan-links';
import { TRIAL_AGAIN_URL, TRIAL_BILLING_URL, TRIAL_STARTED_KEY, trialNav } from '@/lib/billing/trial-repeat-guard';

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
  vi.unstubAllGlobals();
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

  const signedInWithRecordedTrial = (meStatus: number, meBody: unknown) => {
    window.localStorage.setItem(TRIAL_STARTED_KEY, String(Date.now() - 60_000));
    window.localStorage.setItem('mi_beta_auth_token', 'signed-in-token');
    const f = vi.fn(async () => ({ ok: meStatus < 300, status: meStatus, json: async () => meBody }));
    vi.stubGlobal('fetch', f);
    return f;
  };
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

  it('a server-confirmed FREE member reaches checkout even after a trial was recorded in this browser', async () => {
    // Regression 2026-12-02: a free member was looped to "create your account" on /app/signup.
    const f = signedInWithRecordedTrial(200, { email: 'free@example.com', plan: 'free', proFeatures: false, trialCheckoutEligible: true });
    await mountAt('/pricing');
    const ev = clickLink(PRO_TRIAL_MONTHLY);
    await settle();
    expect(ev.defaultPrevented).toBe(true); // held until the plan is known
    expect(f).toHaveBeenCalledWith('/api/app/me', expect.objectContaining({ headers: { 'x-mi-auth-token': 'signed-in-token' }, cache: 'no-store' }));
    expect(trialNav.go).toHaveBeenCalledWith(PRO_TRIAL_MONTHLY);
  });

  it.each(['pro', 'team', 'enterprise'])('a signed-in %s member (incl. a trialist) is sent to Billing, never a second trial', async (plan) => {
    signedInWithRecordedTrial(200, { email: 'paid@example.com', plan, proFeatures: true, trialCheckoutEligible: false });
    await mountAt('/home');
    const ev = clickLink(PRO_TRIAL_MONTHLY);
    await settle();
    expect(ev.defaultPrevented).toBe(true);
    expect(trialNav.go).toHaveBeenCalledWith(TRIAL_BILLING_URL);
    expect(trialNav.go).not.toHaveBeenCalledWith(PRO_TRIAL_MONTHLY);
  });

  it.each([
    ['an expired / rejected token (401)', 401, { error: 'unauthorized' }],
    ['an auth outage (503)', 503, { error: 'auth_unavailable' }],
    ['a failed lookup (500)', 500, {}],
    ['a response with no plan', 200, { email: 'x@example.com', plan: null, proFeatures: false, trialCheckoutEligible: null }],
    ['unknown proFeatures on free', 200, { email: 'x@example.com', plan: 'free', proFeatures: null, trialCheckoutEligible: null }],
    ['degraded trial eligibility on free', 200, { email: 'x@example.com', plan: 'free', proFeatures: false, trialCheckoutEligible: null }],
  ])('%s is UNKNOWN: the click is still intercepted (finish account), never checkout', async (_l, status, body) => {
    signedInWithRecordedTrial(status as number, body);
    await mountAt('/market-intelligence');
    const ev = clickLink(PRO_TRIAL_MONTHLY);
    await settle();
    expect(ev.defaultPrevented).toBe(true);
    expect(trialNav.go).toHaveBeenCalledWith(TRIAL_AGAIN_URL);
  });

  it('rapid second click cancels the first in-flight lookup (newest click wins)', async () => {
    window.localStorage.setItem(TRIAL_STARTED_KEY, String(Date.now() - 60_000));
    window.localStorage.setItem('mi_beta_auth_token', 'signed-in-token');
    const resolvers: Array<() => void> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise((resolve) => {
        resolvers.push(() => resolve({ ok: true, status: 200, json: async () => ({ email: 'free@example.com', plan: 'free', proFeatures: false, trialCheckoutEligible: true }) }));
      })),
    );
    await mountAt('/pricing');
    clickLink(PRO_TRIAL_MONTHLY);
    clickLink(PRO_TRIAL_ANNUAL);
    // Resolve second click first, then stale first click — only the annual URL should fire.
    resolvers[1]();
    await settle();
    resolvers[0]();
    await settle();
    expect(trialNav.go).toHaveBeenCalledTimes(1);
    expect(trialNav.go).toHaveBeenCalledWith(PRO_TRIAL_ANNUAL);
  });

  it('unmounting while /api/app/me is in flight cancels late navigation', async () => {
    window.localStorage.setItem(TRIAL_STARTED_KEY, String(Date.now() - 60_000));
    window.localStorage.setItem('mi_beta_auth_token', 'signed-in-token');
    let resolveFetch!: () => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise((resolve) => {
        resolveFetch = () => resolve({ ok: true, status: 200, json: async () => ({ email: 'free@example.com', plan: 'free', proFeatures: false, trialCheckoutEligible: true }) });
      })),
    );
    await mountAt('/pricing');
    clickLink(PRO_TRIAL_MONTHLY);
    await act(async () => { root?.unmount(); });
    root = null;
    resolveFetch();
    await settle();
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

  it('records the trial on /app?trial=started (Pro + add-on return page)', async () => {
    await mountAt('/app?trial=started');
    expect(Number(window.localStorage.getItem(TRIAL_STARTED_KEY))).toBeGreaterThan(0);
  });

  it('intercepts a repeat Pro + add-on POST form submission and sends to account setup', async () => {
    window.localStorage.setItem(TRIAL_STARTED_KEY, String(Date.now() - 60_000));
    await mountAt('/pricing');
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = '/api/checkout/pro-credits?addon=mid&billing=monthly';
    document.body.append(form);
    const ev = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(ev);
    form.remove();
    expect(ev.defaultPrevented).toBe(true);
    expect(trialNav.go).toHaveBeenCalledWith(TRIAL_AGAIN_URL);
  });

  it('lets a first-time Pro + add-on POST form submission through', async () => {
    await mountAt('/pricing');
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = '/api/checkout/pro-credits?addon=mid&billing=monthly';
    document.body.append(form);
    const ev = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(ev);
    form.remove();
    expect(ev.defaultPrevented).toBe(false);
    expect(trialNav.go).not.toHaveBeenCalled();
  });

  it('allows a server-confirmed FREE member to submit the Pro + add-on POST form after a recorded trial', async () => {
    signedInWithRecordedTrial(200, { email: 'free@example.com', plan: 'free', proFeatures: false, trialCheckoutEligible: true });
    await mountAt('/pricing');
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = '/api/checkout/pro-credits?addon=mid&billing=monthly';
    const submitSpy = vi.spyOn(form, 'submit').mockImplementation(() => {});
    document.body.append(form);
    const ev = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(ev);
    await settle();
    form.remove();
    expect(ev.defaultPrevented).toBe(true);
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(trialNav.go).not.toHaveBeenCalled();
  });

  it('sends a signed-in paid/ineligible member submitting the add-on form to Billing, and unreadable eligibility to account setup', async () => {
    signedInWithRecordedTrial(200, { email: 'paid@example.com', plan: 'free', proFeatures: false, trialCheckoutEligible: false });
    await mountAt('/pricing');
    const paidForm = document.createElement('form');
    paidForm.method = 'POST';
    paidForm.action = '/api/checkout/pro-credits?addon=mid&billing=monthly';
    const paidSubmit = vi.spyOn(paidForm, 'submit').mockImplementation(() => {});
    document.body.append(paidForm);
    paidForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    paidForm.remove();
    expect(paidSubmit).not.toHaveBeenCalled();
    expect(trialNav.go).toHaveBeenCalledWith(TRIAL_BILLING_URL);

    vi.mocked(trialNav.go).mockClear();
    signedInWithRecordedTrial(200, { email: 'x@example.com', plan: 'free', proFeatures: false, trialCheckoutEligible: null });
    const unknownForm = document.createElement('form');
    unknownForm.method = 'POST';
    unknownForm.action = '/api/checkout/pro-credits?addon=mid&billing=monthly';
    const unknownSubmit = vi.spyOn(unknownForm, 'submit').mockImplementation(() => {});
    document.body.append(unknownForm);
    unknownForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    unknownForm.remove();
    expect(unknownSubmit).not.toHaveBeenCalled();
    expect(trialNav.go).toHaveBeenCalledWith(TRIAL_AGAIN_URL);
  });
});
