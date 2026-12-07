'use client';

/**
 * Done-for-you test tools: four tabs, each turns a few inputs into a finished document (preview, Copy, .docx).
 * Password gate copied from /admin/competition-health: sessionStorage + /api/admin/verify-password, and the
 * password travels in the x-admin-password header, never the URL.
 */
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { DFY_SET_ASIDE_OPTIONS } from '@/lib/done-for-you/common';

type ToolId = 'bid-list' | 'bid-package' | 'capability-statement' | 'buyers';
interface SelectOption { value: string; label: string }
interface FieldDef { key: string; label: string; placeholder: string; required?: boolean; options?: ReadonlyArray<SelectOption> }
interface ToolDef { id: ToolId; label: string; blurb: string; fields: FieldDef[] }
interface RunResult { model: unknown; html: string; text: string; warnings: string[]; ms: number }

const TOOLS: ToolDef[] = [
  { id: 'bid-list', label: 'Weekly bid list', blurb: 'The top 5 open opportunities to chase, plus contracts coming back.', fields: [
    { key: 'sells', label: 'What you sell', placeholder: 'e.g. janitorial services', required: true },
    { key: 'state', label: 'State (optional)', placeholder: 'e.g. FL' },
    { key: 'setAside', label: 'Set-aside (optional)', placeholder: '', options: DFY_SET_ASIDE_OPTIONS },
  ] },
  { id: 'bid-package', label: 'Bid / no-bid package', blurb: 'Summary, incumbent, requirements checklist and the go/no-go questions for one solicitation.', fields: [
    { key: 'solicitation', label: 'Solicitation number or notice id', placeholder: 'e.g. 36C24826Q0123', required: true },
  ] },
  { id: 'capability-statement', label: 'Capability statement', blurb: 'A one-page capability statement rebuilt from the SAM record and award history.', fields: [
    { key: 'company', label: 'UEI or company name', placeholder: '12-character UEI', required: true },
    { key: 'targetAgency', label: 'Target agency (optional)', placeholder: 'e.g. Department of Veterans Affairs' },
  ] },
  { id: 'buyers', label: 'Buyer target list', blurb: 'The agencies and offices buying what you sell, with spending and contacts where available.', fields: [
    { key: 'sells', label: 'What you sell', placeholder: 'e.g. HVAC maintenance', required: true },
  ] },
];

