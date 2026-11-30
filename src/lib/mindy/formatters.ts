export function formatMindyCurrency(value?: number | null, emptyValue = '$0'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return emptyValue;
  if (value === 0) return emptyValue;

  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  const compact = (divisor: number, suffix: string) => {
    const formatted = (abs / divisor).toFixed(1).replace(/\.0$/, '');
    return `${sign}$${formatted}${suffix}`;
  };

  if (abs >= 1_000_000_000_000) return compact(1_000_000_000_000, 'T');
  if (abs >= 1_000_000_000) return compact(1_000_000_000, 'B');
  if (abs >= 1_000_000) return compact(1_000_000, 'M');
  if (abs >= 1_000) return compact(1_000, 'K');

  return `${sign}$${Math.round(abs).toLocaleString()}`;
}

/**
 * An amount USASpending may omit. null/undefined/non-finite means NOT REPORTED, which is never "$0"
 * (CLAUDE.md rule 5: unknown is never zero). A real number, including a genuine 0, formats as currency.
 * formatMindyCurrency alone cannot do this: it maps both null AND 0 to the same emptyValue.
 */
export function formatReportedAmount(value?: number | null, notReported = 'not reported'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return notReported;
  return value === 0 ? '$0' : formatMindyCurrency(value);
}

/**
 * An award ceiling from /api/app/award-detail. The API reports a missing ceiling as `ceiling: 0` with
 * `ceilingSource: 'not_reported'` (src/lib/usaspending/award-detail.ts resolveAwardCeiling). That is
 * "not reported", never "$0" (CLAUDE.md rule 5). A ceiling from a real source, including a genuine 0, formats.
 */
export function formatAwardCeiling(ceiling?: number | null, ceilingSource?: string | null, notReported = 'not reported'): string {
  if (ceilingSource === 'not_reported') return notReported;
  return formatReportedAmount(ceiling, notReported);
}
