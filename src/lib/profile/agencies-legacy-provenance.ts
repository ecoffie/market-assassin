/**
 * LEGACY AGENCY LISTS: which `agencies_source IS NULL` rows are provably the customer's own.
 *
 * WHY (production audit, 2026-12-22): migration 20261216 added `agencies_source` with no
 * backfill, so every list saved before it is NULL ("provenance unknown, not enforced").
 * The hard boundary (#3506) is therefore off for the whole legacy book, including
 * customers who typed their agencies themselves and then received DoD notices.
 *
 * Treating NULL as "confirmed" would be wrong in the other direction: the same NULL rows
 * hold lists Mindy wrote (deriveAgenciesFromProfile's top-10 buyers, 192 customers share
 * ONE identical list). Enforcing those silently narrows a feed to agencies nobody chose.
 * So runtime enforcement is unchanged; this module decides, row by row, whether there is
 * positive evidence the customer wrote the list, and only then proposes the same
 * 'user_confirmed' provenance a customer save would have recorded.
 *
 * Evidence = an entry in a form Mindy's automatic writers never produce:
 *   - an onboarding/settings quick-pick chip ("VA", "DHS", "Army Corps" ...), or
 *   - a bare acronym typed into the free-text box ("DOI", "dhs", "NOAA").
 * Automatic writers emit USASpending's full names ("Federal Aviation Administration"), and
 * an agency the customer SEARCHED (captureSearchedAgency appends the searched string) is
 * an inferred preference, so an entry that matches the user's own agency searches never
 * counts as evidence.
 *
 * A list is promoted only when ALL of these hold (otherwise it stays NULL, never guessed):
 *   1. provenance is NULL and the list is non-empty;
 *   2. there is authorship evidence (above);
 *   3. every entry resolves to a known agency (an unresolved entry is silently ignored by
 *      the boundary, so promoting would narrow the feed to the resolved subset);
 *   4. the list names no DoD component (this change addresses customers who chose
 *      non-DoD agencies; a list that includes DoD is a separate, wider decision);
 *   5. the customer has not answered "show me others too" (an explicit answer outranks any
 *      inference from how the list was written).
 */
import { compileProfileAgencies, profileAgencyIdentity } from '@/lib/alerts/agency-match';

const DEFENSE = 'Department of Defense';

/** Key inside user_notification_settings.aggregated_profile written by the "confirm your target agencies" prompt. */
export const AGENCY_LIST_DECISION_KEY = 'agency_list_decision';

/** The customer answered "keep showing others too": the list stays a ranking boost and must not be promoted. */
export function keepsOtherAgencies(aggregated: unknown): boolean {
  if (!aggregated || typeof aggregated !== 'object' || Array.isArray(aggregated)) return false;
  const d = (aggregated as Record<string, unknown>)[AGENCY_LIST_DECISION_KEY];
  return !!d && typeof d === 'object' && !Array.isArray(d) && (d as Record<string, unknown>).keep_others === true;
}

/** The quick-pick chips of the onboarding wizard, alerts signup and briefing settings. */
export const ONBOARDING_AGENCY_CHIPS: readonly string[] = [
  'DHS', 'VA', 'GSA', 'DoD', 'Army Corps', 'HHS', 'DOE', 'NASA', 'DOJ', 'DOT',
];

export type LegacyPromotionReason =
  | 'customer_authored'
  | 'has_provenance'
  | 'empty_list'
  | 'no_authorship_evidence'
  | 'includes_searched' // an entry the customer searched for, so it may have been appended for them
  | 'unresolved_entries'
  | 'includes_defense'
  | 'keeps_others';

export interface LegacyPromotionPlan {
  promote: boolean;
  reason: LegacyPromotionReason;
  /** The entries that proved authorship (empty unless `customer_authored` or a later gate skipped). */
  evidence: string[];
}

export interface LegacyAgenciesRow {
  agencies: readonly unknown[] | null | undefined;
  agencies_source: string | null | undefined;
  aggregated_profile?: unknown;
}

const norm = (s: string) => s.trim().toLowerCase();

function isTypedForm(entry: string): boolean {
  const t = entry.trim();
  return ONBOARDING_AGENCY_CHIPS.includes(t) || /^[A-Za-z]{2,6}$/.test(t);
}