export default function DoneForYouClient() {
  const [checking, setChecking] = useState(true);
  const [authed, setAuthed] = useState(false);
  const [password, setPassword] = useState('');
  const [pwInput, setPwInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [tab, setTab] = useState<ToolId>('bid-list');
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [results, setResults] = useState<Partial<Record<ToolId, RunResult>>>({});
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const stored = sessionStorage.getItem('adminPassword');
      if (!stored) { if (!cancelled) setChecking(false); return; }
      try {
        const r = await fetch('/api/admin/verify-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: stored }) });
        const d = await r.json();
        if (cancelled) return;
        if (d.valid || d.success) { setAuthed(true); setPassword(stored); }
        else sessionStorage.removeItem('adminPassword');
      } catch { if (!cancelled) sessionStorage.removeItem('adminPassword'); }
      finally { if (!cancelled) setChecking(false); }
    })();
    return () => { cancelled = true; };
  }, []);

  const login = useCallback(async (e: FormEvent) => {
    e.preventDefault(); setAuthError('');
    try {
      const r = await fetch('/api/admin/verify-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pwInput }) });
      const d = await r.json();
      if (d.valid || d.success) { sessionStorage.setItem('adminPassword', pwInput); setPassword(pwInput); setAuthed(true); }
      else setAuthError('Invalid admin password');
    } catch { setAuthError('Could not verify. Try again.'); }
  }, [pwInput]);

  const tool = TOOLS.find((t) => t.id === tab)!;
  const result = results[tab];

  const run = useCallback(async (e: FormEvent) => {
    e.preventDefault(); setError(''); setRunning(true);
    setResults((prev) => ({ ...prev, [tool.id]: undefined }));
    const body: Record<string, string> = {};
    for (const f of tool.fields) body[f.key] = inputs[`${tool.id}.${f.key}`] ?? '';
    try {
      const r = await fetch(`/api/admin/done-for-you/${tool.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-password': password }, body: JSON.stringify(body) });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setResults((prev) => ({ ...prev, [tool.id]: d as RunResult }));
    } catch (err) { setError(err instanceof Error ? err.message : 'Request failed'); }
    finally { setRunning(false); }
  }, [tool, inputs, password]);

  const copy = useCallback(async () => {
    if (!result) return;
    try { await navigator.clipboard.writeText(result.text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { setError('Copy failed: the browser blocked clipboard access.'); }
  }, [result]);

  const download = useCallback(async () => {
    if (!result) return;
    setError('');
    try {
      const r = await fetch('/api/admin/done-for-you/docx', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-password': password }, body: JSON.stringify({ model: result.model }) });
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || `HTTP ${r.status}`); }
      const name = /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '')?.[1] || 'mindy-document.docx';
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a'); a.href = url; a.download = name; a.click();
      URL.revokeObjectURL(url);
    } catch (err) { setError(err instanceof Error ? `Download failed: ${err.message}` : 'Download failed'); }
  }, [result, password]);

  if (checking) return <Shell><p className="text-muted">Checking access…</p></Shell>;
  if (!authed) {
    return (
      <Shell>
        <form onSubmit={login} className="max-w-sm space-y-3">
          <input type="password" value={pwInput} onChange={(e) => setPwInput(e.target.value)} placeholder="Admin password" autoFocus
            className="w-full rounded-lg border border-hairline bg-input px-3 py-2 text-ink" />
          <button type="submit" className="rounded-lg bg-accent px-4 py-2 font-semibold text-ink hover:bg-accent-hover">Unlock</button>
          {authError && <p className="text-sm text-crit">{authError}</p>}
        </form>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="mb-4 flex flex-wrap gap-2" role="tablist">
        {TOOLS.map((t) => (
          <button key={t.id} role="tab" aria-selected={t.id === tab} onClick={() => { setTab(t.id); setError(''); }}
            className={`rounded-lg border px-3 py-2 text-sm font-semibold ${t.id === tab ? 'border-accent bg-accent text-ink' : 'border-hairline bg-surface text-ink-soft hover:bg-surface-2'}`}>
            {t.label}
          </button>
        ))}
      </div>

      <form onSubmit={run} className="mb-4 rounded-xl border border-hairline bg-surface p-4">
        <p className="mb-3 text-sm text-muted">{tool.blurb}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          {tool.fields.map((f) => {
            const k = `${tool.id}.${f.key}`;
            const common = { id: k, value: inputs[k] ?? '', className: 'w-full rounded-lg border border-hairline bg-input px-3 py-2 text-ink' };
            return (
              <label key={k} htmlFor={k} className="block text-sm text-ink-soft">
                <span className="mb-1 block">{f.label}</span>
                {f.options
                  ? <select {...common} onChange={(e) => setInputs((p) => ({ ...p, [k]: e.target.value }))}>{f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
                  : <input {...common} required={f.required} placeholder={f.placeholder} onChange={(e) => setInputs((p) => ({ ...p, [k]: e.target.value }))} />}
              </label>
            );
          })}
        </div>
        <button type="submit" disabled={running} className="mt-4 rounded-lg bg-accent px-4 py-2 font-semibold text-ink hover:bg-accent-hover disabled:opacity-60">
          {running ? 'Building your document… (up to a minute or two)' : 'Build document'}
        </button>
      </form>

      {error && <p className="mb-4 rounded-lg border border-crit px-3 py-2 text-sm text-crit">{error}</p>}

      {result && (
        <section>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <button onClick={copy} className="rounded-lg border border-hairline bg-surface px-3 py-1.5 text-sm text-ink hover:bg-surface-2">{copied ? 'Copied' : 'Copy text'}</button>
            <button onClick={download} className="rounded-lg border border-hairline bg-surface px-3 py-1.5 text-sm text-ink hover:bg-surface-2">Download .docx</button>
            <span className="text-xs text-faint">Built in {(result.ms / 1000).toFixed(1)} s</span>
          </div>
          {result.warnings.length > 0 && (
            <details className="mb-2 rounded-lg border border-warn px-3 py-2 text-sm text-ink-soft">
              <summary className="cursor-pointer text-warn">Operator notes ({result.warnings.length}), not part of the document</summary>
              <ul className="mt-2 list-disc pl-5">{result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
            </details>
          )}
          <iframe title="Document preview" srcDoc={result.html} sandbox="" className="h-[80vh] w-full rounded-xl border border-hairline bg-ink" />
        </section>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-screen bg-ground px-4 py-6 text-ink sm:px-8">
      <header className="mb-5">
        <h1 className="text-2xl font-bold">Done-for-you tools</h1>
        <p className="text-sm text-muted">Internal testing only. Type a few things, get a finished document. Every fact comes from Mindy&apos;s tools; missing data reads &ldquo;Not available&rdquo;.</p>
      </header>
      {children}
    </main>
  );
}
