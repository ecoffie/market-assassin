/**
 * Exact agency-scoped statistics aggregation for `/api/mi-dashboard?mode=stats`.
 *
 * When a user has `agencies_source === 'user_confirmed'`, the agency boundary is a
 * hard constraint computed via `compileProfileAgencies` (canonical department +
 * sub-tier matching). Excluded agencies must never consume a low scan cap and cause
 * silent partial counts or a false `totalActive: 0`:
 *   - Scans matching active rows to exhaustion (advancing by actual page length and
 *     checking `count: 'exact'` on page 0).
 *   - If the hard safety ceiling (`maxScanRows`, default 100,000 — ~9x the full active
 *     SAM corpus) is ever hit before exhaustion, returns `{ complete: false, truncated: true }`
 *     so the route fails honestly (HTTP 503) instead of presenting partial counts as exact.
 */

export interface StatsScanRow {
  department: string | null;
  sub_tier: string | null;
  notice_type: string | null;
  response_deadline: string | null;
}

export interface StatsScanPageResult {
  rows: StatsScanRow[];
  exactTotal?: number | null;
  error?: unknown;
}

export type AgencyScopedStatsResult =
  | {
      complete: true;
      truncated: false;
      scannedRows: number;
      totalActive: number;
      urgentCount: number;
      typeCounts: Record<string, number>;
      agencyCounts: Record<string, number>;
    }
  | {
      complete: false;
      truncated: true;
      scannedRows: number;
      exactTotal: number | null;
    };

export const DEFAULT_STATS_PAGE_SIZE = 1000;
export const DEFAULT_MAX_STATS_SCAN = 100_000;

export async function scanAgencyScopedStats(opts: {
  fetchPage: (from: number, to: number, includeExactCount: boolean) => Promise<StatsScanPageResult>;
  matchesAgency: (department: string | null, subTier: string | null) => boolean;
  sevenDaysFromNowIso: string;
  pageSize?: number;
  maxScanRows?: number;
}): Promise<AgencyScopedStatsResult> {
  const pageSize = opts.pageSize ?? DEFAULT_STATS_PAGE_SIZE;
  const maxScanRows = opts.maxScanRows ?? DEFAULT_MAX_STATS_SCAN;

  let totalActive = 0;
  let urgentCount = 0;
  const typeCounts: Record<string, number> = {};
  const agencyCounts: Record<string, number> = {};

  let off = 0;
  let exactTotal: number | null = null;
  let exhausted = false;

  while (off < maxScanRows) {
    const isFirstPage = off === 0;
    const { rows, exactTotal: pageTotal, error } = await opts.fetchPage(
      off,
      off + pageSize - 1,
      isFirstPage,
    );
    if (error) throw error;
    if (isFirstPage && typeof pageTotal === 'number') {
      exactTotal = pageTotal;
    }
    if (!rows || rows.length === 0) {
      exhausted = true;
      break;
    }
    for (const row of rows) {
      if (!opts.matchesAgency(row.department, row.sub_tier)) continue;
      totalActive++;
      if (row.response_deadline && row.response_deadline < opts.sevenDaysFromNowIso) {
        urgentCount++;
      }
      if (row.notice_type) {
        typeCounts[row.notice_type] = (typeCounts[row.notice_type] || 0) + 1;
      }
      const dept = row.department || 'Unknown';
      agencyCounts[dept] = (agencyCounts[dept] || 0) + 1;
    }
    off += rows.length;
    if (exactTotal !== null && off >= exactTotal) {
      exhausted = true;
      break;
    }
    if (exactTotal === null && rows.length < pageSize) {
      exhausted = true;
      break;
    }
  }

  if (!exhausted) {
    return {
      complete: false,
      truncated: true,
      scannedRows: off,
      exactTotal,
    };
  }

  return {
    complete: true,
    truncated: false,
    scannedRows: off,
    totalActive,
    urgentCount,
    typeCounts,
    agencyCounts,
  };
}
