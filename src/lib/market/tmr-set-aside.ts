/**
 * Set-Aside $ for one Target Market Research row — or `null` when it was never
 * established. `null` renders as "—"; it must never be coerced to `$0`
 * (CLAUDE.md Bug Prevention Rule #11: unknown is not zero).
 *
 * WHY THIS EXISTS (measured 2026-12-05, NAICS 484230/484220/484110):
 * 88 of 108 rows reported Set-Aside $0. Every OFFICE-level row was zeroed by
 * `isSpecificSetAside`, which tested `Boolean(veteranStatus)` — and the panel's
 * form default is the literal string "Not Applicable", which is truthy. So the
 * general Small Business search was treated as a narrow socioeconomic search and
 * every office fell to the "0 when the category pass has no entry" branch. The
 * Free view (first 10 rows, all DoD/Army offices) therefore showed $0 on every row.
 *
 * Simply un-zeroing those rows would be worse: the office-level number from
 * find-agencies is not a set-aside figure for most offices —
 *   - FPDS-replacement DoD office rows carry raw `obligatedAmount` (no set-aside
 *     filter at all — `mapFPDSToAgencies`),
 *   - static-expanded DoD commands are a weighted split of a parent figure
 *     (`expandGenericDoDAgency`),
 *   - sampled office rows can come from a pass find-agencies BROADENED past the
 *     set-aside filter ("Removing set-aside restrictions entirely").
 * There is no per-office authoritative set-aside source in this route, so an
 * office row's set-aside is NOT ESTABLISHED.
 *
 * Rollup rows use the authoritative spending_by_category set-aside pass
 * (server-filtered by the set-aside codes). An absent key there is a genuine 0
 * only when (a) the pass actually ran and succeeded, (b) its response was not
 * truncated at the page limit, and (c) the row's key is itself a sub-agency key
 * from that same category (the `cat:` anchored rows). A department-level row
 * whose name is not a sub-agency key cannot be proven absent, so it is unknown.
 */
export interface TmrSetAsideInput {
  /** The row names a specific contracting office (not a sub-agency/department rollup). */
  isOfficeLevel: boolean;
  /**
   * The row's established parent total (`null` when not established, e.g. set-aside-only buyers
   * outside the top-100 total pass). A subset can never exceed the whole: when both are known and
   * `categorySetAside > totalSpending`, the inconsistency is logged and resolved as `null` (unknown).
   */
  totalSpending: number | null;
  /** Value from the set-aside category pass for this row's key; undefined = absent, finite number = reported. */
  categorySetAside: number | undefined;
  /** The set-aside category pass ran and returned HTTP 200. */
  passEstablished: boolean;
  /** The pass returned fewer rows than its page limit, so absence is meaningful. */
  passComplete: boolean;
  /** The row's key comes from the same awarding_subagency category (absence can mean 0). */
  keyIsCategoryKey: boolean;
  /** Optional buyer identifier included in inconsistency warnings. */
  buyerLabel?: string;
}

export function resolveTmrSetAside(input: TmrSetAsideInput): number | null {
  if (input.isOfficeLevel) return null;
  if (!input.passEstablished) return null;
  // Distinguish a REPORTED non-positive obligation (0 or net deobligation < 0) from an
  // absent result (undefined). When USAspending explicitly reported an amount for this
  // buyer, <= 0 is an established $0 net set-aside even on a truncated/non-category pass.
  if (typeof input.categorySetAside === 'number' && Number.isFinite(input.categorySetAside)) {
    if (input.categorySetAside <= 0) return 0;
    // Set-aside spend can NEVER exceed its parent total. When the data says otherwise,
    // log the inconsistency and return unknown (`null`) — never clamp to 100% and never
    // return a set-aside larger than the total it belongs to (Issue #3173).
    if (
      typeof input.totalSpending === 'number'
      && Number.isFinite(input.totalSpending)
      && input.totalSpending >= 0
      && input.categorySetAside > input.totalSpending
    ) {
      console.warn(
        `[tmr-set-aside] inconsistent set-aside spend exceeds parent total (${input.buyerLabel || 'unknown buyer'}): setAside=${input.categorySetAside} > total=${input.totalSpending} — treating as unknown`,
      );
      return null;
    }
    return input.categorySetAside;
  }
  return input.passComplete && input.keyIsCategoryKey ? 0 : null;
}

