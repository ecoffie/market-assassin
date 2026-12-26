'use client';

/**
 * AwardDetailDrawer (#53) — ONE reusable Contract Summary panel, dropped wherever
 * an award/incumbent/recompete appears (Eric: "tie this data into all facets of
 * Mindy"). Self-fetching from the award-detail API, which reads Mindy's stored copy (never USASpending live); shows the real
 * obligated→ceiling, the parent vehicle (can you bid?), period of performance,
 * and the incumbent detail. Used by Expiring Contracts, task orders, My Pursuits,
 * etc. — consistent look, one place to improve.
 *
 * Pass EITHER an awardId (generated_internal_id) to fetch, OR a partial
 * `seed` of fields you already have (so the drawer renders instantly and only
 * fetches the gaps).
 */
import { useState, useEffect, useCallback } from 'react';
import { authedFetch } from '@/components/app/authHeaders';
import { formatAwardCeiling, formatReportedAmount } from '@/lib/mindy/formatters';
import type { AnnouncedAward, AnnouncedCorrection } from '@/lib/dod-contracts/lookup';
import type { AwardAnnouncement, FillField } from '@/lib/dod-contracts/award-fill';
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
  /** When this row was last loaded. null = unknown. */
  asOf?: string | null;
  /** What the copy cannot settle about this answer (e.g. another award may share the contract number). */
  copyNote?: string | null;
  /** The matching DoD announcement beside a Defense award (same decision as MCP get_award_detail's dod_announcement). */
  announcement?: AwardAnnouncement | null;
}

/**
 * A DoD-announced award that Mindy's copy of the award record does not hold (/api/app/award-detail?announced=1, the shared
 * resolveAnnouncedForContract decision the MCP get_award_detail tool also uses). Never a "no record" zero.
 */
export interface AnnouncedAwardPayload {
  award: AnnouncedAward | null;
  related: AnnouncedAward[];
  /** More than one different announced award names this contract number: all shown, none picked. */
  shared?: AnnouncedAward[];
  result_state: 'results' | 'partial';
  incomplete_reason: string | null;
  label: string;
  /** DoD CORRECTION notices for this contract that could not be tied to one announced action. */
  unmatched_corrections?: AnnouncedCorrection[];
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
  const [state, setState] = useState<'loading' | 'error' | 'unavailable' | { missing: string } | AwardDetailData | { announced: AnnouncedAwardPayload } | { choice: AwardChoicePayload }>('loading');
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
    // A PIID lookup also asks for a DoD-announced award, in case the copy does not hold the award.
    const q = effectiveId ? `id=${encodeURIComponent(effectiveId)}` : piid ? `piid=${encodeURIComponent(piid)}&announced=1` : '';
    if (!q) { setState('error'); return; }
    setState('loading');
    try {
      const res = await authedFetch(`/api/app/award-detail?${q}`, email);
      const data = await res.json().catch(() => null);
      if (data?.success && data.detail) setState({ ...(data.detail as AwardDetailData), announcement: data.announcement ?? null, asOf: data.as_of ?? null, copyNote: data.copy_note ?? null });
      else if (data?.success && data.announced) setState({ announced: data.announced as AnnouncedAwardPayload });
      // "Not in the copy as of <date>", worded once by the route.
      else if (data?.not_in_copy && typeof data.error === 'string') setState({ missing: data.error });
      else if (isAwardChoice(data)) setState({ choice: data });
      else if (res.status === 503 || data?.unavailable) setState('unavailable');
      else setState('error');
    } catch {
      setState('error');
    }
  }, [effectiveId, piid, email]);

  useEffect(() => { load(); }, [load]);

  if (state === 'loading') {
    return <div className={`rounded-lg border border-hairline bg-ground-deep/50 p-3 text-xs text-faint ${className}`}>Loading award detail…</div>;
  }
  if (state === 'error') {
    return (
      <div className={`rounded-lg border border-hairline bg-ground-deep/50 p-3 text-xs text-faint ${className}`}>
        This award’s detail couldn’t be loaded.
        {fallbackUrl && <> <a href={fallbackUrl} target="_blank" rel="noreferrer" className="text-amber-400 hover:text-amber-300" onClick={(e) => e.stopPropagation()}>Look it up on USASpending ↗</a></>}
      </div>
    );
  }
  if (state === 'unavailable') {
    return (
      <div className={`rounded-lg border border-hairline bg-ground-deep/50 p-3 text-xs text-faint ${className}`} data-testid="award-detail-unavailable">
        This award’s detail couldn’t be read right now, so it is unknown. <button type="button" className="text-amber-400 hover:text-amber-300" onClick={(e) => { e.stopPropagation(); load(); }}>Try again</button>
        {fallbackUrl && <> · <a href={fallbackUrl} target="_blank" rel="noreferrer" className="text-amber-400 hover:text-amber-300" onClick={(e) => e.stopPropagation()}>Look it up on USASpending ↗</a></>}
      </div>
    );
  }
  if ('missing' in state) {
    return (
      <div className={`rounded-lg border border-hairline bg-ground-deep/50 p-3 text-xs text-faint ${className}`} data-testid="award-not-in-copy">
        {state.missing}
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
          <div className="text-[10px] text-slate-600">{(d.parentIdvId || d.parentIdvPiid) ? 'get on this to compete' : 'none on this record'}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-faint">Period of performance</div>
          <div className="text-sm font-medium text-white">{fmtDate(d.popStart)} → {fmtDate(d.popPotentialEnd || d.popEnd)}</div>
          <div className="text-[10px] text-slate-600">recompete window</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-faint">Incumbent</div>
          <div className="text-sm font-medium text-white truncate">{d.recipientName || '—'}</div>
          <div className="text-[10px] text-slate-600">
            {[d.recipientCity, d.recipientState].filter(Boolean).join(', ')}{d.recipientCity && d.recipientCongressionalDistrict ? ' · ' : ''}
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
      {d.announcement && <AwardAnnouncementSection block={d.announcement} />}
      <div className="mt-2 text-[11px] text-faint" data-testid="award-as-of">As of {d.asOf ? d.asOf.slice(0, 10) : 'an unknown date'}.{d.copyNote ? ` ${d.copyNote}` : ''}</div>
      {d.usaSpendingUrl && (
        <a href={d.usaSpendingUrl} target="_blank" rel="noreferrer" className="mt-2 inline-block text-[11px] text-amber-400 hover:text-amber-300">Full Contract Summary on USASpending ↗</a>
      )}
    </div>
  );
}

