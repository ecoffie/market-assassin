/**
 * My Target List card: the Total spend + Incumbents saved when the office was tracked (2026-12-05).
 * Renders nothing for a field that is NULL (unknown, or a target saved before the columns existed) —
 * never "$0". Incumbents are the largest primes whose agency string matched the sub-agency or a
 * department (never the office); the line names what actually matched ("Department of Energy primes").
 * See src/lib/target-list/prime-match.ts.
 */
import { formatReportedAmount } from '@/lib/mindy/formatters';
import { MAX_TARGET_INCUMBENTS, type TargetIncumbent } from '@/lib/target-list/spend-incumbents';

const SHOWN_INCUMBENTS = 3;

export interface TargetSpendIncumbentsProps {
  totalSpending: number | null | undefined;
  totalSpendingWindow: string | null | undefined;
  /** What the total was measured for, e.g. "NAICS 484230". A total without it is not shown. */
  totalSpendingScope: string | null | undefined;
  incumbents: Array<TargetIncumbent | string> | null | undefined;
}

function incumbentName(i: TargetIncumbent | string): string {
  return typeof i === 'string' ? i : i?.name || '';
}

export default function TargetSpendIncumbents({ totalSpending, totalSpendingWindow, totalSpendingScope, incumbents }: TargetSpendIncumbentsProps) {
  const hasTotal = typeof totalSpending === 'number' && Number.isFinite(totalSpending) && totalSpending > 0
    && !!totalSpendingWindow && !!totalSpendingScope;
  const list = Array.isArray(incumbents)
    ? incumbents.slice(0, MAX_TARGET_INCUMBENTS).filter((i) => incumbentName(i).trim())
    : [];
  if (!hasTotal && list.length === 0) return null;

  // Name the agency the prime list actually matched, only when every entry agrees on it.
  const matchedNames = new Set(list.map((i) => (typeof i === 'string' ? '' : i?.matched_name || '')));
  const onlyName = matchedNames.size === 1 ? [...matchedNames][0] : '';
  const scopeName = onlyName ? `${onlyName} primes` : null;
  const shown = list.slice(0, SHOWN_INCUMBENTS).map(incumbentName);
  const more = list.length - shown.length;

  return (
    <div data-testid="target-spend-incumbents" className="mb-2 space-y-0.5 text-[11px] text-faint">
      {hasTotal && (
        <div data-testid="target-total-spend">
          <span className="font-semibold text-muted">Total spend:</span>{' '}
          <span className="text-ink-soft">{formatReportedAmount(totalSpending as number)}</span>
          <span>{` · ${totalSpendingWindow} · ${totalSpendingScope}`}</span>
        </div>
      )}
      {list.length > 0 && (
        <div
          data-testid="target-incumbents"
          title={`Largest primes on record${onlyName ? ` matched to ${onlyName}` : ''}, saved when you tracked this office (up to ${MAX_TARGET_INCUMBENTS}). Matched by agency name, not by this office or your NAICS.`}
        >
          <span className="font-semibold text-muted">Incumbents{scopeName ? ` (${scopeName})` : ''}:</span>{' '}
          <span className="text-ink-soft">{shown.join(' · ')}</span>
          {more > 0 && <span> (+{more})</span>}
        </div>
      )}
    </div>
  );
}
