'use client';

/**
 * AwardDetailDrawer (#53) — ONE reusable Contract Summary panel, dropped wherever
 * an award/incumbent/recompete appears (Eric: "tie this data into all facets of
 * Mindy"). Self-fetching from the #50 award-detail API; shows the real
 * obligated→ceiling, the parent vehicle (can you bid?), period of performance,
 * and the incumbent detail. Used by Expiring Contracts, task orders, My Pursuits,
 * etc. — consistent look, one place to improve.
 *
 * Pass EITHER an awardId (generated_internal_id) to fetch live, OR a partial
 * `seed` of fields you already have (so the drawer renders instantly and only
 * fetches the gaps).
 */
import { useState, useEffect, useCallback } from 'react';
import { authedFetch } from '@/components/app/authHeaders';
import { formatAwardCeiling, formatReportedAmount } from '@/lib/mindy/formatters';
import type { AnnouncedAward } from '@/lib/dod-contracts/lookup';
import AwardCandidateChooser, { isAwardChoice, type AwardChoicePayload } from './AwardCandidateChooser';

export interface AwardDetailData {
  /** null when USASpending omits the obligation (#2784): render "not reported", never $0. */
  obligated: number | null;
  ceiling: number;
  /** 'not_reported' when USASpending gave no ceiling (then ceiling is 0): render "not reported", never $0. */
  ceilingSource?: string | null;
  parentIdvId: string | null;
  parentIdvPiid: string | null;
  popStart: string | null;
  popEnd: string | null;
  popPotentialEnd: string | null;
  recipientName: string;
  recipientCity: string;
  recipientState: string;
  recipientCongressionalDistrict: string;
  naicsDescription: string;
  pscDescription: string;
  fundingAccount: string | null;
  usaSpendingUrl: string;
}

/**
 * A DoD-announced award that USASpending has not published yet (/api/app/award-detail?announced=1, the shared
 * resolveAnnouncedForContract decision the MCP get_award_detail tool also uses). Never a "no record" zero.
 */
export interface AnnouncedAwardPayload {
  award: AnnouncedAward | null;
  related: AnnouncedAward[];
  result_state: 'results' | 'partial';
  incomplete_reason: string | null;
  label: string;
}

const fmtDate = (s?: string | null) => {
  if (!s) return '?';
  try { return new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); }
  catch { return s; }
};

