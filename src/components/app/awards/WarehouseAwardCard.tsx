'use client';

/**
 * The award from Mindy's weekly copy of USAspending, shown when live USAspending did not answer (2026-12-24).
 * Holder, amount obligated to date (never shown as a ceiling), end date and newest transaction, with the load date. Fields the copy does not have (ceiling, parent vehicle,
 * potential end date) are blank, never 0. Kept in its own file so the award drawer changes stay small.
 */
import type { WarehouseAwardResult } from '@/lib/usaspending/warehouse-award';

export type FoundWarehouseAward = Extract<WarehouseAwardResult, { state: 'found' }>;

export function isFoundWarehouseAward(v: unknown): v is FoundWarehouseAward {
  const w = v as { state?: unknown; award?: unknown } | null | undefined;
  return !!w && w.state === 'found' && !!w.award && typeof w.award === 'object';
}

// Calendar dates (YYYY-MM-DD) parse as UTC midnight: format in UTC so they don't show a day early in the US.
const fmtDate = (s?: string | null) => {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
};

// Exact dollars and cents (Eric 2026-12-24: the panel shows $1,030,118.57, not a rounded figure). Missing reads "not reported".
const fmtExactUsd = (n: number | null) =>
  n === null || !Number.isFinite(n)
    ? 'not reported'
    : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function WarehouseAwardCard({
  warehouse,
  onRetry,
  fallbackUrl,
  className = '',
}: {
  warehouse: FoundWarehouseAward;
  onRetry?: () => void;
  fallbackUrl?: string;
  className?: string;
}) {
  const a = warehouse.award;
  const buyer = [a.awardingSubAgency || a.awardingAgency, a.awardingOffice].filter(Boolean).join(' · ');
  return (
    <div className={`rounded-lg border border-hairline bg-ground-deep/50 p-4 ${className}`} data-testid="award-warehouse">
      <div className="text-[11px] text-amber-300" data-testid="award-warehouse-label">{warehouse.label}</div>
      <div className="mt-2 grid grid-cols-2 md:grid-cols-4 gap-4">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-faint">Holder</div>
          <div className="text-sm font-medium text-white break-words" data-testid="award-warehouse-holder">{a.recipientName ?? 'not reported'}</div>
          {a.recipientUei && <div className="text-[10px] text-faint">UEI {a.recipientUei}</div>}
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-faint" data-testid="award-warehouse-amount-label">Obligated to date</div>
          <div className="text-sm font-semibold text-emerald-300" data-testid="award-warehouse-amount">{fmtExactUsd(a.obligated)}</div>
          <div className="text-[10px] text-faint" data-testid="award-warehouse-amount-caption">not the ceiling; the ceiling isn’t in Mindy’s copy</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-faint">Current end date</div>
          <div className="text-sm font-medium text-white" data-testid="award-warehouse-end">{fmtDate(a.popEnd) ?? 'not reported'}</div>
          <div className="text-[10px] text-faint">{a.popStart ? `started ${fmtDate(a.popStart)} · ` : ''}end with options not in Mindy’s copy</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-faint">Newest transaction</div>
          <div className="text-sm font-medium text-white" data-testid="award-warehouse-last-action">{fmtDate(a.lastActionDate) ?? 'not reported'}</div>
          <div className="text-[10px] text-faint">the amount is as of this date</div>
        </div>
      </div>
      <div className="mt-2 text-[11px] text-faint">
        <span className="uppercase tracking-wider text-[10px]">Buyer</span> <span className="text-white">{buyer || 'not reported'}</span>
      </div>
      {a.description && <div className="mt-2 text-[11px] text-faint">{a.description}</div>}
      {warehouse.note && <div className="mt-2 text-[11px] text-amber-300" data-testid="award-warehouse-note">{warehouse.note}</div>}
      <div className="mt-2 text-[11px] text-faint">
        {onRetry && <button type="button" className="text-amber-400 hover:text-amber-300" onClick={(e) => { e.stopPropagation(); onRetry(); }}>Try USAspending again</button>}
        {fallbackUrl && <>{onRetry ? ' · ' : ''}<a href={fallbackUrl} target="_blank" rel="noreferrer" className="text-amber-400 hover:text-amber-300" onClick={(e) => e.stopPropagation()}>Look it up on USASpending ↗</a></>}
      </div>
    </div>
  );
}
