/**
 * DoD exclusion for USAspending spending_by_category rows.
 *
 * find-agencies applies "Exclude DoD" to its award sample, but target-market-research
 * also anchors rows and decides "confirmed empty" from the category roster
 * (awarding_subagency) and the department aggregate (awarding_agency), which come
 * back unfiltered — USAspending has no negation filter. Without this, a DoD-only
 * market with Exclude DoD on would get its DoD buyers added straight back.
 *
 * Measured response shapes (2026-12-05, NAICS 484230):
 *   awarding_subagency: { name: 'Department of the Army', code: 'USA',
 *                         agency_abbreviation: 'DOD', agency_slug: 'department-of-defense', ... }
 *                       { name: 'USTRANSCOM', code: null, agency_abbreviation: 'DOD', ... }
 *   awarding_agency:    { name: 'Department of Defense', code: 'DOD', agency_slug: 'department-of-defense' }
 * The parent fields identify DoD components whose own names do not say "Defense".
 */
export interface CategoryRowIdentity {
  name?: string | null;
  code?: string | null;
  agency_abbreviation?: string | null;
  agency_name?: string | null;
  agency_slug?: string | null;
}

export function isDodCategoryRow(row: CategoryRowIdentity): boolean {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  const abbr = typeof row.agency_abbreviation === 'string' ? row.agency_abbreviation : '';
  const slug = typeof row.agency_slug === 'string' ? row.agency_slug : '';
  const agencyName = typeof row.agency_name === 'string' ? row.agency_name : '';
  const name = typeof row.name === 'string' ? row.name : '';
  if (abbr.toUpperCase() === 'DOD') return true;
  if (slug.toLowerCase() === 'department-of-defense') return true;
  if (/department of defense/i.test(agencyName)) return true;
  // Department-level row: the toptier itself.
  if (/^department of defense$/i.test(name.trim())) return true;
  return false;
}

export function excludeDodRows<T extends CategoryRowIdentity>(rows: T[], excludeDOD: boolean): T[] {
  return excludeDOD ? rows.filter((r) => !isDodCategoryRow(r)) : rows;
}
