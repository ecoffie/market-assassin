'use client';

/**
 * Client Package v1 (PR3): the Coach Mode entry point. Shown only while a coach is acting for a client (the active
 * workspace), so every file lands in THAT client's My Documents; the server refuses outside client scope anyway.
 * Nothing runs until the coach clicks Build. The result lists every section: built (with its version) or not built
 * (with the reason). No alerts are created here (a later, separately confirmed step routed to the coach).
 */
import { useState } from 'react';
import { Loader2, Package } from 'lucide-react';
import { authedFetch } from '../authHeaders';

const REFUSALS = new Set([400, 401, 404, 409, 429]);
const UNCONFIRMED = 'We couldn\u2019t confirm the result. Check this client\u2019s My Documents before building again.';

interface Row { recipe: string; name: string; status: 'built' | 'not_built'; reason?: string | null; version?: number | null }

export function ClientPackageBuilder({ email, clientName, defaultUei, onSaved, onClose }: {
  email: string;
  clientName: string;
  defaultUei?: string | null;
  onSaved?: () => void;
  onClose?: () => void;
}) {
  const [uei, setUei] = useState((defaultUei || '').toUpperCase());
  const [agency, setAgency] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [indexSaved, setIndexSaved] = useState(true);
  const ueiOk = /^[A-Z0-9]{12}$/.test(uei.trim());

  const build = async () => {
    setBusy(true); setError(null);
    try {
      const res = await authedFetch('/api/app/client-package', email, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, uei: uei.trim(), ...(agency.trim() ? { target_agency: agency.trim() } : {}) }),
      });
      const data = await res.json().catch(() => null);
      // A refusal (400/401/404/409/429) happens before anything runs: nothing was saved, and the route says why.
      if (data && !data.success && REFUSALS.has(res.status)) {
        setError(typeof data.note === 'string' ? data.note : typeof data.error === 'string' && res.status === 429 ? data.error : 'The package could not be built. Nothing was saved.');
        return;
      }
      // Any other failure may come after sections were already saved (they are saved as they finish).
      if (!res.ok || !data?.success) { setError(UNCONFIRMED); return; }
      setRows(Array.isArray(data.rows) ? data.rows : []);
      setIndexSaved(!!data.index && !data.indexError);
      onSaved?.();
    } catch {
      setError(UNCONFIRMED);
    } finally {
      setBusy(false);
    }
  };

  if (rows) {
    const built = rows.filter((r) => r.status === 'built').length;
    return (
      <div className="rounded-lg border border-emerald-700/40 bg-ground/60 p-4 text-sm text-ink-soft" data-testid="client-package-result">
        <p className="text-white"><Package className="mr-1 inline h-4 w-4" />{clientName}: {built} of {rows.length} sections built and saved to this client&rsquo;s My Documents.</p>
        {!indexSaved && (
          <p role="alert" className="mt-1 text-amber-300" data-testid="client-package-index-error">The package index could not be saved, so the sections below are in My Documents without their index. Build again later to add it.</p>
        )}
        <ul className="mt-2 space-y-1" data-testid="client-package-rows">
          {rows.map((r) => (
            <li key={r.recipe}>
              <span className="text-white">{r.name}</span>{' '}
              {r.status === 'built'
                ? <span className="text-emerald-300">built{r.version ? ` (version ${r.version})` : ''}</span>
                : <span className="text-faint">not built: {r.reason}</span>}
            </li>
          ))}
        </ul>
        {onClose && <button type="button" onClick={onClose} className="mt-3 rounded px-3 py-1.5 text-xs text-faint hover:text-white">Close</button>}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-hairline bg-ground/60 p-4 text-sm" data-testid="client-package-form">
      <p className="text-white">Build a client package for {clientName}</p>
      <p className="mt-1 text-xs text-faint">Each section is built from SAM and award records and saved to this client&rsquo;s My Documents as a new version. Sections that can&rsquo;t be built yet say why.</p>
      <label className="mt-3 block text-xs text-ink-soft">Client UEI
        <input value={uei} onChange={(e) => setUei(e.target.value.toUpperCase())} maxLength={12} placeholder="12-character SAM UEI" className="mt-1 block w-full rounded border border-hairline bg-input px-2 py-1.5 text-white" data-testid="client-package-uei" />
      </label>
      <label className="mt-2 block text-xs text-ink-soft">Target agency (optional)
        <input value={agency} onChange={(e) => setAgency(e.target.value)} maxLength={120} placeholder="e.g. Department of Veterans Affairs" className="mt-1 block w-full rounded border border-hairline bg-input px-2 py-1.5 text-white" data-testid="client-package-agency" />
      </label>
      {error && <p role="alert" className="mt-2 text-xs text-rose-400" data-testid="client-package-error">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={() => void build()} disabled={!ueiOk || busy} className="rounded bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:opacity-50" data-testid="client-package-build">
          {busy ? <><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />Building…</> : 'Build package'}
        </button>
        {onClose && <button type="button" onClick={onClose} className="rounded px-3 py-1.5 text-xs text-faint hover:text-white">Cancel</button>}
      </div>
    </div>
  );
}