/** DoD CORRECTION notices on an announced award, verbatim with their date. */
function Corrections({ award }: { award: AnnouncedAward | null | undefined }) {
  if (!award?.corrections?.length) return null;
  return (
    <div className="mt-2 space-y-1" data-testid="award-announcement-corrections">
      {award.corrections.map((c, i) => (
        <div key={i} className="text-[11px] text-amber-300">DoD correction, {c.announced_on ?? 'date not stated'}: <span className="text-faint">{c.text}</span></div>
      ))}
    </div>
  );
}

/** Corrections DoD published for this contract that no returned action could be tied to: shown as unplaced, never hidden. */
function UnmatchedCorrections({ notes }: { notes: AnnouncedCorrection[] | undefined }) {
  if (!notes?.length) return null;
  return (
    <div className="mt-2 space-y-1" data-testid="award-announcement-unmatched-corrections">
      {notes.map((c, i) => (
        <div key={i} className="text-[11px] text-amber-300">
          DoD correction, {c.announced_on ?? 'date not stated'} (not matched to an announced action on file): <span className="text-faint">{c.text}</span>
        </div>
      ))}
    </div>
  );
}

/** Corrections DoD tied to a related order or modification: shown with the action they correct, never dropped. */
function RelatedCorrections({ related }: { related: AnnouncedAward[] | undefined }) {
  const withCorrections = (related ?? []).filter((r) => r.corrections?.length);
  if (!withCorrections.length) return null;
  return (
    <ul className="mt-2 space-y-2" data-testid="award-announcement-related-corrections">
      {withCorrections.map((r, i) => (
        <li key={i} className="text-[11px] text-white">
          <span className="text-faint">related {r.action === 'modification' ? 'modification' : 'action'} from DoD announcement, {r.announcement_date ?? 'date not stated'}: </span>{r.description}
          <Corrections award={r} />
        </li>
      ))}
    </ul>
  );
}

const hasRelatedCorrections = (related: AnnouncedAward[] | undefined) => (related ?? []).some((r) => r.corrections?.length);

const FIELD_LABEL: Record<FillField, string> = {
  description: 'Description',
  work_location: 'Work location',
  work_location_statement: 'Work location',
  completion_date: 'Completion date',
  firms: 'Firms on this multiple award',
  offers: 'Offers received',
};

