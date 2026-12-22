// Curated top-agency list for the Agency dropdown pill. `name` = clean display; `match` = the
// substring the ilike filter uses (department/awarding_agency/department_ind_agency vary in casing +
// formatting — "DEPT OF DEFENSE", "VETERANS AFFAIRS, DEPARTMENT OF" — so we match a stable keyword).
// Ranked by real opp volume (measured on sam_opportunities 2026-07-27). The Filters-panel free-text
// Agency input covers anything not in this list (long tail).
export const AGENCY_PRESETS: { name: string; match: string }[] = [
  { name: 'Department of Defense', match: 'DEFENSE' },
  { name: 'Department of Veterans Affairs', match: 'VETERANS AFFAIRS' },
  { name: 'Department of the Interior', match: 'INTERIOR' },
  { name: 'Department of Homeland Security', match: 'HOMELAND SECURITY' },
  { name: 'Department of Agriculture', match: 'AGRICULTURE' },
  { name: 'Health & Human Services', match: 'HEALTH AND HUMAN SERVICES' },
  { name: 'Department of State', match: 'STATE, DEPARTMENT' },
  { name: 'Department of Justice', match: 'JUSTICE' },
  { name: 'Department of Commerce', match: 'COMMERCE' },
  { name: 'NASA', match: 'NATIONAL AERONAUTICS' },
  { name: 'General Services Administration', match: 'GENERAL SERVICES' },
  { name: 'Department of Energy', match: 'ENERGY' },
  { name: 'Department of Transportation', match: 'TRANSPORTATION' },
  { name: 'Department of Labor', match: 'LABOR' },
  { name: 'Environmental Protection Agency', match: 'ENVIRONMENTAL PROTECTION' },
  { name: 'Department of the Treasury', match: 'TREASURY' },
];

/**
 * Presets that are NOT a cabinet department. Every other preset names one and so must be anchored to
 * that department by the discovery layer (agency-presets.unit.test.ts); a new preset has to be sorted into
 * one of the two lists.
 */
export const NON_CABINET_AGENCY_PRESET_MATCHES: readonly string[] = [
  'NATIONAL AERONAUTICS',
  'GENERAL SERVICES',
  'ENVIRONMENTAL PROTECTION',
];
