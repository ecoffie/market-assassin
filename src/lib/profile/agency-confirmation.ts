/**
 * "Only these agencies, or others too?": the question only the customer can answer.
 *
 * A saved agency list is a hard boundary only when agencies_source = 'user_confirmed'. Lists saved before
 * that column existed are NULL: the customer may have typed them, or Mindy may have filled them in (a derived
 * list, a searched agency, workspace defaults). Nothing in the row says which, so nobody else may decide:
 *   - "only these"     → that exact list becomes 'user_confirmed'
 *   - "others too"     → the list stays a ranking boost, and the answer is remembered so we don't ask again
 * Until they answer, nothing changes.
 */
import { AGENCY_LIST_DECISION_KEY } from '@/lib/profile/agencies-legacy-provenance';
import { compileProfileAgencies } from '@/lib/alerts/agency-match';

/** Key inside user_notification_settings.aggregated_profile. Merge-preserving like typed_code_decisions. */
export { AGENCY_LIST_DECISION_KEY };

export interface AgencyConfirmOffer {
  /** The stored list, exactly. The confirm request sends it back, so a list that changed is never confirmed. */
  agencies: string[];
  /** Entries the filter can enforce. */
  recognized: string[];
  /** Entries matching no known agency: the filter ignores them, so the customer has to be told. */
  unrecognized: string[];
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x ?? '')).filter((x) => x.trim()) : []);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The customer already said "show me others too". */
export function keepsOtherAgencies(aggregated: unknown): boolean {
  const d = isRecord(aggregated) ? aggregated[AGENCY_LIST_DECISION_KEY] : null;
  return isRecord(d) && d.keep_others === true;
}

export function mergeKeepOtherAgencies(aggregated: unknown, at: string): Record<string, unknown> {
  return { ...(isRecord(aggregated) ? aggregated : {}), [AGENCY_LIST_DECISION_KEY]: { keep_others: true, updated_at: at } };
}

/** What to ask, or null when there is nothing to ask. */
export function agencyConfirmOffer(
  row: { agencies?: unknown; agencies_source?: unknown; aggregated_profile?: unknown } | null | undefined,
): AgencyConfirmOffer | null {
  if (!row || row.agencies_source != null || keepsOtherAgencies(row.aggregated_profile)) return null;
  const agencies = strings(row.agencies);
  const boundary = compileProfileAgencies(agencies, { agenciesSource: 'user_confirmed' });
  // Nothing recognizable: "only these" could not be enforced, so offering it would be a promise we break.
  if (!boundary.applied) return null;
  const unrecognized = new Set(boundary.unresolvedTerms);
  return {
    agencies,
    recognized: agencies.filter((a) => !unrecognized.has(a.trim())),
    unrecognized: agencies.filter((a) => unrecognized.has(a.trim())),
  };
}

export function sameAgencyList(a: unknown, b: unknown): boolean {
  const x = strings(a);
  const y = strings(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}
