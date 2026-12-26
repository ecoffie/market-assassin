'use client';

/**
 * Inline, dismissible UEI prompt (never a modal). Shown at the first moment a UEI pays off: after the first Market
 * Map and on a pursuit's outcome. Rules (when to show, dismissal memory, format) live in src/lib/identity/uei-prompt.ts.
 *
 * Suggested flow ("Is this your company?", Eric's UEI-for-everyone task): when /api/app/uei-suggest offers a match
 * from the owner's own profile and email domain (and the confirm columns exist), the card shows it with
 * "Yes, that's us" / "Not us" / "Enter a different UEI", or a short "is it one of these?" list. "Yes" saves through
 * /api/app/uei-confirm (only an offered UEI, never an overwrite); "Not us" is remembered server-side and never offered
 * again. Any failure to suggest falls back to the manual flow below. Never silent: nothing saves without a tap.
 *
 * Flow: type UEI → format check → confirm against Mindy's copy of SAM.gov (/api/app/uei-check) → the
 * customer sees the legal name and confirms → saved through the Vault write path (PUT /api/app/vault/identity).
 * Nothing is saved without that confirmation. When SAM cannot be checked, nothing is saved: the outcome loop marks a
 * pursuit "won" on UEI equality, so an unconfirmed typo of someone else's valid UEI could read "Awarded to you".
 */
import { useEffect, useId, useState } from 'react';
import { authedFetch } from '../authHeaders';
import {
  EMPTY_MEMORY, memoryKey, normalizeUei, notInCopy, parseMemory, recordDismissal, shouldShowUeiPrompt, ueiFormatError,
  type UeiPromptMemory,
} from '@/lib/identity/uei-prompt';

export interface SuggestedCompany {
  uei: string;
  legal_name: string;
  dba_name: string | null;
  city: string | null;
  state: string | null;
  registration_active: boolean;
}

