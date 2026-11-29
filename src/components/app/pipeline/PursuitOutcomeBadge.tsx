'use client';

/**
 * Outcome Loop step 1, the customer side (PRD §8). Opening a pursuit asks for ITS outcome (one request, one pursuit;
 * the server computes lazily). Off when the server flag is off (404 → nothing renders). Wording:
 * - "Awarded to you" / "Awarded to <firm>" / "Cancelled" / "No award found yet" / "Outcome not established"; never
 *   "Lost" unless the customer marked the pursuit Submitted, and then only as a suggestion;
 * - every award links to its official record; the check date is metadata, never part of a claim;
 * - a suggested stage change only fills the drawer's Stage field: nothing is saved until the customer clicks Save.
 */
import { useEffect, useState } from 'react';
import { authedFetch } from '../authHeaders';
import { UeiPrompt } from '../identity/UeiPrompt';

interface AwardLink { award_id: string; recipient_name: string | null; recipient_uei: string | null; amount: number | null; url: string | null; evidence_class: string }
export interface OutcomeView {
  outcome: 'won' | 'lost' | 'awarded_other' | 'cancelled' | 'no_award_yet' | 'not_established';
  evidence_class: string;
  awards: AwardLink[];
  reason: string | null;
  checked_at: string;
  cancellation?: { notice_id: string } | null;
}

const money = (n: number | null) => (n == null ? null : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }));
const day = (iso: string) => (iso ? iso.slice(0, 10) : '');

export function outcomeHeadline(o: OutcomeView): string {
  const firms = [...new Set(o.awards.filter((a) => a.evidence_class === 'CONFIRMED').map((a) => a.recipient_name).filter(Boolean))] as string[];
  switch (o.outcome) {
    case 'won': return 'Awarded to you';
    case 'lost':
    case 'awarded_other': return firms.length ? `Awarded to ${firms.join(', ')}` : 'Awarded to another firm';
    case 'cancelled': return 'Cancelled';
    case 'no_award_yet': return o.evidence_class === 'CANDIDATE' ? 'Possible award found, please confirm' : 'No award found yet';
    default: return 'Outcome not established';
  }
}

function reasonText(reason: string): string {
  if (reason === 'source_unavailable') return 'The award records could not be checked right now';
  if (reason === 'not_a_solicitation_number') return 'This pursuit has no usable solicitation number';
  if (reason === 'no_solicitation_identity') return 'This pursuit is not linked to a solicitation';
  return 'Not established';
}

export function PursuitOutcomeBadge({ email, pursuitId, stage, onSuggestStage }: {
  email: string;
  pursuitId: string | undefined;
  stage: string;
  onSuggestStage?: (stage: 'won' | 'lost') => void;
}) {
  const [o, setO] = useState<OutcomeView | null>(null);
  useEffect(() => {
    let live = true;
    if (!email || !pursuitId) return;
    void authedFetch(`/api/app/pursuit-outcome?email=${encodeURIComponent(email)}&pursuit_id=${encodeURIComponent(pursuitId)}`, email)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (live && j?.success && j.outcome?.outcome) setO(j.outcome as OutcomeView); })
      .catch(() => {});
    return () => { live = false; };
  }, [email, pursuitId]);
  if (!o) return null;

  const suggestWon = o.outcome === 'won' && stage !== 'won';
  const suggestLost = o.outcome === 'lost' && stage !== 'lost';
  return (
    <>
    <div className="rounded-lg border border-surface bg-ground/60 px-3 py-2 text-sm" data-testid="pursuit-outcome" data-outcome={o.outcome}>
      <div className="font-medium text-white" data-testid="pursuit-outcome-headline">{outcomeHeadline(o)}</div>
      {o.awards.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-xs text-ink-soft">
          {o.awards.slice(0, 6).map((a) => (
            <li key={a.award_id}>
              {a.url ? <a className="text-sky-300 hover:underline" href={a.url} target="_blank" rel="noopener noreferrer">{a.recipient_name || 'Award notice'}</a> : (a.recipient_name || 'Award notice')}
              {money(a.amount) ? ` · ${money(a.amount)}` : ''}
              {a.evidence_class === 'CANDIDATE' ? ' · possible match, not confirmed' : ''}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1 text-[11px] text-faint" data-testid="pursuit-outcome-checked">
        {o.outcome === 'not_established' && o.reason ? `${reasonText(o.reason)} · ` : ''}Checked {day(o.checked_at)}
      </div>
      {(suggestWon || suggestLost) && onSuggestStage && (
        <button
          type="button"
          onClick={() => onSuggestStage(suggestWon ? 'won' : 'lost')}
          className="mt-2 min-h-[36px] rounded-md border border-surface px-2.5 text-xs text-slate-200 hover:border-blue-500/50"
          data-testid="pursuit-outcome-suggest"
        >
          {suggestWon ? 'Mark as Won?' : 'Mark as Lost?'}
        </button>
      )}
    </div>
    {/* Without the owner's UEI the loop can never say "Awarded to you" (outcomes/resolver.ts). Ask here, where it
        pays off; the prompt hides itself when a UEI is on file, in Coach Mode, or after a dismissal. */}
    {o.outcome !== 'won' && <div className="mt-2"><UeiPrompt email={email} context="pursuit-outcome" /></div>}
    </>
  );
}
