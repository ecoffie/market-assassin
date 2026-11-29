'use client';

/**
 * Inline, dismissible UEI prompt (never a modal). Shown at the first moment a UEI pays off: after the first Market
 * Map and on a pursuit's outcome. Rules (when to show, dismissal memory, format) live in src/lib/identity/uei-prompt.ts.
 *
 * Flow: type UEI → format check → confirm against the SAM entity mirror (/api/app/uei-check, cache first) → the
 * customer sees the legal name and confirms → saved through the Vault write path (PUT /api/app/vault/identity).
 * Nothing is saved without that confirmation, except when SAM cannot be checked at all, where the customer may
 * choose to save it unconfirmed (the Vault shows it as self-entered either way).
 */
import { useEffect, useId, useState } from 'react';
import { authedFetch } from '../authHeaders';
import {
  EMPTY_MEMORY, memoryKey, normalizeUei, parseMemory, recordDismissal, shouldShowUeiPrompt, ueiFormatError,
  type UeiPromptMemory,
} from '@/lib/identity/uei-prompt';

type Phase =
  | { kind: 'enter'; error?: string }
  | { kind: 'checking' }
  | { kind: 'confirm'; uei: string; legalName: string | null; asOf: string | null }
  | { kind: 'unavailable'; uei: string }
  | { kind: 'saving'; uei: string; from: 'confirm' | 'unavailable'; legalName: string | null }
  | { kind: 'saved' };

function readMemory(email: string): UeiPromptMemory {
  try { return parseMemory(window.localStorage.getItem(memoryKey(email))); } catch { return EMPTY_MEMORY; }
}
function writeMemory(email: string, m: UeiPromptMemory) {
  try { window.localStorage.setItem(memoryKey(email), JSON.stringify(m)); } catch { /* private mode: ask again next time */ }
}

export interface UeiPromptProps {
  email: string;
  /** Where it renders; changes only the "why" line. */
  context: 'market-map' | 'pursuit-outcome';
  /** Test seam. */
  now?: () => number;
}

