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