type Phase =
  | { kind: 'suggest'; company: SuggestedCompany; error?: string }
  | { kind: 'choose'; companies: SuggestedCompany[]; error?: string }
  | { kind: 'answering' }
  | { kind: 'enter'; error?: string }
  | { kind: 'checking' }
  | { kind: 'confirm'; uei: string; legalName: string | null; asOf: string | null }
  | { kind: 'unavailable'; uei: string }
  | { kind: 'saving'; uei: string; legalName: string | null }
  | { kind: 'saved' }
  /** The owner's pick was NOT saved: a different UEI was already on file (uei-confirm 409 uei_already_set). */
  | { kind: 'already' };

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
        const show = shouldShowUeiPrompt({ hasUei: j.has_uei === true ? true : j.has_uei === false ? false : null, asClient: !!j.as_client, memory: readMemory(email), now: now() });
        setVisible(show);
        if (show) void loadSuggestion(() => live);
      })
      .catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [email, now]);

  /** Ask the server for "Is this your company?". Anything but a usable suggestion keeps the manual flow. */
  async function loadSuggestion(isLive: () => boolean = () => true, fallbackError?: string) {
    try {
      const r = await authedFetch(`/api/app/uei-suggest?email=${encodeURIComponent(email)}`, email);
      const j = r.ok ? await r.json() : null;
      if (!isLive()) return;
      if (j?.success && j.can_confirm && j.kind === 'suggest' && j.company) { setPhase({ kind: 'suggest', company: j.company }); return; }
      if (j?.success && j.can_confirm && j.kind === 'choose' && Array.isArray(j.companies) && j.companies.length) { setPhase({ kind: 'choose', companies: j.companies }); return; }
    } catch { /* fall through to the manual flow */ }
    if (isLive()) setPhase({ kind: 'enter', ...(fallbackError ? { error: fallbackError } : {}) });
  }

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
      else if (j?.resolution === 'not_found') setPhase({ kind: 'enter', error: `${notInCopy(j.as_of)} Check it and try again. A newer registration may not show yet.` });
      else if (j?.resolution === 'malformed') setPhase({ kind: 'enter', error: j.error || 'That is not a UEI.' });
      else setPhase({ kind: 'unavailable', uei });
    } catch {
      setPhase({ kind: 'unavailable', uei });
    }
  };

  /** One-tap answer to the suggestion. Only ever an offered UEI; the server recomputes and refuses anything else. */
  const answer = async (action: 'yes' | 'not_us', uei: string) => {
    const prev = phase;
    setPhase({ kind: 'answering' });
    try {
      const r = await authedFetch('/api/app/uei-confirm', email, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, action, uei }),
      });
      const j = await r.json().catch(() => null);
      if (action === 'yes') {
        if (j?.success) { setPhase({ kind: 'saved' }); return; }
        if (j?.error === 'uei_already_set') { setPhase({ kind: 'already' }); return; }
        throw new Error('save failed');
      }
      if (!j?.success) throw new Error('not saved');
      // "Not us" is remembered; see whether another candidate remains, else the manual flow.
      await loadSuggestion(() => true);
    } catch {
      const err = action === 'yes' ? 'Couldn’t save that. Try again, or enter your UEI instead.' : 'Couldn’t record that. Try again in a moment.';
      if (prev.kind === 'suggest' || prev.kind === 'choose') setPhase({ ...prev, error: err });
      else setPhase({ kind: 'enter', error: err });
    }
  };

  const save = async (uei: string, legalName: string | null) => {
    setPhase({ kind: 'saving', uei, legalName });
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

  const busy = phase.kind === 'checking' || phase.kind === 'saving' || phase.kind === 'answering';
  const place = (c: SuggestedCompany) => [c.city, c.state].filter(Boolean).join(', ');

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
            {phase.kind === 'saved' ? 'UEI saved'
              : phase.kind === 'already' ? 'A UEI is already saved in your Vault'
              : phase.kind === 'suggest' ? 'Is this your company?'
              : phase.kind === 'choose' ? 'Is your company one of these?'
              : 'Add your UEI so Mindy can tell you when you win'}
          </h3>
          <p className="mt-0.5 text-ink-soft">
            {phase.kind === 'saved' ? 'Mindy will tell you when an award for a pursuit goes to you. You can change it in your Vault.'
              : phase.kind === 'already' ? 'Nothing was changed. Check the UEI in your Vault if it is not yours.'
              : why}
          </p>
        </div>
        {phase.kind !== 'saved' && phase.kind !== 'already' && (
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

      {phase.kind === 'suggest' && (
        <div className="mt-3 rounded-lg border border-hairline bg-ground-deep px-3 py-2" data-testid="uei-prompt-suggest">
          <p className="text-ink">
            <strong data-testid="uei-prompt-suggest-name">{phase.company.legal_name}</strong>
            {place(phase.company) ? <> · {place(phase.company)}</> : null}
            {' · '}<span className="font-mono">UEI {phase.company.uei}</span>
          </p>
          {phase.error && <p role="alert" className="mt-1 text-xs text-crit">{phase.error}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void answer('yes', phase.company.uei)}
              className="min-h-[40px] rounded-lg bg-accent px-4 font-semibold text-white hover:bg-accent-hover disabled:opacity-60"
              data-testid="uei-prompt-yes">Yes, that’s us</button>
            <button type="button" disabled={busy} onClick={() => void answer('not_us', phase.company.uei)}
              className="min-h-[40px] rounded-lg border border-hairline px-4 text-ink hover:bg-surface"
              data-testid="uei-prompt-not-us">Not us</button>
            <button type="button" disabled={busy} onClick={() => setPhase({ kind: 'enter' })}
              className="min-h-[40px] rounded-lg px-3 text-ink-soft hover:text-ink"
              data-testid="uei-prompt-other">Enter a different UEI</button>
          </div>
        </div>
      )}

      {phase.kind === 'choose' && (
        <div className="mt-3 rounded-lg border border-hairline bg-ground-deep px-3 py-2" data-testid="uei-prompt-choose">
          <ul className="flex flex-col gap-2">
            {phase.companies.map((c) => (
              <li key={c.uei} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 text-ink">
                  <strong>{c.legal_name}</strong>{place(c) ? <> · {place(c)}</> : null}{' · '}<span className="font-mono">UEI {c.uei}</span>
                </span>
                <button type="button" disabled={busy} onClick={() => void answer('yes', c.uei)}
                  className="min-h-[36px] rounded-lg border border-hairline px-3 text-ink hover:bg-surface"
                  data-testid={`uei-prompt-pick-${c.uei}`}>This is us</button>
              </li>
            ))}
          </ul>
          {phase.error && <p role="alert" className="mt-1 text-xs text-crit">{phase.error}</p>}
          <button type="button" disabled={busy} onClick={() => setPhase({ kind: 'enter' })}
            className="mt-2 min-h-[36px] rounded-lg px-3 text-ink-soft hover:text-ink"
            data-testid="uei-prompt-none">None of these</button>
        </div>
      )}

      {phase.kind === 'answering' && <p role="status" className="mt-3 text-ink-soft">Saving…</p>}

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

      {(phase.kind === 'confirm' || phase.kind === 'saving') && (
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
              onClick={() => void save(phase.uei, phase.legalName)}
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

      {phase.kind === 'unavailable' && (
        <div className="mt-3 rounded-lg border border-hairline bg-ground-deep px-3 py-2" data-testid="uei-prompt-unavailable">
          <p role="status" className="text-ink">We couldn’t check SAM right now. Try again later.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void check()}
              className="min-h-[40px] rounded-lg bg-accent px-4 font-semibold text-white hover:bg-accent-hover"
            >
              Try again
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