export default function AwardDetailDrawer({
  awardId,
  piid,
  fallbackUrl,
  email,
  className = '',
}: {
  awardId?: string;                // generated_internal_id (preferred)
  piid?: string;                   // raw display PIID — resolved server-side
  fallbackUrl?: string;            // USASpending link to offer if detail unavailable
  email: string | null;
  className?: string;
}) {
  const [state, setState] = useState<'loading' | 'error' | 'unchecked' | 'unavailable' | AwardDetailData | { announced: AnnouncedAwardPayload } | { choice: AwardChoicePayload }>('loading');
  // #3465: the award the user picked when the contract number names several awards (opened by its full id).
  // A choice belongs to the contract number it was made for: kept with that key, it stops applying the moment the
  // piid (or award id) changes on a mounted drawer, so a stale choice never shows another PIID's award (Reviewer B on
  // #3471). No reset effect needed.
  const choiceKey = `${piid ?? ''}|${awardId ?? ''}`;
  const [chosen, setChosen] = useState<{ key: string; id: string } | null>(null);
  const chosenId = chosen && chosen.key === choiceKey ? chosen.id : null;
  const choose = useCallback((id: string) => setChosen({ key: choiceKey, id }), [choiceKey]);
  const effectiveId = awardId || chosenId;

  const load = useCallback(async () => {
    // A PIID lookup also asks for a DoD-announced award, in case USASpending has not published it yet.
    const q = effectiveId ? `id=${encodeURIComponent(effectiveId)}` : piid ? `piid=${encodeURIComponent(piid)}&announced=1` : '';
    if (!q) { setState('error'); return; }
    setState('loading');
    try {
      const res = await authedFetch(`/api/app/award-detail?${q}`, email);
      const data = await res.json().catch(() => null);
      if (data?.success && data.detail) setState(data.detail as AwardDetailData);
      else if (data?.success && data.announced) setState({ announced: data.announced as AnnouncedAwardPayload });
      else if (data?.announced_check === 'unavailable') setState('unchecked');
      else if (isAwardChoice(data)) setState({ choice: data });
      else if (res.status === 503 || data?.unavailable) setState('unavailable');
      else setState('error');
    } catch {
      setState('error');
    }
  }, [effectiveId, piid, email]);

  useEffect(() => { load(); }, [load]);

  if (state === 'loading') {
    return <div className={`rounded-lg border border-hairline bg-ground-deep/50 p-3 text-xs text-faint ${className}`}>Loading award detail from USASpending…</div>;
  }
  if (state === 'error') {
    return (
      <div className={`rounded-lg border border-hairline bg-ground-deep/50 p-3 text-xs text-faint ${className}`}>
        Live spend detail isn’t on file for this award number.
        {fallbackUrl && <> <a href={fallbackUrl} target="_blank" rel="noreferrer" className="text-amber-400 hover:text-amber-300" onClick={(e) => e.stopPropagation()}>Look it up on USASpending ↗</a></>}
      </div>
    );
  }
  if (state === 'unavailable') {
    return (
      <div className={`rounded-lg border border-hairline bg-ground-deep/50 p-3 text-xs text-faint ${className}`} data-testid="award-detail-unavailable">
        USASpending couldn’t be reached right now, so this award’s detail is unknown. <button type="button" className="text-amber-400 hover:text-amber-300" onClick={(e) => { e.stopPropagation(); load(); }}>Try again</button>
        {fallbackUrl && <> · <a href={fallbackUrl} target="_blank" rel="noreferrer" className="text-amber-400 hover:text-amber-300" onClick={(e) => e.stopPropagation()}>Look it up on USASpending ↗</a></>}
      </div>
    );
  }
  if (state === 'unchecked') {
    return (
      <div className={`rounded-lg border border-hairline bg-ground-deep/50 p-3 text-xs text-faint ${className}`} data-testid="award-announced-unchecked">
        This award isn’t on USASpending, and announced Defense awards couldn’t be checked right now.
        {fallbackUrl && <> <a href={fallbackUrl} target="_blank" rel="noreferrer" className="text-amber-400 hover:text-amber-300" onClick={(e) => e.stopPropagation()}>Look it up on USASpending ↗</a></>}
      </div>
    );
  }
  if ('announced' in state) return <AnnouncedAwardCard payload={state.announced} className={className} />;
  if ('choice' in state) return <AwardCandidateChooser piid={piid || ''} choice={state.choice} onChoose={choose} className={className} />;
  const d = state;
  return (
    <div className={`rounded-lg border border-amber-500/20 bg-amber-500/[0.04] p-4 ${className}`}>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-faint">Obligated → Ceiling</div>
          <div className="text-sm font-semibold text-emerald-300">{formatReportedAmount(d.obligated)} → {formatAwardCeiling(d.ceiling, d.ceilingSource)}</div>
          <div className="text-[10px] text-slate-600">the real prize size</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-faint">Parent vehicle (IDV)</div>
          <div className="text-sm font-medium text-white truncate">{d.parentIdvPiid || d.parentIdvId || '—'}</div>
          <div className="text-[10px] text-slate-600">{(d.parentIdvId || d.parentIdvPiid) ? 'get on this to compete' : 'standalone award'}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-faint">Period of performance</div>
          <div className="text-sm font-medium text-white">{fmtDate(d.popStart)} → {fmtDate(d.popPotentialEnd || d.popEnd)}</div>
          <div className="text-[10px] text-slate-600">recompete window</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-faint">Incumbent</div>
          <div className="text-sm font-medium text-white truncate">{[d.recipientCity, d.recipientState].filter(Boolean).join(', ') || '—'}</div>
          <div className="text-[10px] text-slate-600">
            {d.recipientCongressionalDistrict ? `CD ${d.recipientState}-${d.recipientCongressionalDistrict}` : ''}
            {d.fundingAccount ? `${d.recipientCongressionalDistrict ? ' · ' : ''}${d.fundingAccount.slice(0, 22)}` : ''}
          </div>
        </div>
      </div>
      {(d.naicsDescription || d.pscDescription) && (
        <div className="mt-2 text-[11px] text-faint">
          {d.naicsDescription && <span>NAICS: {d.naicsDescription}</span>}
          {d.naicsDescription && d.pscDescription && <span className="text-slate-700"> · </span>}
          {d.pscDescription && <span>PSC: {d.pscDescription}</span>}
        </div>
      )}
      {d.usaSpendingUrl && (
        <a href={d.usaSpendingUrl} target="_blank" rel="noreferrer" className="mt-2 inline-block text-[11px] text-amber-400 hover:text-amber-300">Full Contract Summary on USASpending ↗</a>
      )}
    </div>
  );
}

const fmtUsd = (n: number | null | undefined) => (n == null ? null : `$${Math.round(n).toLocaleString('en-US')}`);

/** One DoD-announced award, labelled as announced and not yet in the federal award record. */
export function AnnouncedAwardCard({ payload, className = '' }: { payload: AnnouncedAwardPayload; className?: string }) {
  const a = payload.award;
  return (
    <div className={`rounded-lg border border-sky-500/20 bg-sky-500/[0.04] p-4 ${className}`} data-testid="award-announced">
      <div className="text-[10px] uppercase tracking-wider text-sky-300" data-testid="award-announced-label">{payload.label}</div>
      {a ? (
        <div className="mt-2 grid grid-cols-2 md:grid-cols-4 gap-4">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-faint">{a.multiple_award ? 'Contractors' : 'Contractor'}</div>
            <div className="text-sm font-medium text-white">{a.contractors.map((c) => c.name).join('; ') || 'Not stated'}</div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-faint">{a.multiple_award ? 'Shared ceiling' : 'Announced amount'}</div>
            <div className="text-sm font-semibold text-emerald-300">
              {(a.multiple_award ? fmtUsd(a.shared_ceiling_usd) : fmtUsd(a.announced_amount_usd)) ?? 'Not stated'}
            </div>
            <div className="text-[10px] text-faint">{a.multiple_award ? 'one ceiling shared by every listed contractor' : 'value announced on the award date, not money obligated'}</div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-faint">Announced</div>
            <div className="text-sm font-medium text-white">{fmtDate(a.announcement_date)}</div>
            {a.completion_date && <div className="text-[10px] text-faint">completion {fmtDate(a.completion_date)}</div>}
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-faint">Buying command</div>
            <div className="text-sm font-medium text-white">{a.contracting_activity || a.component || 'Not stated'}</div>
          </div>
        </div>
      ) : (
        <div className="mt-2 text-xs text-faint" data-testid="award-announced-partial">
          {payload.incomplete_reason || 'Only announced orders or modifications referencing this contract are on file.'}
        </div>
      )}
      {payload.related.length > 0 && (
        <div className="mt-2 text-[11px] text-faint">
          {payload.related.length} announced order(s) or modification(s) reference this contract. Each amount is that action’s value, not the award’s.
        </div>
      )}
    </div>
  );
}
