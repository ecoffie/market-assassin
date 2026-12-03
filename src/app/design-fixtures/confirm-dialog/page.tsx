'use client';

/**
 * Design fixture for the in-app ConfirmDialog / noticeDialog (noindex; 404 in production via ../layout.tsx).
 * Opens each dialog type so screenshots and keyboard checks can be taken without a signed-in session.
 */
import { useEffect, useState } from 'react';
import { confirmDialog, noticeDialog } from '@/components/app/ConfirmDialog';

export default function ConfirmDialogFixture() {
  const [last, setLast] = useState('');
  useEffect(() => {
    const kind = new URLSearchParams(window.location.search).get('open');
    if (kind === 'danger') void confirmDialog({ title: 'Archive this capability?', message: 'You can restore it from Archived later.', confirmLabel: 'Archive', cancelLabel: 'Keep it', danger: true }).then((ok) => setLast(String(ok)));
    if (kind === 'confirm') void confirmDialog({ title: 'Replace this section with a new draft from Mindy?', confirmLabel: 'Replace' }).then((ok) => setLast(String(ok)));
    if (kind === 'notice') void noticeDialog({ title: 'Couldn’t save to your Vault', message: 'The connection dropped before the save finished. Nothing was lost; try again.' }).then(() => setLast('ok'));
  }, []);
  return (
    <main className="min-h-screen bg-ground-deep p-8 text-ink">
      <h1 className="text-lg font-semibold">ConfirmDialog fixture</h1>
      <p className="mt-2 text-sm text-ink-soft">Open with ?open=danger, ?open=confirm or ?open=notice.</p>
      <div className="mt-4 flex gap-2">
        <button className="rounded-lg border border-hairline px-3 py-2 text-sm" onClick={() => void confirmDialog({ title: 'Remove this partner?', confirmLabel: 'Remove', cancelLabel: 'Keep it', danger: true }).then((ok) => setLast(String(ok)))}>Remove partner</button>
        <button className="rounded-lg border border-hairline px-3 py-2 text-sm" onClick={() => void noticeDialog({ title: 'Upload failed', message: 'The file is larger than 25 MB.' }).then(() => setLast('ok'))}>Show notice</button>
      </div>
      <p className="mt-4 text-sm text-muted" data-testid="last">Last result: {last || '—'}</p>
    </main>
  );
}
