'use client';

/**
 * Stops a second 14-day trial checkout from the same browser (see src/lib/billing/trial-repeat-guard.ts).
 * Mounted once in the root layout. It renders nothing: it records the trial on the post-checkout page
 * and, for 14 days, turns a click on any trial checkout link into "finish creating your account".
 */
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { isPostCheckoutPage, isTrialCheckoutHref, markTrialStarted, TRIAL_AGAIN_URL, trialNav, trialStartedRecently } from '@/lib/billing/trial-repeat-guard';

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
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || !isTrialCheckoutHref(a.href)) return;
      let started = false;
      try { started = trialStartedRecently(window.localStorage); } catch { started = false; }
      if (!started) return;
      e.preventDefault();
      e.stopPropagation();
      trialNav.go(TRIAL_AGAIN_URL);
    };
    const onSubmit = (e: SubmitEvent) => {
      if (e.defaultPrevented) return;
      const form = (e.target as Element | null)?.closest?.('form') as HTMLFormElement | null;
      const action = form?.getAttribute('action') || form?.action;
      if (!form || !isTrialCheckoutHref(action)) return;
      let started = false;
      try { started = trialStartedRecently(window.localStorage); } catch { started = false; }
      if (!started) return;
      e.preventDefault();
      e.stopPropagation();
      trialNav.go(TRIAL_AGAIN_URL);
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('submit', onSubmit, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('submit', onSubmit, true);
    };
  }, []);

  return null;
}
