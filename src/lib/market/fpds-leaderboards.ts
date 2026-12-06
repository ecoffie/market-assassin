/**
 * FPDS leaderboards: the four spending_by_category calls behind
 * /api/usaspending/fpds-top-n, with failure kept DISTINCT from "no rows".
 *
 * Why this exists (2026-12-05, prod): USAspending dropped three of four parallel
 * sockets (`UND_ERR_SOCKET: other side closed`) for NAICS 484230. The route used the
 * non-strict fetchSpendingCategory, which turns a failed request into `[]`, so it
 * answered HTTP 200 with empty Departments + Contracting Agencies while Vendors was
 * populated, and the panel printed "No data for this NAICS + filter" under a $320M
 * market. It also cached that partial result. An upstream that did not answer is
 * UNKNOWN, never empty.
 *
 * Contract: a category is in `failed` only when the request errored (after one
 * retry). An empty array with the category absent from `failed` means USAspending
 * genuinely returned no rows.
 */
import { fetchSpendingCategory, type SpendCategory, type SpendRow } from './spend-query';

export const LEADERBOARD_CATEGORIES: readonly SpendCategory[] = [
  'awarding_agency',
  'awarding_subagency',
  'recipient',
  'funding_agency',
] as const;

export interface LeaderboardFetchResult {
  rows: Record<SpendCategory, SpendRow[]>;
  /** Categories whose request failed even after a retry. Their rows are [] and mean UNKNOWN. */
  failed: SpendCategory[];
}

export async function fetchLeaderboardCategories(
  filters: Record<string, unknown>,
  limits: Partial<Record<SpendCategory, number>>,
  defaultLimit: number,
  tag = 'fpds-top-n',
): Promise<LeaderboardFetchResult> {
  const one = async (category: SpendCategory): Promise<SpendRow[]> => {
    const limit = limits[category] ?? defaultLimit;
    try {
      return await fetchSpendingCategory(category, filters, limit, tag, { strict: true });
    } catch (firstErr) {
      // Socket resets from USAspending are transient; one retry recovers most of them.
      console.warn(`[${tag}] ${category} failed, retrying once:`, firstErr);
      return fetchSpendingCategory(category, filters, limit, tag, { strict: true });
    }
  };

  const settled = await Promise.allSettled(LEADERBOARD_CATEGORIES.map(one));
  const rows = {} as Record<SpendCategory, SpendRow[]>;
  const failed: SpendCategory[] = [];
  settled.forEach((s, i) => {
    const category = LEADERBOARD_CATEGORIES[i];
    if (s.status === 'fulfilled') {
      rows[category] = s.value;
    } else {
      console.warn(`[${tag}] ${category} failed after retry:`, s.reason);
      rows[category] = [];
      failed.push(category);
    }
  });
  return { rows, failed };
}