/**
 * DoD names the shared alias table does not map to Department of Defense: the combatant commands, the
 * National Guard Bureau, NSA (the table maps it to ODNI) and the Department of War names (no alias at all).
 * Kept HERE, not in `agency-aliases.json`: that table feeds Decision Makers, target events and discovery,
 * where mapping these to DoD widened `agencySearchKeywords('SOCOM')` from a narrow keyword to the whole
 * "Defense" department. This set only decides what the backfill must leave alone.
 */
const COMBATANT_COMMANDS = [
  'AFRICOM', 'CENTCOM', 'EUCOM', 'INDOPACOM', 'PACOM', 'NORTHCOM', 'SOUTHCOM', 'SOCOM', 'USSOCOM',
  'STRATCOM', 'TRANSCOM', 'CYBERCOM', 'SPACECOM',
];
const COMMAND_NAMES = [
  'AFRICA', 'CENTRAL', 'EUROPEAN', 'INDO PACIFIC', 'PACIFIC', 'NORTHERN', 'SOUTHERN', 'SPECIAL OPERATIONS',
  'STRATEGIC', 'TRANSPORTATION', 'CYBER', 'SPACE',
].map((n) => `${n} COMMAND`);
const DEFENSE_TERMS: ReadonlySet<string> = new Set([
  ...COMBATANT_COMMANDS,
  ...COMMAND_NAMES,
  'NGB', 'NATIONAL GUARD', 'NATIONAL GUARD BUREAU',
  'NSA', 'NATIONAL SECURITY AGENCY',
  'DOW', 'DEPARTMENT OF WAR', 'WAR DEPARTMENT',
]);

/**
 * Uppercase, drop parentheticals and punctuation and a leading "U.S."/"US"/"United States", collapse whitespace
 * and hyphens: "U.S. Africa Command (AFRICOM)" and "Africa Command" are the same key.
 */
const defenseKey = (term: string) =>
  term
    .toUpperCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[.,;:'"]/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:UNITED STATES|U S|US) /, '')
    .trim();

/** True when a list resolves to any DoD department or component (Army Corps, Navy, DISA, SOCOM, NGB, NSA, DoW ...). */
export function listIncludesDefense(list: readonly string[]): boolean {
  return list.some((term) => {
    if (DEFENSE_TERMS.has(defenseKey(term))) return true;
    const id = profileAgencyIdentity(term);
    if (!id.resolved) return false;
    if (id.toptier === DEFENSE || id.parentToptier === DEFENSE) return true;
    // An alias the shared table resolves to a command name ("Special Ops" -> U.S. Special Operations Command).
    return [...id.orgNames].some((n) => DEFENSE_TERMS.has(defenseKey(n)));
  });
}

export function planLegacyAgenciesPromotion(
  row: LegacyAgenciesRow,
  /** The customer's own agency searches (user_search_history, search_type = 'agency'). */
  agencySearches: readonly string[] = [],
): LegacyPromotionPlan {
  const skip = (reason: LegacyPromotionReason, evidence: string[] = []): LegacyPromotionPlan => ({
    promote: false,
    reason,
    evidence,
  });

  if (row.agencies_source != null) return skip('has_provenance');
  if (keepsOtherAgencies(row.aggregated_profile)) return skip('keeps_others');
  const list = (Array.isArray(row.agencies) ? row.agencies : [])
    .map((a) => String(a ?? '').trim())
    .filter(Boolean);
  if (list.length === 0) return skip('empty_list');

  const searched = new Set(agencySearches.map(norm));
  const evidence = list.filter((entry) => isTypedForm(entry) && !searched.has(norm(entry)));
  if (evidence.length === 0) return skip('no_authorship_evidence');
  // One typed entry does not vouch for the rest: search capture appends agencies the customer only searched for.
  if (list.some((entry) => searched.has(norm(entry)))) return skip('includes_searched', evidence);

  // Defense first: a list that names DoD is left alone whether or not its other entries resolve.
  if (listIncludesDefense(list)) return skip('includes_defense', evidence);

  const compiled = compileProfileAgencies(list, { agenciesSource: 'user_confirmed' });
  if (!compiled.applied || compiled.unresolvedTerms.length > 0) return skip('unresolved_entries', evidence);

  return { promote: true, reason: 'customer_authored', evidence };
}
