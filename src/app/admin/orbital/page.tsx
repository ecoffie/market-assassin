'use client';
/**
 * /admin/orbital: Mindy Orbital, the live mission-control view of agents, PRs and production (admin only).
 *
 * Auth is the same as other /admin pages: the page renders nothing but the sign-in form until
 * GET /api/admin/orbital/state accepts the admin credential (verifyAdminAuth: session, 2FA, or the shared password,
 * sent in a header, never the URL). The password lives only in this tab's memory. The 3D scene (three.js) loads
 * lazily after sign-in, so it never touches any other page's bundle.
 */
import { FormEvent, useEffect, useRef, useState } from 'react';
import { ownerApprove } from './owner-approve';

type Fetcher = () => Promise<unknown>;

function makeFetcher(password: string): Fetcher {
  return async () => {
    const r = await fetch('/api/admin/orbital/state', { headers: { 'x-admin-password': password }, cache: 'no-store' });
    if (!r.ok) throw { status: r.status };
    return r.json();
  };
}

export default function OrbitalPage() {
  const [pwInput, setPwInput] = useState('');
  const [fetcher, setFetcher] = useState<Fetcher | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  async function signIn(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const f = makeFetcher(pwInput);
    try {
      await f();
      setFetcher(() => f);
    } catch (err) {
      const status = (err as { status?: number }).status;
      setError(status === 401 ? 'Not authorized.' : status === 429 ? 'Too many attempts. Wait a minute.' : 'The state route did not answer.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!fetcher || !rootRef.current) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    import('./orbital-scene.js').then(async (m) => {
      if (cancelled || !rootRef.current) return;
      stop = await m.mountOrbital(rootRef.current, fetcher, { approve: ownerApprove });
      if (cancelled && stop) stop();
    });
    return () => { cancelled = true; if (stop) stop(); };
  }, [fetcher]);

  if (!fetcher) {
    return (
      <main className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <form onSubmit={signIn} className="w-full max-w-sm space-y-3 rounded-xl border border-slate-800 bg-slate-900 p-6">
          <h1 className="text-lg font-semibold">Mindy Orbital</h1>
          <p className="text-sm text-slate-400">Admin only.</p>
          <input type="password" value={pwInput} onChange={(e) => setPwInput(e.target.value)} placeholder="Admin password" autoFocus
                 className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm" />
          {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
          <button type="submit" disabled={busy || !pwInput} className="w-full rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold disabled:opacity-50">
            {busy ? 'Checking…' : 'Open Orbital'}
          </button>
        </form>
      </main>
    );
  }
  return <div id="orbital-root" ref={rootRef} />;
}
