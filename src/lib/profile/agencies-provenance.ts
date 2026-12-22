/**
 * AGENCIES PROVENANCE — distinguish customer-chosen target agencies from Mindy's auto-seed.
 *
 * Mirrors src/lib/profile/naics-provenance.ts:
 *   - 'user_confirmed': the customer explicitly chose or edited their target agencies
 *     (hard agency filter applies).
 *   - 'auto_seeded': Mindy auto-filled top buying agencies (deriveAgenciesFromProfile
 *     or onboarding auto-confirm) — keep soft ranking boost; NOT enforced.
 *   - null / undefined: provenance unknown (historical row written before this column
 *     existed, or pre-migration read) — NOT enforced (keeps soft ranking boost).
 *
 * Rules on a user save:
 *   - Changing the agency list to a non-empty set -> 'user_confirmed'.
 *   - Re-sending the UNCHANGED list (e.g. saving frequency or keywords on the preferences
 *     page while the form posts back existing agencies) -> undefined (leave provenance
 *     untouched so an unrelated save never upgrades 'auto_seeded' to 'user_confirmed').
 *   - Clearing the list to empty -> null.
 */

export type AgenciesProvenance = 'user_confirmed' | 'auto_seeded';

function agencySetKey(agencies: readonly unknown[] | null | undefined): string {
  return [
    ...new Set(
      (agencies || [])
        .map((a) => String(a ?? '').trim().toLowerCase())
        .filter(Boolean),
    ),
  ]
    .sort()
    .join('\u0000');
}

/** True only when the row is explicitly recorded as auto-seeded by Mindy. */
export function isAutoSeededAgencies(source: string | null | undefined): boolean {
  return source === 'auto_seeded';
}

/**
 * Hard agency filtering applies ONLY when provenance is explicitly 'user_confirmed'.
 * NULL, undefined (unknown provenance), and 'auto_seeded' all keep soft-boost behavior.
 */
export function shouldEnforceAgencyFilter(source: string | null | undefined): boolean {
  return source === 'user_confirmed';
}

/**
 * Provenance to write alongside a user-initiated target-agency write.
 * `undefined` = leave `agencies_source` untouched (the set did not change).
 */
export function agenciesSourceForUserWrite(
  next: readonly unknown[] | null | undefined,
  previous: readonly unknown[] | null | undefined,
): AgenciesProvenance | null | undefined {
  const nextKey = agencySetKey(next);
  if (nextKey === agencySetKey(previous)) return undefined;
  if (!nextKey) return null;
  return 'user_confirmed';
}

/**
 * Agency fields for a write that fills a profile from someone else's defaults (e.g. a
 * workspace owner's default agencies seeded into a member's row). The member did not
 * choose these, so they are 'auto_seeded' (soft boost only). A list the member already
 * confirmed is never overwritten. Returns {} when agencies must be left untouched.
 */
export function agenciesForDefaultsSeed(
  defaults: readonly string[] | null | undefined,
  current: { agencies?: unknown[] | null; agencies_source?: string | null } | null | undefined,
): { agencies?: string[]; agencies_source?: AgenciesProvenance } {
  if (current?.agencies_source === 'user_confirmed') return {};
  const list = (defaults || []).map((a) => String(a ?? '').trim()).filter(Boolean);
  if (list.length === 0) return {};
  return { agencies: list, agencies_source: 'auto_seeded' };
}

/**
 * The target agencies a profile READER should use (briefing prompts, web intelligence,
 * research prefill). A customer-confirmed list is the customer's own and always wins:
 * search-derived agencies in aggregated_profile are signal, never a replacement for it
 * (#3588 review). Unconfirmed rows keep the legacy order: aggregated_profile.agencies
 * when present, else the stored list.
 */
export function profileTargetAgencies(row: {
  agencies?: unknown;
  agencies_source?: unknown;
  aggregated_profile?: unknown;
} | null | undefined): string[] {
  const toList = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x)) : []);
  if (!row) return [];
  if (shouldEnforceAgencyFilter(typeof row.agencies_source === 'string' ? row.agencies_source : null)) {
    return toList(row.agencies);
  }
  const aggregated = row.aggregated_profile && typeof row.aggregated_profile === 'object'
    ? (row.aggregated_profile as Record<string, unknown>).agencies
    : undefined;
  return toList(aggregated || row.agencies);
}
