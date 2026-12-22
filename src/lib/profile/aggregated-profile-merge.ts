/**
 * Nightly aggregation owns exactly the search-derived keys of `aggregated_profile`. Everything else in that
 * JSONB belongs to the customer (agency_list_decision, typed_code_decisions, alert_mode, naics priorities, ...)
 * and must survive a re-aggregation. Replacing the whole object silently un-answers questions the customer
 * already answered.
 */
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** `derived` wins on its own keys; every other key already stored is kept. */
export function mergeSearchDerivedProfile<T extends Record<string, unknown>>(
  existing: unknown,
  derived: T,
): Record<string, unknown> {
  return { ...(isRecord(existing) ? existing : {}), ...derived };
}
