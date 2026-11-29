'use client';

/**
 * Phase C: the one-line confirm under an Ask Mindy answer that adds, removes, moves or saves one of the customer's
 * records. Nothing changes until the click; the card then runs the same route the page button uses
 * (src/lib/app/record-writes.ts) and shows that route's own result line.
 */
import { useCallback, useState } from 'react';
import { Check, Loader2, ListPlus } from 'lucide-react';
import { authedFetch } from '../authHeaders';
import { announceRecordsChanged, executeRecordAction, RECORD_BUTTON, recordConfirmLine, type RecordAction } from '@/lib/app/record-writes';

type Phase = { k: 'ready' } | { k: 'dismissed' } | { k: 'working' } | { k: 'done'; message: string } | { k: 'failed'; message: string };

export function RecordActionCard({ action, email }: { action: RecordAction; email: string }) {
  const [phase, setPhase] = useState<Phase>({ k: 'ready' });
  const run = useCallback(async () => {
    setPhase({ k: 'working' });
    const r = await executeRecordAction(authedFetch, email, action);
    if (r.ok) {
      announceRecordsChanged(action.name);
      setPhase({ k: 'done', message: r.message });
    } else {
      setPhase({ k: 'failed', message: r.message });
    }
  }, [action, email]);

  const box = 'mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-hairline bg-surface/60 px-3 py-2 text-[12.5px] text-ink-soft';
  if (phase.k === 'done') {
    return <div className={box} data-testid="record-action" data-state="done"><Check className="h-3.5 w-3.5 text-emerald-300" /> {phase.message}</div>;
  }
  if (phase.k === 'dismissed') {
    return <div className={box} data-testid="record-action" data-state="dismissed">Not changed.</div>;
  }
  return (
    <div className={box} data-testid="record-action" data-state={phase.k} data-action={action.name}>
      <ListPlus className="h-3.5 w-3.5" strokeWidth={2} />
      <span data-testid="record-action-line">{recordConfirmLine(action)}</span>
      <button
        type="button"
        disabled={phase.k === 'working'}
        onClick={() => void run()}
        className="min-h-[40px] rounded-md border border-purple-500/40 bg-purple-500/10 px-3 py-1 font-medium text-purple-200 hover:bg-purple-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-300/80 disabled:opacity-60"
        data-testid="record-action-confirm"
      >
        {phase.k === 'working' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : RECORD_BUTTON[action.name]}
      </button>
      {phase.k === 'ready' && (
        <button type="button" className="min-h-[40px] px-1 text-faint underline hover:text-white" onClick={() => setPhase({ k: 'dismissed' })} data-testid="record-action-dismiss">
          Not now
        </button>
      )}
      {phase.k === 'failed' && <span className="basis-full text-amber-300" role="alert" data-testid="record-action-error">{phase.message}</span>}
    </div>
  );
}
