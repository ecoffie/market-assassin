/**
 * Incremental SAM entity slice outcome.
 *
 * The ~910k sam_entities mirror is updated by bounded (NAICS, state) slices,
 * not a full reimport. An entities-only run must not stamp sync-decision-makers:
 * that job is the contacts pull, and a chained entity fetch was overwriting it
 * with success.
 */

export const SAM_ENTITY_JOB = 'sync-sam-entities';

export function entityPullStampsDecisionMakers(pull: string): boolean {
  return pull === 'contacts' || pull === 'both';
}

export function entitySyncOutcome(input: {
  upserted: number;
  errors: string[];
}): { success: boolean; cronOutcome: 'success' | 'error' | 'partial'; disclosure: string } {
  const disclosure = input.errors.join('; ').slice(0, 500);
  if (input.errors.length === 0) {
    return { success: true, cronOutcome: 'success', disclosure: '' };
  }
  if (input.upserted === 0) {
    return { success: false, cronOutcome: 'error', disclosure };
  }
  return { success: false, cronOutcome: 'partial', disclosure };
}

/**
 * One row per UEI for a single upsert.
 *
 * SAM's entity search can list the same UEI twice on one page. Postgres then rejects the
 * whole `ON CONFLICT (uei) DO UPDATE` batch ("cannot affect row a second time"), so the page
 * never lands. Measured in production 2026-11-30 01:04 UTC: all eight slices failed that way
 * and sam_entities.synced_at stayed at 2026-11-27. The later row wins, as it would have in a
 * second upsert.
 */
export function dedupeEntityRowsByUei<T extends { uei?: string | null }>(rows: T[]): T[] {
  const byUei = new Map<string, T>();
  for (const row of rows) {
    if (row.uei) byUei.set(row.uei, row);
  }
  return [...byUei.values()];
}

/**
 * Checkpoint fields after a slice run. A slice whose write failed keeps its error and is
 * not reported clean: `last_error` was being reset to null after a failed upsert, so the
 * checkpoint looked healthy while nothing was written.
 */
export function entitySliceCheckpoint(input: {
  done: boolean;
  nextPage: number;
  sliceError: string | null;
}): { last_page: number; status: 'complete' | 'in_progress' | 'error'; last_error: string | null } {
  if (input.sliceError) {
    return { last_page: input.nextPage, status: 'error', last_error: input.sliceError };
  }
  return {
    last_page: input.done ? 0 : input.nextPage,
    status: input.done ? 'complete' : 'in_progress',
    last_error: null,
  };
}
