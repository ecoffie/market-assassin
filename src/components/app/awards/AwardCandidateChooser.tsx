'use client';

/**
 * #3465: one contract number (PIID) can name several awards; task-order numbers are reused under different parent
 * vehicles. /api/app/award-detail answers 409 with the candidates instead of picking one. This lists them and lets the
 * user choose; the choice is opened by its full USAspending id. Shows the data as reported (no figures invented).
 */
import { formatReportedAmount } from '@/lib/mindy/formatters';

export interface AwardCandidateRow {
  generatedId: string;
  piid: string;
  parentPiid: string | null;
  recipient: string | null;
  awardingAgency: string | null;
  awardingSubAgency: string | null;
  description: string | null;
  startDate: string | null;
  endDate: string | null;
  amount: number | null;
}

export interface AwardChoicePayload {
  candidates: AwardCandidateRow[];
  candidates_total: number;
  ambiguous: boolean;
  capped: boolean;
}

/** True when an /api/app/award-detail response is the shared-contract-number choice (409). */
export function isAwardChoice(data: unknown): data is AwardChoicePayload {
  const d = data as Partial<AwardChoicePayload> | null;
  return !!d && Array.isArray(d.candidates) && (d.ambiguous === true || d.capped === true);
}

export default function AwardCandidateChooser({
  piid,
  choice,
  onChoose,
  className = '',
}: {
  piid: string;
  choice: AwardChoicePayload;
  onChoose: (generatedId: string) => void;
  className?: string;
}) {
  const { candidates, candidates_total: total, ambiguous, capped } = choice;
  return (
    <div className={`rounded-lg border border-hairline bg-ground-deep/50 p-3 text-xs ${className}`} data-testid="award-candidate-chooser">
      <p className="text-muted mb-2">
        {ambiguous
          ? <>Contract number <span className="font-mono text-white">{piid}</span> names {total} different awards. Choose the one you mean.</>
          : <>Contract number <span className="font-mono text-white">{piid}</span> matches more awards than one search returns, so these may not be all of them.</>}
        {ambiguous && capped && ' More may exist past the search limit.'}
        {candidates.length > 0 && candidates.length < total && ` Showing ${candidates.length} of ${total}; narrow by the parent vehicle to reach the rest.`}
      </p>
      {candidates.length === 0 ? (
        <p className="text-faint">None of the returned awards fit. Search by the parent vehicle instead.</p>
      ) : (
        <ul className="divide-y divide-hairline max-h-80 overflow-y-auto">
          {candidates.map((c) => (
            <li key={c.generatedId}>
              <button
                type="button"
                className="w-full text-left py-2 px-1 hover:bg-white/5"
                onClick={(e) => { e.stopPropagation(); onChoose(c.generatedId); }}
              >
                <div className="text-white font-medium">{c.recipient || 'Recipient not reported'}</div>
                <div className="text-faint">
                  {c.parentPiid ? <>under vehicle <span className="font-mono">{c.parentPiid}</span></> : 'standalone award'}
                  {(c.awardingSubAgency || c.awardingAgency) && <> · {c.awardingSubAgency || c.awardingAgency}</>}
                  {(c.startDate || c.endDate) && <> · {c.startDate || '?'} → {c.endDate || '?'}</>}
                  {' · '}{formatReportedAmount(c.amount)}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