export function UeiPrompt({ email, context, now = Date.now }: UeiPromptProps) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const [value, setValue] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'enter' });

  useEffect(() => {
    let live = true;
    if (!email) return;
    void authedFetch(`/api/app/uei-check?email=${encodeURIComponent(email)}`, email)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!live || !j?.success) return;
        setVisible(shouldShowUeiPrompt({ hasUei: j.has_uei === true ? true : j.has_uei === false ? false : null, asClient: !!j.as_client, memory: readMemory(email), now: now() }));
      })
      .catch(() => {});
    return () => { live = false; };
  }, [email, now]);

  if (!visible) return null;

  const dismiss = () => {
    writeMemory(email, recordDismissal(readMemory(email), now()));
    setVisible(false);
  };

  const check = async () => {
    const err = ueiFormatError(value);
    if (err) { setPhase({ kind: 'enter', error: err }); return; }
    const uei = normalizeUei(value);
    setPhase({ kind: 'checking' });
    try {
      const r = await authedFetch(`/api/app/uei-check?email=${encodeURIComponent(email)}&uei=${encodeURIComponent(uei)}`, email);
      if (r.status === 429) { setPhase({ kind: 'enter', error: 'Too many checks for now. Try again in a little while.' }); return; }
      const j = r.ok ? await r.json() : null;
      if (j?.resolution === 'found') setPhase({ kind: 'confirm', uei, legalName: j.legal_name ?? null, asOf: j.as_of ?? null });
      else if (j?.resolution === 'not_found') setPhase({ kind: 'enter', error: 'SAM.gov has no registration with that UEI. Check it and try again.' });
      else if (j?.resolution === 'malformed') setPhase({ kind: 'enter', error: j.error || 'That is not a UEI.' });
      else setPhase({ kind: 'unavailable', uei });
    } catch {
      setPhase({ kind: 'unavailable', uei });
    }
  };

  const save = async (uei: string, from: 'confirm' | 'unavailable', legalName: string | null = null) => {
    setPhase({ kind: 'saving', uei, from, legalName });
    try {
      const r = await authedFetch('/api/app/vault/identity', email, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, profile: { uei } }),
      });
      const j = r.ok ? await r.json().catch(() => null) : null;
      if (!j?.success) throw new Error('save failed');
      setPhase({ kind: 'saved' });
    } catch {
      setPhase({ kind: 'enter', error: 'Couldn’t save your UEI. Try again in a moment.' });
    }
  };

  const why = context === 'pursuit-outcome'
    ? 'Mindy checks award notices for this pursuit. Your UEI is how it knows an award went to you and not another firm.'
    : 'Mindy checks award notices for the pursuits you save. Your UEI is how it knows an award went to you.';

  const busy = phase.kind === 'checking' || phase.kind === 'saving';

  return (
    <section
      aria-labelledby={`${id}-t`}
      className="rounded-xl border border-hairline bg-ground px-4 py-3 text-sm"
      data-testid="uei-prompt"
      data-context={context}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id={`${id}-t`} className="font-semibold text-ink">
            {phase.kind === 'saved' ? 'UEI saved' : 'Add your UEI so Mindy can tell you when you win'}
          </h3>
          <p className="mt-0.5 text-ink-soft">
            {phase.kind === 'saved' ? 'Mindy will tell you when an award for a pursuit goes to you. You can change it in your Vault.' : why}
          </p>
        </div>
        {phase.kind !== 'saved' && (
          <button
            type="button"
            onClick={dismiss}
            className="min-h-[36px] shrink-0 rounded-md px-2 text-xs text-ink-soft hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            data-testid="uei-prompt-dismiss"
          >
            Not now
          </button>
        )}
      </div>

      {(phase.kind === 'enter' || phase.kind === 'checking') && (
        <form
          className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-start"
          onSubmit={(e) => { e.preventDefault(); void check(); }}
        >
          <div className="min-w-0 flex-1">
            <label htmlFor={`${id}-in`} className="sr-only">Your UEI</label>
            <input
              id={`${id}-in`}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="12-character UEI, e.g. ABC123DEF456"
              autoComplete="off"
              spellCheck={false}
              maxLength={20}
              aria-invalid={phase.kind === 'enter' && !!phase.error}
              aria-describedby={phase.kind === 'enter' && phase.error ? `${id}-err` : undefined}
              className="min-h-[40px] w-full rounded-lg border border-hairline bg-ground-deep px-3 font-mono uppercase tracking-wide text-ink placeholder:normal-case placeholder:tracking-normal placeholder:text-faint focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              data-testid="uei-prompt-input"
            />
            {phase.kind === 'enter' && phase.error && (
              <p id={`${id}-err`} role="alert" className="mt-1 text-xs text-crit" data-testid="uei-prompt-error">{phase.error}</p>
            )}
          </div>
          <button
            type="submit"
            disabled={busy}
            className="min-h-[40px] rounded-lg bg-accent px-4 font-semibold text-white hover:bg-accent-hover disabled:opacity-60"
            data-testid="uei-prompt-check"
          >
            {phase.kind === 'checking' ? 'Checking…' : 'Check'}
          </button>
        </form>
      )}

      {(phase.kind === 'confirm' || (phase.kind === 'saving' && phase.from === 'confirm')) && (
        <div className="mt-3 rounded-lg border border-hairline bg-ground-deep px-3 py-2" data-testid="uei-prompt-confirm">
          <p className="text-ink">
            {phase.legalName
              ? <>SAM.gov lists this UEI as <strong data-testid="uei-prompt-legal-name">{phase.legalName}</strong>. Is that your company?</>
              : 'SAM.gov lists this UEI. Is it your company?'}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void save(phase.uei, 'confirm', phase.legalName)}
              className="min-h-[40px] rounded-lg bg-accent px-4 font-semibold text-white hover:bg-accent-hover disabled:opacity-60"
              data-testid="uei-prompt-save"
            >
              {phase.kind === 'saving' ? 'Saving…' : 'Yes, save it'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setPhase({ kind: 'enter' })}
              className="min-h-[40px] rounded-lg border border-hairline px-4 text-ink hover:bg-surface"
            >
              No, change it
            </button>
          </div>
        </div>
      )}

      {(phase.kind === 'unavailable' || (phase.kind === 'saving' && phase.from === 'unavailable')) && (
        <div className="mt-3 rounded-lg border border-hairline bg-ground-deep px-3 py-2" data-testid="uei-prompt-unavailable">
          <p className="text-ink">SAM.gov couldn’t be checked right now, so Mindy can’t confirm the company name.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void save(phase.uei, 'unavailable')}
              className="min-h-[40px] rounded-lg border border-hairline px-4 text-ink hover:bg-surface disabled:opacity-60"
              data-testid="uei-prompt-save-unconfirmed"
            >
              {phase.kind === 'saving' ? 'Saving…' : 'Save without confirming'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void check()}
              className="min-h-[40px] rounded-lg bg-accent px-4 font-semibold text-white hover:bg-accent-hover disabled:opacity-60"
            >
              Try again
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
