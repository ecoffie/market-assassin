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
  /** The row's own total (a subset can never exceed the whole). */
  totalSpending: number;
  /** Value from the set-aside category pass for this row's key; undefined = absent, finite number = reported. */
  categorySetAside: number | undefined;
  /** The set-aside category pass ran and returned HTTP 200. */
  passEstablished: boolean;
  /** The pass returned fewer rows than its page limit, so absence is meaningful. */
  passComplete: boolean;
  /** The row's key comes from the same awarding_subagency category (absence can mean 0). */
  keyIsCategoryKey: boolean;
}

export function resolveTmrSetAside(input: TmrSetAsideInput): number | null {
  if (input.isOfficeLevel) return null;
  if (!input.passEstablished) return null;
  // Distinguish a REPORTED non-positive obligation (0 or net deobligation < 0) from an
  // absent result (undefined). When USAspending explicitly reported an amount for this
  // buyer, <= 0 is an established $0 net set-aside even on a truncated/non-category pass.
  if (typeof input.categorySetAside === 'number' && Number.isFinite(input.categorySetAside)) {
    if (input.categorySetAside <= 0) return 0;
    return input.totalSpending > 0 ? Math.min(input.totalSpending, input.categorySetAside) : input.categorySetAside;
  }
  return input.passComplete && input.keyIsCategoryKey ? 0 : null;
}

/**
 * Total Spend shown in the drawer and the Start Tracking modal:
 * - Rollup with an established tier total (`savedTotalSpending != null`): that tier amount
 *   (matches what Track saves).
 * - Rollup whose tier/parent check rejected the merged category total (`totalSpendingBasis === 'agency_sampled'`):
 *   ONLY the row's own award sample (`sampledTotalSpending`) when positive, or `null` ("—", unknown)
 *   when unsampled — never the rejected merged category total (`totalSpending`) labelled as sampled.
 * - Office rows (`office_sampled`) or legacy rows without a basis: `totalSpending`.
 */
export function displayTotalSpending(row: {
  totalSpending?: number | null;
  savedTotalSpending?: number | null;
  sampledTotalSpending?: number | null;
  totalSpendingBasis?: 'office_sampled' | 'agency_category' | 'agency_sampled' | null;
}): number | null {
  if (row.savedTotalSpending != null) return row.savedTotalSpending;
  if (row.totalSpendingBasis === 'agency_sampled') {
    return typeof row.sampledTotalSpending === 'number'
      && Number.isFinite(row.sampledTotalSpending)
      && row.sampledTotalSpending > 0
      ? row.sampledTotalSpending
      : null;
  }
  return typeof row.totalSpending === 'number' && Number.isFinite(row.totalSpending)
    ? row.totalSpending
    : null;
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