/**
 * The DoD announcement beside a record that IS on USAspending. Official value first; the announcement's beside it,
 * labelled with its source. A field the record leaves empty shows the announcement's value as the fill. Never an amount.
 */
export function AwardAnnouncementSection({ block }: { block: AwardAnnouncement }) {
  if (block.check === 'unavailable') {
    return <div className="mt-3 text-[11px] text-faint" data-testid="award-announcement-unavailable">The DoD contract announcement couldn’t be checked right now.</div>;
  }
  if (block.check !== 'found') return null;
  if (block.shared?.length) {
    return (
      <div className="mt-3 border-t border-hairline pt-3" data-testid="award-announcement-shared">
        <div className="text-[10px] uppercase tracking-wider text-sky-300">DoD announcements</div>
        <div className="mt-1 text-[11px] text-faint">{block.note}</div>
        <ul className="mt-2 space-y-2">
          {block.shared.map((a, i) => (
            <li key={i} className="text-[11px] text-white">
              <span className="text-faint">from DoD announcement, {a.announcement_date ?? 'date not stated'}: </span>{a.description}
              <Corrections award={a} />
            </li>
          ))}
        </ul>
        <UnmatchedCorrections notes={block.unmatched_corrections} />
        <RelatedCorrections related={block.related} />
      </div>
    );
  }
  if (!block.matched) {
    // No base announcement matched, but a correction for this contract exists: show it rather than hide the section.
    if (!block.note && !block.unmatched_corrections?.length && !hasRelatedCorrections(block.related)) return null;
    return (
      <div className="mt-3 border-t border-hairline pt-3" data-testid="award-announcement">
        <div className="text-[10px] uppercase tracking-wider text-sky-300">DoD announcement</div>
        {block.note && <div className="mt-1 text-[11px] text-amber-300" data-testid="award-announcement-note">{block.note}</div>}
        <UnmatchedCorrections notes={block.unmatched_corrections} />
        <RelatedCorrections related={block.related} />
      </div>
    );
  }
  return (
    <div className="mt-3 border-t border-hairline pt-3" data-testid="award-announcement">
      <div className="text-[10px] uppercase tracking-wider text-sky-300">DoD announcement</div>
      <Corrections award={block.matched} />
      <UnmatchedCorrections notes={block.unmatched_corrections} />
      <RelatedCorrections related={block.related} />
      <dl className="mt-2 space-y-2">
        {block.fields.map((f) => (
          <div key={f.field} data-testid={`award-announcement-${f.field}`}>
            <dt className="text-[10px] uppercase tracking-wider text-faint">{FIELD_LABEL[f.field]}</dt>
            {f.official !== null && <dd className="text-xs text-white">{f.official} <span className="text-faint">(award record)</span></dd>}
            <dd className="text-xs text-white">
              {f.announced} <span className="text-sky-300">({f.filled ? `not in the award record; ${f.source}` : f.source})</span>
            </dd>
            {f.conflict && f.note && <dd className="text-[11px] text-amber-300" data-testid={`award-announcement-${f.field}-conflict`}>{f.note}</dd>}
          </div>
        ))}
      </dl>
    </div>
  );
}

const fmtUsd = (n: number | null | undefined) => (n == null ? null : `$${Math.round(n).toLocaleString('en-US')}`);

/** One DoD-announced award, labelled as announced and not in the copy of the award record. */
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
      ) : payload.shared?.length ? (
        <div className="mt-2" data-testid="award-announced-shared">
          <div className="text-xs text-faint">{payload.incomplete_reason}</div>
          <ul className="mt-2 space-y-2">
            {payload.shared.map((s, i) => (
              <li key={i} className="text-[11px] text-white">
                <span className="text-faint">from DoD announcement, {s.announcement_date ?? 'date not stated'}: </span>{s.description}
                <Corrections award={s} />
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="mt-2 text-xs text-faint" data-testid="award-announced-partial">
          {payload.incomplete_reason || 'Only announced orders or modifications referencing this contract are on file.'}
        </div>
      )}
      <Corrections award={a} />
      <UnmatchedCorrections notes={payload.unmatched_corrections} />
      {payload.related.length > 0 && (
        <div className="mt-2 text-[11px] text-faint">
          {payload.related.length} announced order(s) or modification(s) reference this contract. Each amount is that action’s value, not the award’s.
        </div>
      )}
      <RelatedCorrections related={payload.related} />
    </div>
  );
}
