'use client';

import { useEffect, useState } from 'react';
import { getSupabase } from '@/lib/supabase/client';

/**
 * Exchanges the emailed one-time token hash for a session on THIS preview's origin, then opens /app, whose bootstrap
 * turns the session into a Mindy session as it does after any sign-in. The token leaves the address bar first.
 */
/** Returns why sign-in did not finish, or null once the session is set. */
async function finishSignIn(): Promise<string | null> {
  const params = new URLSearchParams(window.location.search);
  const tokenHash = params.get('token_hash');
  const type = params.get('type');
  window.history.replaceState(null, '', window.location.pathname);
  if (!tokenHash || type !== 'magiclink') return 'This sign-in link is incomplete. Request a new one from the sign-in page.';
  const supabase = getSupabase();
  if (!supabase) return 'Sign-in is not configured on this preview.';
  try {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'magiclink' });
    return error ? 'This sign-in link has expired or was already used. Request a new one from the sign-in page.' : null;
  } catch {
    return 'Sign-in could not be reached. Try the link again in a minute.';
  }
}

export default function PreviewLinkClient() {
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void finishSignIn().then((message) => {
      if (message) setError(message);
      else window.location.replace('/app');
    });
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 480, margin: '80px auto', padding: 24, textAlign: 'center' }}>
      {error ? (
        <>
          <p>{error}</p>
          <p><a href="/app">Go to sign in</a></p>
        </>
      ) : (
        <p>Signing you in…</p>
      )}
    </main>
  );
}
