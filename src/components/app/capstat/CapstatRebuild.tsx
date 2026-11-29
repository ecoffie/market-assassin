'use client';

/**
 * Capability Statement Rebuild v1 (PR3): the form and the in-app Rebuild notes card.
 * POSTs /api/app/recipes/capability-statement-rebuild; the statement itself is saved to My Documents (one page);
 * the notes stay here, with a separate "Download rebuild notes" file. Nothing is saved until the customer clicks
 * Rebuild, and a failed run says what happened and that nothing was saved (the route's own note).
 */
import { useState } from 'react';
import { Loader2, FileText } from 'lucide-react';
import { authedFetch } from '../authHeaders';
import type { RebuildNotes } from '@/lib/capstat-rebuild/compose';
import { dropReasonText, notesFileName, rebuildNotesMarkdown } from '@/lib/capstat-rebuild/notes-file';

type Result = { title: string; notes: RebuildNotes };

export function CapstatRebuild({ email, documentId, documentName, defaultUei, onSaved, onClose }: {
  email: string;
  documentId?: string | null;
  documentName?: string | null;
  defaultUei?: string | null;
  onSaved?: () => void;
  onClose?: () => void;
}) {
  const [uei, setUei] = useState((defaultUei || '').toUpperCase());
  const [agency, setAgency] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const ueiOk = /^[A-Z0-9]{12}$/.test(uei.trim());

  const run = async () => {
    setBusy(true); setError(null);
    try {
      const res = await authedFetch('/api/app/recipes/capability-statement-rebuild', email, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, uei: uei.trim(), ...(agency.trim() ? { target_agency: agency.trim() } : {}), ...(documentId ? { document_id: documentId } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setError(typeof data?.note === 'string' ? data.note : typeof data?.error === 'string' && res.status === 429 ? data.error : 'The statement could not be rebuilt. Nothing was saved.');
        return;
      }
      setResult({ title: String(data.title || 'Capability Statement'), notes: data.notes as RebuildNotes });
      onSaved?.();
    } catch {
      setError('The statement could not be rebuilt. Nothing was saved.');
    } finally {
      setBusy(false);
    }
  };

  const downloadNotes = () => {
    if (!result) return;
    const blob = new Blob([rebuildNotesMarkdown(result.title, result.notes)], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = notesFileName(result.title);
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (result) {
    const n = result.notes;
    return (
      <div className="rounded-lg border border-emerald-700/40 bg-ground/60 p-4 text-sm text-ink-soft" data-testid="capstat-notes">
        <p className="text-white"><FileText className="mr-1 inline h-4 w-4" />Saved to My Documents: {result.title}</p>
        {n.history && <p className="mt-2 text-amber-300" data-testid="capstat-history">{n.history}.</p>}
        {!n.tailored && <p className="mt-1 text-faint">No target agency was given, so this is not tailored to a buyer.</p>}
        <h3 className="mt-3 font-medium text-white">What Mindy wrote ({n.kept.length})</h3>
        <ul className="mt-1 list-disc pl-5" data-testid="capstat-kept">{n.kept.map((k, i) => <li key={i}>{k.text}</li>)}</ul>
        <h3 className="mt-3 font-medium text-white">Removed ({n.dropped.length})</h3>
        {n.dropped.length === 0
          ? <p className="text-faint">Nothing was removed.</p>
          : <ul className="mt-1 list-disc pl-5" data-testid="capstat-dropped">{n.dropped.map((d, i) => <li key={i}>&ldquo;{d.text}&rdquo;: {dropReasonText(d.reason)}.</li>)}</ul>}
        <h3 className="mt-3 font-medium text-white">What this will not do</h3>
        <ul className="mt-1 list-disc pl-5 text-faint">{n.wontDo.map((w, i) => <li key={i}>{w}</li>)}</ul>
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={downloadNotes} className="rounded border border-hairline px-3 py-1.5 text-xs hover:bg-surface" data-testid="capstat-download-notes">Download rebuild notes</button>
          {onClose && <button type="button" onClick={onClose} className="rounded px-3 py-1.5 text-xs text-faint hover:text-white">Close</button>}
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-hairline bg-ground/60 p-4 text-sm" data-testid="capstat-form">
      <p className="text-white">Rebuild {documentName ? <>&ldquo;{documentName}&rdquo;</> : 'a capability statement'} from SAM and award records</p>
      <p className="mt-1 text-xs text-faint">Every line on the new statement traces to a SAM record, an award record{documentId ? ' or your uploaded statement' : ''}. It saves to My Documents as one page.</p>
      <label className="mt-3 block text-xs text-ink-soft">UEI
        <input value={uei} onChange={(e) => setUei(e.target.value.toUpperCase())} maxLength={12} placeholder="12-character SAM UEI" className="mt-1 block w-full rounded border border-hairline bg-input px-2 py-1.5 text-white" data-testid="capstat-uei" />
      </label>
      <label className="mt-2 block text-xs text-ink-soft">Target agency (optional)
        <input value={agency} onChange={(e) => setAgency(e.target.value)} maxLength={120} placeholder="e.g. Department of Veterans Affairs" className="mt-1 block w-full rounded border border-hairline bg-input px-2 py-1.5 text-white" data-testid="capstat-agency" />
      </label>
      {error && <p role="alert" className="mt-2 text-xs text-rose-400" data-testid="capstat-error">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={() => void run()} disabled={!ueiOk || busy} className="rounded bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:opacity-50" data-testid="capstat-run">
          {busy ? <><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />Rebuilding…</> : 'Rebuild'}
        </button>
        {onClose && <button type="button" onClick={onClose} className="rounded px-3 py-1.5 text-xs text-faint hover:text-white">Cancel</button>}
      </div>
    </div>
  );
}