export type TotalSpendStatus = 'verified' | 'sampled' | 'unverified' | 'unknown';

export interface PopupSpendRow {
  id?: string;
  name?: string;
  contractingOffice?: string;
  totalSpending?: number | null;
  savedTotalSpending?: number | null;
  sampledTotalSpending?: number | null;
  setAsideSpending?: number | null;
  totalSpendingBasis?: 'office_sampled' | 'agency_category' | 'agency_sampled' | null;
  snapshot_has_total?: boolean;
  spend_scope_label?: string | null;
  /** True when spending was distributed by a static formula rather than sampled from awards. */
  isEstimated?: boolean;
}

export interface ClassifiedTotalSpend {
  amount: number | null;
  status: TotalSpendStatus;
}

const finitePositive = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;

const finiteNonNegative = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

/**
 * Classify both the displayed Total Spend amount AND its honest provenance status for the
 * Market Research pop-ups (AgencyDrawer + StartTrackingModal):
 * - `verified`   — authoritative `agency_category` tier total (`savedTotalSpending`).
 * - `sampled`    — genuinely sampled from awards (`office_sampled` without `isEstimated`,
 *                  or `agency_sampled` with a positive `sampledTotalSpending`).
 * - `unverified` — figure whose provenance is unverified (missing/null `totalSpendingBasis`
 *                  or formula-estimated `isEstimated: true`); must NEVER be labeled as a sample.
 * - `unknown`    — no established total (`null`, renders "—").
 */
export function classifyTotalSpending(row: PopupSpendRow): ClassifiedTotalSpend {
  if (row.isEstimated === true) {
    const est = finitePositive(row.totalSpending) ?? finitePositive(row.sampledTotalSpending);
    return est !== null ? { amount: est, status: 'unverified' } : { amount: null, status: 'unknown' };
  }

  if (row.totalSpendingBasis === 'agency_category') {
    if (row.savedTotalSpending === null) {
      return { amount: null, status: 'unknown' };
    }
    const verified = finiteNonNegative(row.savedTotalSpending);
    if (verified !== null) return { amount: verified, status: 'verified' };
    if (row.savedTotalSpending === undefined) {
      const fallback = finiteNonNegative(row.totalSpending);
      if (fallback !== null) return { amount: fallback, status: 'verified' };
      if (row.totalSpending === null) return { amount: null, status: 'unknown' };
      // Metadata-only hint call (no amount fields provided) with verified basis.
      return { amount: null, status: 'verified' };
    }
    return { amount: null, status: 'unknown' };
  }

  if (row.totalSpendingBasis === 'agency_sampled') {
    const sampled = finitePositive(row.sampledTotalSpending);
    return sampled !== null ? { amount: sampled, status: 'sampled' } : { amount: null, status: 'unknown' };
  }

  if (row.totalSpendingBasis === 'office_sampled') {
    const sampled = finitePositive(row.sampledTotalSpending) ?? finitePositive(row.totalSpending);
    if (sampled !== null) return { amount: sampled, status: 'sampled' };
    if (row.totalSpending === undefined && row.sampledTotalSpending === undefined) {
      return { amount: null, status: 'sampled' };
    }
    return { amount: null, status: 'unknown' };
  }

  // Missing / null / unrecognized basis: never label as sampled or verified.
  const amount = finitePositive(row.savedTotalSpending) ?? finitePositive(row.totalSpending);
  if (amount !== null) return { amount, status: 'unverified' };
  return { amount: null, status: 'unknown' };
}

/**
 * Total Spend shown in the drawer and the Start Tracking modal:
 * - Rollup with an established tier total (`savedTotalSpending != null`): that tier amount
 *   (matches what Track saves).
 * - Rollup whose tier/parent check rejected the merged category total (`totalSpendingBasis === 'agency_sampled'`):
 *   ONLY the row's own award sample (`sampledTotalSpending`) when positive, or `null` ("—", unknown)
 *   when unsampled — never the rejected merged category total (`totalSpending`) labelled as sampled.
 * - Office rows (`office_sampled`) or legacy rows without a basis: positive `totalSpending`, or `null`.
 */
