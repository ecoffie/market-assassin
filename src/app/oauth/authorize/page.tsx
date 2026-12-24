'use client';

/**
 * /oauth/authorize — the consent screen an MCP client (Claude Desktop, Cursor)
 * opens in the browser during the keyless connect flow.
 *
 * Identity is the user's EXISTING Mindy session, resolved SERVER-SIDE via
 * /api/mcp/session — the same source of truth the /mcp console uses. If signed in
 * → one-click Allow. If not → we point them at /app to sign in (new tab) and poll
 * for the session to appear, then show consent. Allow → POST the approve API →
 * follow the returned redirect back to the client with ?code=…&state=…. Deny →
 * redirect with error=access_denied.
 *
 * DO NOT gate this page on `localStorage.mi_beta_email` again. It used to, and it
 * silently broke the entire connect flow: that key is written only by the /app
 * surfaces, so a user signed in via /mcp/* had a valid MI token and no key — this
 * page showed a sign-in step and POLLED FOREVER for a value that would never
 * appear, while /api/mcp/session would have identified them instantly. Observed
 * live 2026-07-17: three /oauth/authorize hits, zero /approve, zero /token.
 *
 * That endpoint's own docstring already says why the key is untrustworthy: "The
 * console must NOT trust the client-supplied `mi_beta_email` (a plaintext
 * localStorage value that goes stale on account switch and made the dashboard
 * show the WRONG account's zero balance)." The console was fixed; this page was
 * left behind — the same "one fix = every surface" miss.
 */
import { useCallback, useEffect, useState } from 'react';
import { getMIApiHeaders } from '@/components/app/authHeaders';
import { getSupabase } from '@/lib/supabase/client';
import { clearStoredSupabaseSession } from '@/lib/supabase/stored-session';
import { isChatgptResource } from '@/lib/mcp/oauth/resources';

/**
 * Who am I, per the server. Returns the email the MI token's signature PROVES,
 * or null. Never trusts a client-claimed value.
 */
async function resolveSessionEmail(): Promise<string | null> {
  try {
    const res = await fetch('/api/mcp/session', { headers: getMIApiHeaders() });
    const j = (await res.json().catch(() => null)) as { email?: string } | null;
    return res.ok && j?.email ? j.email : null;
  } catch {
    return null;
  }
}

interface AuthzParams {
  client_id: string;
  redirect_uri: string;
  response_type: string;
  code_challenge: string;
  code_challenge_method: string;
  scope: string;
  state: string;
  resource: string;
}

function readParams(): AuthzParams {
  const q = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  return {
    client_id: q.get('client_id') || '',
    redirect_uri: q.get('redirect_uri') || '',
    response_type: q.get('response_type') || 'code',
    code_challenge: q.get('code_challenge') || '',
    code_challenge_method: q.get('code_challenge_method') || 'S256',
    scope: q.get('scope') || 'mcp',
    state: q.get('state') || '',
    resource: q.get('resource') || '',
  };
}

