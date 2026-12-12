/**
 * How USASpending's spending_by_award / spending_by_category agency filter
 * actually works for military departments.
 *
 * Lifted from agency-spending-detail.ts (FM-U09). The military departments
 * (Army / Navy / Air Force / Space Force) are NOT toptier agencies in
 * USASpending — the only toptier defense entity is Department of Defense (097).
 * Passing "Department of the Air Force" as tier:'toptier' returns empty; the
 * same name as tier:'subtier' returns the DAF slice.
 *
 * This is a SOURCE SCHEMA fact, not a product identity claim. USSF and DAF
 * remain distinct MarketScope dimensions. When the source can only express
 * USSF as DAF-subtier, the retrieval manifest must record that the service
 * dimension was unsupported as an independent awarding-agency filter.
 */
export const DOD_SUBTIER_ALIASES: Array<{ re: RegExp; subAgency: string }> = [
  { re: /\b(navy|department of the navy|\bdon\b|navsea|navair|navsup|navfac|navwar|spawar|usmc|marine corps)\b/i, subAgency: 'Department of the Navy' },
  { re: /\b(army|department of the army|\bdoa\b|usace|army corps of engineers|acc|tacom|amc|army materiel)\b/i, subAgency: 'Department of the Army' },
  { re: /\b(air force|department of the air force|\bdaf\b|\bacc\b|afmc|aflcmc|afimsc)\b/i, subAgency: 'Department of the Air Force' },
  { re: /\b(space force|ussf)\b/i, subAgency: 'Department of the Air Force' }, // Space Force reports under DAF in USASpending
];

/**
 * Civilian USASpending awarding sub-agencies (tier:'subtier'). Kept separate from
 * DOD_SUBTIER_ALIASES so DoD publication-lag checks (freshness.ts) never misclassify
 * civilian components like U.S. Coast Guard (DHS) as DoD.
 */
export const CIVILIAN_SUBTIER_ALIASES: Array<{ re: RegExp; subAgency: string }> = [
  { re: /\b(u\.?\s*s\.?\s*coast guard|united states coast guard|coast guard|uscg)\b/i, subAgency: 'U.S. Coast Guard' },
  { re: /\b(u\.?\s*s\.?\s*customs and border protection|customs and border protection|cbp)\b/i, subAgency: 'U.S. Customs and Border Protection' },
  { re: /\b(u\.?\s*s\.?\s*immigration and customs enforcement|immigration and customs enforcement)\b/i, subAgency: 'U.S. Immigration and Customs Enforcement' },
  { re: /\b(transportation security administration|tsa)\b/i, subAgency: 'Transportation Security Administration' },
  { re: /\b(federal emergency management agency|fema)\b/i, subAgency: 'Federal Emergency Management Agency' },
  { re: /\b(cybersecurity and infrastructure security agency|cisa)\b/i, subAgency: 'Cybersecurity and Infrastructure Security Agency' },
  { re: /\b((?:u\.?\s*s\.?\s*|united states\s+)?secret service|usss)\b/i, subAgency: 'U.S. Secret Service' },
  { re: /\b((?:u\.?\s*s\.?\s*|united states\s+)?citizenship and immigration services|uscis)\b/i, subAgency: 'U.S. Citizenship and Immigration Services' },
  { re: /\b(federal aviation administration|faa)\b/i, subAgency: 'Federal Aviation Administration' },
  { re: /\b(national institutes of health|nih)\b/i, subAgency: 'National Institutes of Health' },
  { re: /\b(centers for disease control and prevention|cdc)\b/i, subAgency: 'Centers for Disease Control and Prevention' },
  { re: /\b(food and drug administration|fda)\b/i, subAgency: 'Food and Drug Administration' },
  { re: /\b(centers for medicare\s*(?:&|and)\s*medicaid services|cms)\b/i, subAgency: 'Centers for Medicare and Medicaid Services' },
  { re: /\b(federal bureau of investigation|fbi)\b/i, subAgency: 'Federal Bureau of Investigation' },
  { re: /\b(drug enforcement administration|dea)\b/i, subAgency: 'Drug Enforcement Administration' },
  { re: /\b(internal revenue service|irs)\b/i, subAgency: 'Internal Revenue Service' },
  { re: /\b(national oceanic and atmospheric administration|noaa)\b/i, subAgency: 'National Oceanic and Atmospheric Administration' },
  { re: /\b(national institute of standards and technology|nist)\b/i, subAgency: 'National Institute of Standards and Technology' },
  { re: /\b(u\.?\s*s\.?\s*forest service|forest service|usfs)\b/i, subAgency: 'Forest Service' },
  { re: /(\bnational park service\b|^\s*nps\s*$)/i, subAgency: 'National Park Service' },
  { re: /\b(bureau of land management|blm)\b/i, subAgency: 'Bureau of Land Management' },
  { re: /\b((?:u\.?\s*s\.?\s*|united states\s+)?geological survey|usgs)\b/i, subAgency: 'U.S. Geological Survey' },
];

export type UsaSpendingAwardingAgencyFilter = {
  type: 'awarding';
  tier: 'toptier' | 'subtier';
  name: string;
};

/**
 * Map a caller-supplied agency name onto the USASpending agencies[] filter.
 * Does not rewrite MarketScope identities. Callers that used a service name
 * (e.g. USSF) and received a DAF-subtier filter must put `service` on
 * unsupported_scope.
 */
export function usaSpendingAwardingAgencyFilter(
  agencyName: string,
): UsaSpendingAwardingAgencyFilter {
  const raw = agencyName.trim();
  const alias = DOD_SUBTIER_ALIASES.find((x) => x.re.test(raw))
    ?? CIVILIAN_SUBTIER_ALIASES.find((x) => x.re.test(raw));
  if (alias) {
    return { type: 'awarding', tier: 'subtier', name: alias.subAgency };
  }
  return { type: 'awarding', tier: 'toptier', name: raw };
}

/** True when the source rewrote a service/alias into a military-department subtier. */
export function usaSpendingSubtierRewrite(
  requestedName: string,
): { requested: string; consumedSubtier: string } | null {
  const raw = requestedName.trim();
  const alias = DOD_SUBTIER_ALIASES.find((x) => x.re.test(raw));
  if (!alias) return null;
  const same = raw.toLowerCase() === alias.subAgency.toLowerCase();
  if (same) return null;
  return { requested: raw, consumedSubtier: alias.subAgency };
}
