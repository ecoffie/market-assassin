'use client';

/**
 * "Use a file from My Documents" in the Ask Mindy composer (Eric, 2026-11-28: he could not find his documents inside
 * Ask Mindy). Lists the acting scope's Vault documents from the existing list route (GET /api/app/vault, the same
 * call the Vault panel makes, workspace-aware). A pick is a removable chip; the ids ride with each question as
 * `vaultDocuments`, and the server reads those rows for the acting-scope owner (src/lib/vault/chat-store.ts
 * loadVaultDocumentTextsByIds). No new storage, no upload. Nothing is fetched until the customer opens the list.
 */
import { useCallback, useState } from 'react';
import { FolderOpen, Loader2, X } from 'lucide-react';
import { authedFetch } from '../authHeaders';

export interface PickedVaultDoc {
  id: string;
  name: string;
}

interface VaultDocRow { id: string; original_filename: string; doc_class?: string | null; version?: number | null; created_at?: string; parse_status?: string | null }

export const MAX_PICKED_DOCS = 5;
const KIND_LABEL: Record<string, string> = { company: 'Your file', reference: 'Attached in chat', generated: 'Made by Mindy' };

export function MyDocumentsPicker({ email, picked, onChange, disabled }: {
  email: string;
  picked: PickedVaultDoc[];
  onChange: (next: PickedVaultDoc[]) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [docs, setDocs] = useState<VaultDocRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await authedFetch(`/api/app/vault?email=${encodeURIComponent(email)}`, email);
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !Array.isArray(j.documents)) { setError('Your documents could not be loaded. Please try again.'); setDocs(null); return; }
      setDocs((j.documents as VaultDocRow[]).filter((d) => d && d.id && d.original_filename));
    } catch {
      setError('Your documents could not be loaded. Please try again.');
    } finally { setLoading(false); }
  }, [email]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && docs === null && !loading) void load();
  };

  const pick = (d: VaultDocRow) => {
    setOpen(false);
    if (picked.some((p) => p.id === d.id)) return;
    onChange([...picked, { id: d.id, name: d.original_filename }].slice(-MAX_PICKED_DOCS));
  };

  return (
    <div className="mb-2 text-[12.5px]" data-testid="my-documents-picker">
      {picked.length > 0 && (
        <div className="mb-1.5 flex flex-wrap gap-1.5">
          {picked.map((p) => (
            <span key={p.id} className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-ground px-2 py-1 text-white" data-testid="my-documents-chip">
              <FolderOpen className="h-3.5 w-3.5 text-faint" />
              <span className="max-w-[220px] truncate" title={p.name}>{p.name}</span>
              <button type="button" aria-label={`Remove ${p.name}`} className="text-faint hover:text-white" onClick={() => onChange(picked.filter((x) => x.id !== p.id))}>
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="relative inline-block">
        <button
          type="button"
          disabled={disabled}
          onClick={toggle}
          aria-expanded={open}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-faint hover:text-white disabled:opacity-50"
          data-testid="my-documents-open"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderOpen className="h-3.5 w-3.5" />}
          Use a file from My Documents
        </button>
        {open && (
          <div className="absolute bottom-full left-0 z-20 mb-1 max-h-72 w-80 overflow-y-auto rounded-lg border border-hairline bg-surface p-1 shadow-lg" role="menu" data-testid="my-documents-menu">
            {loading && <div className="px-2 py-1.5 text-faint">Loading your documents…</div>}
            {!loading && docs && docs.length === 0 && (
              <div className="px-2 py-1.5 text-faint">No documents yet. Upload one with Attach file, or in My Documents.</div>
            )}
            {!loading && docs?.map((d) => (
              <button
                key={d.id}
                type="button"
                role="menuitem"
                onClick={() => pick(d)}
                className="block w-full rounded px-2 py-1.5 text-left text-white hover:bg-white/5"
                data-testid="my-documents-item"
              >
                <span className="block truncate">{d.original_filename}</span>
                <span className="block text-[11px] text-faint">
                  {KIND_LABEL[d.doc_class || 'company'] || 'Your file'}{d.version && d.version > 1 ? ` · version ${d.version}` : ''}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
      {error && <p className="mt-1 text-faint" role="status">{error}</p>}
    </div>
  );
}