export function displayTotalSpending(row: PopupSpendRow): number | null {
  return classifyTotalSpending(row).amount;
}

export interface ReconciledPopupSpend {
  totalSpending: number | null;
  totalStatus: TotalSpendStatus;
  setAsideSpending: number | null;
  setAsideInconsistent: boolean;
}

/**
 * Reconcile Total Spending and Set-Aside Spending for Market Research pop-ups (AgencyDrawer
 * and StartTrackingModal). Set-aside spend can NEVER exceed its parent total: when the data
 * says otherwise, log the inconsistency and present set-aside as unknown (`null` → "—"),
 * never displaying both numbers side-by-side (Issue #3173).
 */
export function reconcilePopupSpend(row: PopupSpendRow): ReconciledPopupSpend {
  const { amount: totalSpending, status: totalStatus } = classifyTotalSpending(row);
  const rawSetAside =
    typeof row.setAsideSpending === 'number' && Number.isFinite(row.setAsideSpending)
      ? row.setAsideSpending
      : null;

  const parentBound =
    totalSpending !== null
      ? totalSpending
      : (row.totalSpending === 0 && row.totalSpendingBasis !== 'agency_sampled' ? 0 : null);

  if (parentBound !== null && rawSetAside !== null && rawSetAside > parentBound) {
    const buyer = row.contractingOffice || row.name || row.id || 'unknown buyer';
    console.warn(
      `[market-research] inconsistent spend in pop-up (${buyer}): setAsideSpending=${rawSetAside} exceeds totalSpending=${parentBound} (basis=${row.totalSpendingBasis ?? 'unverified'}) — showing set-aside as unknown`,
    );
    return {
      totalSpending,
      totalStatus,
      setAsideSpending: null,
      setAsideInconsistent: true,
    };
  }

  return {
    totalSpending,
    totalStatus,
    setAsideSpending: rawSetAside,
    setAsideInconsistent: false,
  };
}

/**
 * Read a client-supplied set-aside amount for persistence WITHOUT inventing a 0.
 * null / undefined / '' / non-numeric → null (unknown); a finite number (or
 * numeric string) → that number. `user_target_list.set_aside_spending` is
 * NUMERIC, nullable (verified live 2026-12-05: is_nullable=YES, default 0), so an
 * explicit null stores NULL and the target list renders nothing rather than "$0".
 */
export function toNullableAmount(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Validate one spending_by_category response before any of it is trusted.
 *
 * An HTTP 200 is not data: `results` missing/null used to become `[]`, which was
 * then marked COMPLETE — so every category-anchored row rendered a verified $0
 * with nothing received. This returns `null` (= pass NOT established) unless
 * `results` is a real array whose every entry has a string name and a finite
 * numeric amount. `complete` is true only when the response is provably the
 * whole population: fewer rows than the page limit AND the server did not say
 * there is another page.
 */
export interface ParsedCategoryRow {
  name: string;
  amount: number;
  code?: string | null;
  agency_abbreviation?: string | null;
  agency_name?: string | null;
  agency_slug?: string | null;
}

export function parseCategoryPass(
  json: unknown,
  limit: number,
): { results: ParsedCategoryRow[]; complete: boolean } | null {
  if (!json || typeof json !== 'object') return null;
  const body = json as { results?: unknown; page_metadata?: { hasNext?: unknown } };
  if (!Array.isArray(body.results)) return null;
  const results: ParsedCategoryRow[] = [];
  for (const r of body.results) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
    const rec = r as Record<string, unknown>;
    const { name, amount } = rec;
    if (typeof name !== 'string' || !name.trim() || typeof amount !== 'number' || !Number.isFinite(amount)) return null;
    const row: ParsedCategoryRow = { name, amount };
    if (typeof rec.code === 'string') row.code = rec.code;
    if (typeof rec.agency_abbreviation === 'string') row.agency_abbreviation = rec.agency_abbreviation;
    if (typeof rec.agency_name === 'string') row.agency_name = rec.agency_name;
    if (typeof rec.agency_slug === 'string') row.agency_slug = rec.agency_slug;
    results.push(row);
  }
  const hasNext = body.page_metadata?.hasNext === true;
  return { results, complete: results.length < limit && !hasNext };
}
