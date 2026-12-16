/**
 * AGENCIES PROVENANCE — distinguish customer-chosen target agencies from Mindy's auto-seed.
 *
 * Mirrors src/lib/profile/naics-provenance.ts:
 *   - 'user_confirmed': the customer explicitly chose or edited their target agencies.
 *   - 'auto_seeded': Mindy auto-filled top buying agencies (deriveAgenciesFromProfile)
 *     when the profile was saved without agencies.
 *   - null / undefined: historical row written before this column existed (cannot be
 *     proven auto-seeded from the row alone) — treated as chosen so existing customer
 *     agency filters keep working.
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
 * Hard agency filtering applies ONLY to customer-chosen lists (and legacy NULL rows
 * that cannot be proven auto-seeded). Auto-seeded lists keep soft-boost behavior.
 */
export function shouldEnforceAgencyFilter(source: string | null | undefined): boolean {
  return !isAutoSeededAgencies(source);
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
