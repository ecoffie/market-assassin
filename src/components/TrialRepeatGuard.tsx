'use client';

/**
 * Stops a second 14-day trial checkout from the same browser (see src/lib/billing/trial-repeat-guard.ts).
 * Mounted once in the root layout. It renders nothing: it records the trial on the post-checkout page
 * and, for 14 days, turns a click on any trial checkout link into "finish creating your account".
 */
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import {
  confirmSessionPlan, decideRepeatTrialClick, isPostCheckoutPage, isTrialCheckoutHref, markTrialStarted, readSessionToken,
  TRIAL_AGAIN_URL, TRIAL_BILLING_URL, trialNav, trialStartedRecently,
} from '@/lib/billing/trial-repeat-guard';

export default function TrialRepeatGuard() {
  const pathname = usePathname();

  useEffect(() => {
    try {
      // The "again" visit is our own redirect, not a new checkout: don't refresh the clock on it.
      const sp = new URLSearchParams(window.location.search);
      if (isPostCheckoutPage(window.location.pathname, window.location.search) && !sp.has('again')) {
        markTrialStarted(window.localStorage);
      }
    } catch { /* storage blocked */ }
  }, [pathname]);

  useEffect(() => {
    let alive = true;
    let seq = 0;
    let pending: AbortController | null = null;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || !isTrialCheckoutHref(a.href)) return;
      let started = false;
      let token: string | null = null;
      try {
        started = trialStartedRecently(window.localStorage);
        token = readSessionToken(window.localStorage);
      } catch { started = false; }
      if (!started) return;
      // Hold the click until we know who this is. A token alone is not proof of the Free plan: only a
      // server-confirmed Free plan reaches checkout; a confirmed paid/trial plan goes to Billing; unknown
      // keeps the original guard ("finish creating your account").
      e.preventDefault();
      e.stopPropagation();
      const href = a.href;
      pending?.abort();
      pending = null;
      if (!token) { trialNav.go(TRIAL_AGAIN_URL); return; }
      const reqSeq = ++seq;
      const controller = new AbortController();
      pending = controller;
      void confirmSessionPlan(token, fetch, controller.signal).then((plan) => {
        if (!alive || reqSeq !== seq || controller.signal.aborted) return;
        const action = decideRepeatTrialClick(plan);
        trialNav.go(action === 'checkout' ? href : action === 'billing' ? TRIAL_BILLING_URL : TRIAL_AGAIN_URL);
      });
    };
    const onSubmit = (e: SubmitEvent) => {
      if (e.defaultPrevented) return;
      const form = (e.target as Element | null)?.closest?.('form') as HTMLFormElement | null;
      const action = form?.getAttribute('action') || form?.action;
      if (!form || !isTrialCheckoutHref(action)) return;
      let started = false;
      let token: string | null = null;
      try {
        started = trialStartedRecently(window.localStorage);
        token = readSessionToken(window.localStorage);
      } catch { started = false; }
      if (!started) return;
      e.preventDefault();
      e.stopPropagation();
      pending?.abort();
      pending = null;
      if (!token) { trialNav.go(TRIAL_AGAIN_URL); return; }
      const reqSeq = ++seq;
      const controller = new AbortController();
      pending = controller;
      void confirmSessionPlan(token, fetch, controller.signal).then((plan) => {
        if (!alive || reqSeq !== seq || controller.signal.aborted) return;
        const decision = decideRepeatTrialClick(plan);
        if (decision === 'checkout') {
          form.submit();
          return;
        }
        trialNav.go(decision === 'billing' ? TRIAL_BILLING_URL : TRIAL_AGAIN_URL);
      });
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('submit', onSubmit, true);
    return () => {
      alive = false;
      seq += 1;
      pending?.abort();
      pending = null;
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('submit', onSubmit, true);
    };
  }, [pathname]);

  return null;
}
