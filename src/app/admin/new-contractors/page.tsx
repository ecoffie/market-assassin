'use client';

/**
 * /admin/new-contractors — download businesses that are NEW to SAM.gov as a spreadsheet.
 * Data: GET /api/admin/new-sam-registrants, admin password in the x-admin-password HEADER (never the URL).
 * No emails: SAM's public data has none.
 */
import { useCallback, useEffect, useState } from 'react';

function ymd(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
}

export default function NewContractorsAdmin() {
  const [password, setPassword] = useState('');
  const [pwInput, setPwInput] = useState('');
  const [authed, setAuthed] = useState(false);
  const [authError, setAuthError] = useState('');
  const today = ymd(new Date());
  const [from, setFrom] = useState(ymd(new Date(Date.now() - 6 * 86_400_000)));
  const [to, setTo] = useState(today);
  const [summary, setSummary] = useState<{ message: string; downloadable: boolean } | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stored: string | null = null;
    try { stored = sessionStorage.getItem('adminPassword'); } catch { /* storage blocked */ }
    if (stored) { setPassword(stored); setAuthed(true); }
  }, []);

  const login = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    const r = await fetch('/api/admin/verify-password', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pwInput }),
    });
    const d = await r.json().catch(() => ({}));
    if (d.valid || d.success) {
      try { sessionStorage.setItem('adminPassword', pwInput); } catch { /* storage blocked */ }
      setPassword(pwInput); setAuthed(true);
    } else setAuthError('Invalid admin password');
  };

  const url = useCallback(
    (extra = '') => `/api/admin/new-sam-registrants?from=${from}&to=${to}${extra}`,
    [from, to],
  );
  const signOut = useCallback(() => { setAuthed(false); try { sessionStorage.removeItem('adminPassword'); } catch { /* */ } }, []);

  const preview = useCallback(async () => {
    setBusy(true); setStatus(''); setSummary(null);
    try {
      const r = await fetch(url('&format=json'), { headers: { 'x-admin-password': password } });
      if (r.status === 401) { signOut(); return; }
      const d = await r.json();
      if (!d.success) { setStatus(d.message || 'Could not load the list'); return; }
      setSummary({ message: d.message, downloadable: Boolean(d.data?.coverage?.downloadable) });
    } catch {
      setStatus('Could not load the list');
    } finally { setBusy(false); }
  }, [url, password, signOut]);

  // The password goes in a header, so the download is a fetch + blob, never a link carrying it.
  const download = useCallback(async () => {
    setBusy(true); setStatus('');
    try {
      const r = await fetch(url(), { headers: { 'x-admin-password': password } });
      if (r.status === 401) { signOut(); return; }
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        setStatus(d.message || 'Could not download the list');
        return;
      }
      const href = URL.createObjectURL(await r.blob());
      const a = document.createElement('a');
      a.href = href;
      a.download = `new-sam-registrants-${from}-to-${to}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(href);
    } catch {
      setStatus('Could not download the list');
    } finally { setBusy(false); }
  }, [url, password, from, to, signOut]);

  useEffect(() => { if (authed) void preview(); }, [authed, preview]);

  const box: React.CSSProperties = { padding: '8px 10px', border: '1px solid #cbd5e1', borderRadius: 8, fontSize: 14 };

  if (!authed) {
    return (
      <main style={{ maxWidth: 360, margin: '80px auto', fontFamily: 'system-ui, sans-serif' }}>
        <form onSubmit={login} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h1 style={{ fontSize: 20, fontWeight: 700 }}>New contractors — admin</h1>
          <input type="password" value={pwInput} onChange={(e) => setPwInput(e.target.value)} placeholder="Admin password" autoFocus style={box} />
          <button type="submit" style={{ ...box, background: '#1B3A6B', color: '#fff', border: 'none', fontWeight: 700, cursor: 'pointer' }}>Enter</button>
          {authError && <p style={{ color: '#b91c1c', fontSize: 13 }}>{authError}</p>}
        </form>
      </main>
    );
  }

  return (
    <main style={{ maxWidth: 720, margin: '40px auto', padding: '0 16px', fontFamily: 'system-ui, sans-serif', color: '#0f172a' }}>
      <h1 style={{ fontSize: 24, fontWeight: 700 }}>New contractors on SAM.gov</h1>
      <p style={{ color: '#475569', fontSize: 14, marginTop: 6 }}>
        Businesses whose first SAM.gov registration falls in the dates below. Grants-only registrants are left out
        (they can&apos;t win contracts). SAM.gov&apos;s public data has no emails, so the spreadsheet has none.
      </p>

      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 20 }}>
        <label style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 4 }}>
          From<input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} style={box} />
        </label>
        <label style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 4 }}>
          To<input type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} style={box} />
        </label>
        <button onClick={preview} disabled={busy} style={{ ...box, background: '#fff', cursor: 'pointer' }}>
          {busy ? 'Counting…' : 'Count'}
        </button>
        <button onClick={download} disabled={busy || !summary?.downloadable} style={{ ...box, background: '#1B3A6B', color: '#fff', border: 'none', fontWeight: 700, cursor: 'pointer', opacity: busy || !summary?.downloadable ? 0.5 : 1 }}>
          Download spreadsheet (CSV)
        </button>
      </div>

      <p style={{ marginTop: 16, fontSize: 15 }}>
        {status
          ? <span style={{ color: '#b91c1c' }}>{status}</span>
          : summary === null
            ? (busy ? 'Counting…' : '')
            : <span style={{ color: summary.downloadable ? '#0f172a' : '#92400e' }}>{summary.message}</span>}
      </p>
      <p style={{ marginTop: 8, fontSize: 12, color: '#64748b' }}>Max 92 days per download.</p>
    </main>
  );
}