export default function AuthorizePage() {
  const [stage, setStage] = useState<'loading' | 'signin' | 'consent' | 'working' | 'error'>('loading');
  const [email, setEmail] = useState<string | null>(null);
  const [params, setParams] = useState<AuthzParams | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const p = readParams();
    setParams(p);
    if (!p.client_id || !p.redirect_uri || !p.code_challenge) {
      setError('This authorization link is missing required parameters.');
      setStage('error');
      return;
    }
    void (async () => {
      const e = await resolveSessionEmail();
      if (e) {
        setEmail(e);
        setStage('consent');
      } else {
        setStage('signin');
      }
    })();
  }, []);

  // While on the sign-in step, poll for the session appearing in another tab.
  // Polls the SERVER, not localStorage: signing in elsewhere writes the MI token,
  // and this is what proves it. 2s so a slow tab doesn't stack requests.
  useEffect(() => {
    if (stage !== 'signin') return;
    let cancelled = false;
    const id = setInterval(() => {
      void (async () => {
        const e = await resolveSessionEmail();
        if (e && !cancelled) {
          setEmail(e);
          setStage('consent');
        }
      })();
    }, 2000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [stage]);

  const switchAccount = useCallback(async () => {
    // Keep this tab and its original OAuth parameters intact. The existing
    // sign-in flow opens another tab and resolves the new identity server-side.
    setStage('loading');
    setEmail(null);
    setError(null);
    try {
      const supabase = getSupabase();
      let signOutError: Error | null = null;
      if (supabase) {
        try {
          const { error } = await supabase.auth.signOut({ scope: 'local' });
          if (error) signOutError = error;
        } catch (err) {
          signOutError = err instanceof Error ? err : new Error('signOut failed');
        } finally {
          // Always clear Mindy's stored Supabase session locally so a refresh outage
          // cannot leave the previous account signed in on this device (#3082 / #3059).
          clearStoredSupabaseSession();
        }
      }
      for (const key of [
        'mi_beta_email',
        'mi_beta_authenticated_at',
        'mi_beta_2fa_verified_at',
        'mi_beta_auth_token',
        'mi_beta_2fa_token',
      ]) {
        localStorage.removeItem(key);
      }
      if (signOutError) throw signOutError;
      setStage('signin');
    } catch {
      // Never resume consent with a stale identity after a failed sign-out.
      setError('Could not sign out. Reload this page and try switching accounts again.');
      setStage('error');
    }
  }, []);

  const deny = useCallback(() => {
    if (!params) return;
    const url = new URL(params.redirect_uri);
    url.searchParams.set('error', 'access_denied');
    if (params.state) url.searchParams.set('state', params.state);
    window.location.href = url.toString();
  }, [params]);

  const allow = useCallback(async () => {
    if (!params || !email) return;
    setStage('working');
    try {
      const res = await fetch('/api/oauth/authorize/approve', {
        method: 'POST',
        headers: getMIApiHeaders(email, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ email, ...params }),
      });
      const j = await res.json().catch(() => null);
      if (res.ok && j?.redirect) {
        window.location.href = j.redirect;
      } else {
        setError(j?.error_description || j?.error || 'Could not complete authorization.');
        setStage('error');
      }
    } catch {
      setError('Network error completing authorization.');
      setStage('error');
    }
  }, [params, email]);

  return (
    <main className="grid min-h-dvh place-items-center bg-ground px-6 text-slate-100">
      <div className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-white/[0.02] p-6 text-center">
        <div className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-indigo-500 to-emerald-400 text-lg font-bold text-white">M</div>

        {stage === 'loading' && <p className="text-sm text-slate-400">Loading…</p>}

        {stage === 'signin' && (
          <>
            <h1 className="text-xl font-semibold">
              {isChatgptResource(params?.resource) ? 'Sign in to Mindy' : 'Sign in or create an account'}
            </h1>
            <p className="mt-2 text-sm text-slate-400">
              Connect{params?.client_id ? ' this app' : ''} to your Mindy account. This tab continues automatically once you&apos;re signed in.
            </p>
            {/* ChatGPT connects show no trial or pricing pitch: OpenAI's plugin guidelines bar displaying
                subscription plans or starting new subscriptions. Same rule as the consent copy below. */}
            {isChatgptResource(params?.resource) ? (
              <a
                href="/app"
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 inline-flex w-full items-center justify-center rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-400"
              >
                Sign in to Mindy ↗
              </a>
            ) : (
              <>
                {/* No free plan for new users (Nov 2026): a brand-new visitor starts the 14-day trial
                    on /pricing (Pro or Team, card required, no charge for 14 days), then comes back
                    here to connect. The old "creating an account is free — N credits" promise is gone. */}
                <p className="mt-3 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.07] px-3 py-2.5 text-[13px] text-emerald-200">
                  New here? Start a <strong className="font-semibold">14-day free trial</strong> of Pro or Team, then come back to connect.
                </p>
                <a
                  href="/pricing"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-4 inline-flex w-full items-center justify-center rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-400"
                >
                  Start for free ↗
                </a>
                <a
                  href="/app"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2.5 inline-flex w-full items-center justify-center rounded-xl border border-white/[0.12] px-4 py-2.5 text-sm font-medium text-slate-300 hover:bg-white/[0.04]"
                >
                  I already have an account ↗
                </a>
              </>
            )}
            {/* Password recovery reachable right from the MCP connect flow (was missing) — a user
                connecting an agent who forgot/never set a password can recover here too. */}
            <a
              href="/app/forgot-password"
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 inline-block text-[12px] font-medium text-slate-400 hover:text-slate-200"
            >
              Forgot password?
            </a>
            <p className="mt-3 text-[12px] text-slate-500">Waiting for sign-in…</p>
            {/* The sign-in is detected in THIS browser only. An emailed sign-in link opened in another
                browser or app (a phone mail app, a different default browser) signs in THERE, and this
                tab keeps waiting — the Mindy Day "only the password worked" report. */}
            <p className="mt-2 text-[12px] text-slate-500">
              Using an emailed sign-in link? Open it in this same browser, or sign in with your password instead.
            </p>
          </>
        )}

        {stage === 'consent' && (
          <>
            <h1 className="text-xl font-semibold">Connect to Mindy?</h1>
            {isChatgptResource(params?.resource) ? (
              <p className="mt-2 text-sm text-slate-400">
                Allow ChatGPT to connect to your Mindy account? It can search federal opportunities, awards, contractors,
                grants, agencies and events, and <strong className="text-slate-300">use your existing credits</strong> on your behalf.
              </p>
            ) : (
              <p className="mt-2 text-sm text-slate-400">
                Allow this app to connect to your Mindy account? It can search SAM, pull award history, contacts &amp; pricing, and{' '}
                <strong className="text-slate-300">spend your credits</strong> on your behalf.
              </p>
            )}
            <p className="mt-3 text-[12px] text-slate-500">Signed in as <span className="text-slate-300">{email}</span></p>
            <button
              type="button"
              onClick={switchAccount}
              className="mt-2 text-sm font-medium text-emerald-300 underline underline-offset-4 hover:text-emerald-200"
            >
              Not you? Use a different account
            </button>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button onClick={deny} className="rounded-xl border border-white/[0.12] px-4 py-2.5 text-sm font-medium text-slate-300 hover:bg-white/[0.04]">Deny</button>
              <button onClick={allow} className="rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-400">Allow</button>
            </div>
          </>
        )}

        {stage === 'working' && <p className="text-sm text-slate-400">Connecting…</p>}

        {stage === 'error' && (
          <>
            <h1 className="text-lg font-semibold text-rose-300">Authorization failed</h1>
            <p className="mt-2 text-sm text-slate-400">{error}</p>
          </>
        )}
      </div>
    </main>
  );
}
