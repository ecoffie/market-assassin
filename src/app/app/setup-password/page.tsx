'use client';

import Link from 'next/link';
import { withNext } from '@/lib/mindy/safe-next';
import { postSignupPath } from '@/lib/mindy/post-signup-destination';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MindyLogo } from '@/components/mindy/MindyLogo';
import { getSupabase } from '@/lib/supabase/client';
import {
  SETUP_SESSION_TIMEOUT_MESSAGE,
  setupLinkErrorFromUrl,
} from '@/lib/mindy/setup-link-error';

// Not exported: a page module may only export Next's page fields.
const SETUP_SESSION_TIMEOUT_MS = 8000;

export default function MISetupPasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [hasSetupSession, setHasSetupSession] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState('');
  const [linkError, setLinkError] = useState('');

  useEffect(() => {
      // Canonical is getmindy.ai. Allow getmindy.ai + mi.govcongiants.com (overlap
      // window) + localhost. Foreign host → getmindy.ai.
      const okHosts = ['getmindy.ai', 'mi.govcongiants.com', 'localhost'];
      if (!okHosts.includes(window.location.hostname)) {
        window.location.replace(`https://getmindy.ai/app/setup-password${window.location.search}${window.location.hash}`);
      return;
    }

    // An expired / already-used link comes back as #error=...&error_code=otp_expired, never as
    // a session. Say so at once instead of "Loading..." forever (customer report 2026-12-03).
    const urlError = setupLinkErrorFromUrl(window.location.hash, window.location.search);
    if (urlError) {
      setLinkError(urlError);
      return;
    }

    const supabase = getSupabase();
    if (!supabase) return;

    // Fallback for a session that NEVER arrives (bogus/revoked token, no link at all). It is
    // cancelled the moment a session loads, so it can never replace the form mid-typing
    // (the reset-password regression of 2026-10-05).
    let sessionLoaded = false;
    const loadTimeout = window.setTimeout(() => {
      if (sessionLoaded) return;
      setLinkError((current) => current || SETUP_SESSION_TIMEOUT_MESSAGE);
    }, SETUP_SESSION_TIMEOUT_MS);
    const markSessionLoaded = () => {
      sessionLoaded = true;
      window.clearTimeout(loadTimeout);
      setLinkError('');
      setHasSetupSession(true);
    };

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) markSessionLoaded();
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN') {
        markSessionLoaded();
      }
    });

    return () => {
      window.clearTimeout(loadTimeout);
      subscription.unsubscribe();
    };
  }, []);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');

    if (!password || !confirmPassword) {
      setError('Enter and confirm your password');
      return;
    }

    if (password.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    const supabase = getSupabase();
    if (!supabase) {
      setError('Account setup is not configured yet');
      return;
    }

    setIsLoading(true);
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) {
        setError(updateError.message);
        return;
      }

      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        setError('Password created, but we could not verify your session. Please sign in to continue.');
        return;
      }

      const completeRes = await fetch('/api/auth/mindy-complete-signup', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
        },
      });

      if (!completeRes.ok) {
        setError('Password created, but we could not finish account setup. Please sign in to continue.');
        return;
      }

      localStorage.removeItem('mi_beta_email');
      localStorage.removeItem('mi_beta_2fa_verified_at');
      localStorage.removeItem('mi_beta_2fa_token');

      setSuccess(true);
      // ITEM 4 — preserve the originating Maps destination across this legacy hop.
      // Without it the corridor forgot where the user came from and every new account
      // finished inside /app. withNext validates (it arrived in a user-editable URL).
      setTimeout(() => router.push(
        // TWO things must both hold, and an earlier attempt broke the second:
        //   1. the BASE must not be a legacy surface — it used to be /app/onboarding, so a
        //      signup WITHOUT intent finished in the retired builder;
        //   2. a KNOWN `next` must still be threaded through, so the corridor returns the
        //      user to the exact Maps context they started from (signup-corridor stage 4).
        // postSignupPath picks a safe base; withNext re-attaches the Maps destination.
        withNext(
          postSignupPath({ next: new URLSearchParams(window.location.search).get('next') }),
          new URLSearchParams(window.location.search).get('next'),
        ),
      ), 1000);
    } catch {
      setError('Unable to set password. Please request a new setup link.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-slate-950 to-slate-900 flex items-center justify-center px-6 py-12">
      <div className="w-full max-w-md rounded-2xl border border-surface bg-ground/70 p-8 shadow-2xl">
        <div className="mb-8 text-center">
          <MindyLogo size={56} className="mx-auto mb-5" />
          <h1 className="text-2xl font-bold text-white">Create your Mindy password</h1>
          <p className="mt-2 text-sm text-muted">
            After this, finish your profile so Mindy can tailor your opportunities.
          </p>
        </div>

        {error && (
          <div className="mb-5 rounded-lg border border-red-500/40 bg-red-950/40 px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        )}

        {success ? (
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-4 py-3 text-center text-sm text-emerald-200">
            Password created. Taking you to onboarding...
          </div>
        ) : !hasSetupSession && linkError ? (
          // Never a dead end: two ways in that do not depend on the spent link. Google /
          // Microsoft sign-in involves no emailed link at all, so a mail scanner cannot use it up.
          <div className="space-y-4 text-center" data-testid="setup-link-failed">
            <div role="alert" className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-4 py-3 text-left text-sm text-amber-100">
              {linkError}
            </div>
            <Link
              href="/setup-account"
              className="block w-full rounded-lg bg-emerald-600 px-4 py-3 font-medium text-white transition-colors hover:bg-emerald-500"
            >
              Email me a new sign-in link
            </Link>
            <Link
              href="/app"
              className="block w-full rounded-lg border border-hairline px-4 py-3 text-sm font-medium text-slate-200 transition-colors hover:border-emerald-500"
            >
              Sign in with Google or Microsoft
            </Link>
            <p className="text-xs text-muted">
              Use the newest email we send and click its link soon after it arrives. You can set a
              password later from Forgot password on the sign-in page.
            </p>
          </div>
        ) : !hasSetupSession ? (
          <div className="text-center">
            <div className="mb-6 rounded-lg border border-amber-500/40 bg-amber-950/40 px-4 py-3 text-sm text-amber-100">
              Loading your setup session. If this does not change, request a new setup link.
            </div>
            <Link href="/setup-account" className="font-medium text-emerald-400 hover:text-emerald-300">
              Request new setup link
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Password"
              autoComplete="new-password"
              className="w-full rounded-lg border border-hairline bg-surface px-4 py-3 text-white outline-none transition-colors placeholder:text-faint focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
              disabled={isLoading}
            />
            <input
              type="password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              placeholder="Confirm password"
              autoComplete="new-password"
              className="w-full rounded-lg border border-hairline bg-surface px-4 py-3 text-white outline-none transition-colors placeholder:text-faint focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500"
              disabled={isLoading}
            />
            <button
              type="submit"
              disabled={isLoading}
              className="w-full rounded-lg bg-emerald-600 px-4 py-3 font-medium text-white transition-colors hover:bg-emerald-500 disabled:bg-input disabled:text-muted"
            >
              {isLoading ? 'Creating password...' : 'Create password'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
