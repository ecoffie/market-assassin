import { normalizeAgencyKey } from '@/lib/gov-contacts/agency-key';

/**
 * Null-safe ranking for the Market Research "Set-Aside $" lens.
 *
 * `metric_top_spending` is the row's set-aside $ for a NAICS search, or the
 * keyword-grounded TOTAL for a keyword search. For a NAICS search it is `null`
 * when the set-aside was never established (every office-level row — see
 * src/lib/market/tmr-set-aside.ts). Unknown must never be ranked or displayed as
 * $0 (Bug Prevention Rule #11; docs/agents/data-integrity.md "no source ≠ zero").
 */
export interface TopSpendingRow {
  metric_top_spending: number | null;
}

/** Descending by metric_top_spending; unknown (null) always sorts after every measured value. */
export function compareTopSpendingDesc(a: TopSpendingRow, b: TopSpendingRow): number {
  const av = a.metric_top_spending;
  const bv = b.metric_top_spending;
  if (av === null && bv === null) return 0;
  if (av === null) return 1;
  if (bv === null) return -1;
  return bv - av;
}

/**
 * Inputs for the Small Business Mix donut, from ONE matching row set.
 *
 * The weighted small-business amount and its denominator are both summed over
 * rows whose set-aside $ is ESTABLISHED. A row with `setAsideSpending: null`
 * contributes to neither (it is not $0). `status` says what the result means:
 *   - 'complete'    — every row is measured AND the caller has evidence of full
 *                     coverage (`fullCoverage`: the API was not row-limited and the
 *                     set-aside category pass was complete): a market-wide figure.
 *   - 'subset'      — anything less: the figure covers `measuredRows` of
 *                     `totalRows` and must be labeled as a subset.
 *   - 'unavailable' — no row is measured: there is no figure, and the caller must
 *                     NOT substitute another source (e.g. SAT spending).
 * A row whose SBA share is unknown (`shareFor` returns null — no goaling match)
 * is excluded from BOTH sums, never counted as a measured 0%.
 */
export interface SmallBusinessMix {
  status: 'complete' | 'subset' | 'unavailable';
  weighted: number;
  base: number;
  measuredRows: number;
  totalRows: number;
}

export function smallBusinessMix<T extends { setAsideSpending: number | null }>(
  rows: readonly T[],
  shareFor: (row: T) => number | null,
  opts: { fullCoverage: boolean },
): SmallBusinessMix {
  let weighted = 0;
  let base = 0;
  let measuredRows = 0;
  for (const r of rows) {
    const v = r.setAsideSpending;
    const share = shareFor(r);
    if (v === null || !Number.isFinite(v) || share === null || !Number.isFinite(share)) continue;
    measuredRows += 1;
    weighted += v * share;
    base += v;
  }
  const status = measuredRows === 0
    ? 'unavailable'
    : (measuredRows === rows.length && opts.fullCoverage) ? 'complete' : 'subset';
  return { status, weighted, base, measuredRows, totalRows: rows.length };
}

/**
 * The Biggest Spender winner on the set-aside lens: the row with the largest
 * MEASURED, positive metric_top_spending. Unknown rows are excluded (they are not
 * "$0"), and a verified $0 is not spend — so when nothing has measured spend the
 * card shows no winner instead of crowning the first row at "$0".
 * `eligible` lets a caller narrow the field (e.g. civilians only).
 */
export function pickTopSpending<T extends TopSpendingRow>(
  rows: readonly T[],
  eligible: (row: T) => boolean = () => true,
): T | undefined {
  let best: T | undefined;
  for (const r of rows) {
    const v = r.metric_top_spending;
    if (v === null || !Number.isFinite(v) || v <= 0 || !eligible(r)) continue;
    if (!best || v > (best.metric_top_spending as number)) best = r;
  }
  return best;
}

export interface ChartRowSource<T> {
  rows: T[];
  setAsideFullCoverage: boolean;
}

/**
 * Select the active chart population AND its matching set-aside coverage flag
 * from the SAME TMR response (AgencyTable when populated, else bootstrap).
 * Never certify AgencyTable's rows with bootstrap's `set_aside_complete` flag.
 */
export function selectChartRowSource<T>(
  tableSource: ChartRowSource<T>,
  bootstrapSource: ChartRowSource<T>,
): ChartRowSource<T> {
  return tableSource.rows.length > 0 ? tableSource : bootstrapSource;
}

export interface SatFallbackRow {
  id?: string;
  name?: string;
  subAgency?: string;
  parentAgency?: string;
  satSpending?: number | null;
  coveredByRollup?: boolean;
  isRollup?: boolean;
  /** Server provenance: true when this rollup's satSpending came from an established SAT pass/sample. */
  satEstablished?: boolean;
}

/**
 * Sum SAT spend across the displayed chart rows without double-counting OR
 * dropping offices whose rollup was cut (e.g. Free top-10) or whose SAT pass
 * failed (`satEstablished === false`).
 *
 * A `coveredByRollup` office is suppressed ONLY when a matching rollup row with
 * established SAT is actually present in `rows`.
 */
export function satFallbackTotal(rows: readonly SatFallbackRow[]): number {
  const establishedRollupKeys = new Set<string>();
  for (const r of rows) {
    if (r.coveredByRollup) continue;
    const isRollup = r.isRollup === true || (r.isRollup === undefined && Boolean(r.id?.startsWith('cat:')));
    if (!isRollup) continue;
    const hasEstablishedSat = r.satEstablished !== undefined
      ? r.satEstablished
      : (typeof r.satSpending === 'number' && Number.isFinite(r.satSpending) && r.satSpending > 0);
    if (!hasEstablishedSat) continue;
    for (const cand of [r.subAgency, r.parentAgency, r.name]) {
      const k = normalizeAgencyKey(cand || '');
      if (k) establishedRollupKeys.add(k);
    }
  }

  let total = 0;
  for (const r of rows) {
    if (r.coveredByRollup) {
      const officeSubKey = normalizeAgencyKey(r.subAgency || '');
      if (officeSubKey && establishedRollupKeys.has(officeSubKey)) continue;
    }
    if (typeof r.satSpending === 'number' && Number.isFinite(r.satSpending) && r.satSpending > 0) {
      total += r.satSpending;
    }
  }
  return total;
}
