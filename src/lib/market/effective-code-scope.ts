import type { MarketFilter } from './keyword-coverage';

/**
 * The NAICS / PSC codes that actually filtered a Market Research agency fetch —
 * the honest provenance for a target saved from those rows (user_target_list
 * source_naics / source_psc).
 *
 * target-market-research sends find-agencies `naicsCode: ''` and `pscCode: ''`
 * whenever a marketFilter exists, so the form's codes did NOT produce the rows:
 *   - no marketFilter          → the NAICS set was the filter (psc is '' here).
 *   - mode 'psc' / 'naics'     → those codes were the filter.
 *   - mode 'keyword_psc'       → a term-of-art PIN (EOD → 1385/1386): the pinned PSC set
 *                                IS the filter (no keyword predicate), so it is the
 *                                provenance. NAICS stays null.
 *   - other keyword modes      → the keyword was the filter. Form codes and coverage
 *                                estimates did not produce the rows → null, so My
 *                                Target List falls back to the profile instead of
 *                                enriching against an unrelated code.
 * Unused → null, never ''.
 */
export interface EffectiveCodeScope {
  naics: string | null;
  psc: string | null;
}

export function effectiveCodeScope(scope: {
  naics: string;
  psc: string;
  marketFilter: MarketFilter | null | undefined;
}): EffectiveCodeScope {
  const join = (codes: string[] | undefined) => (codes && codes.length ? codes.join(', ') : null);
  const mf = scope.marketFilter;
  if (!mf) return { naics: scope.naics.trim() || null, psc: scope.psc.trim() || null };
  if (mf.mode === 'psc' || mf.mode === 'keyword_psc') return { naics: null, psc: join(mf.psc_codes) };
  if (mf.mode === 'naics') return { naics: join(mf.naics_codes), psc: null };
  return { naics: null, psc: null };
}
