/**
 * Write-time guard for AUTOMATIC agency writes to user_notification_settings.
 *
 * An automatic write is any agency list the customer did not choose in this request:
 * Mindy's auto-seed, a workspace owner's defaults, a searched agency, the nightly
 * search aggregation, an onboarding auto-confirm. Such a write must never replace or
 * downgrade a list the customer confirmed (agencies_source = 'user_confirmed', the hard
 * agency filter of #3506).
 *
 * Two rules (#3588 review, Neon P1):
 *   1. The guard is IN THE WRITE (`agencies_source IS NULL OR <> 'user_confirmed'`), so a
 *      list confirmed between our read and our write is not touched.
 *   2. The guard is dropped ONLY when the database has no agencies_source column yet
 *      (before migration 20261216_agencies_source_provenance.sql no list can be
 *      confirmed). That must be proved by a READ failing with a Postgres missing-column error (42703).
 *      A write that fails for any other reason (a filter parse error, a permission or
 *      check-constraint error, a stale schema cache after the column exists) is reported
 *      as failed and never retried without the guard.
 *   3. A customer-facing write whose own column list is rejected with PGRST204 (the column is
 *      absent from PostgREST's schema cache) may retry without agencies_source only when
 *      isConfirmedMissingOnWrite's read probe proves it absent in Postgres (42703).
 */
import type { SupabaseClient } from '@supabase/supabase-js';

const TABLE = 'user_notification_settings';

/** Rows whose agency list was NOT confirmed by the customer (NULL included explicitly). */
export const NOT_CONFIRMED_FILTER = 'agencies_source.is.null,agencies_source.neq.user_confirmed';

type DbError = { message?: string; code?: string } | null | undefined;

/**
 * True only for a genuine Postgres "the agencies_source column does not exist" error:
 * code 42703, or (no code) the Postgres message `column ... agencies_source does not exist`.
 * NOT a missing column, so never a reason to drop the guard or provenance:
 *   - PostgREST PGRST204 / "Could not find the 'agencies_source' column ... in the schema
 *     cache": a stale cache after the column was added looks exactly like this (#3596 Neon P2);
 *   - any other error that merely names agencies_source (42501 permission, 23514 check, PGRST100).
 */
export function isMissingAgenciesSourceColumn(err: DbError): boolean {
  if (!err) return false;
  const msg = err.message || '';
  if (!msg.includes('agencies_source')) return false;
  if (err.code === '42703') return true;
  if (err.code) return false;
  return /column\s+\S*agencies_source\S*(\s+of relation\s+\S+)?\s+does not exist/i.test(msg);
}

/**
 * Write-time variant, used ONLY to decide whether a failed write may be retried without
 * agencies_source (the column-guard on a customer-facing write). A write against a column
 * PostgREST's schema cache does not know fails with PGRST204 whether the column is truly
 * absent (before the migration) or the cache is stale (after it). Only Postgres can tell:
 * a read probe of the column must itself fail with 42703. A probe that succeeds (stale
 * cache) or fails for any other reason fails CLOSED: the write is reported as failed and
 * `user_confirmed` is never silently dropped.
 */
export async function isConfirmedMissingOnWrite(sb: SupabaseClient, err: DbError): Promise<boolean> {
  if (!err) return false;
  if (isMissingAgenciesSourceColumn(err)) return true;
  if (err.code !== 'PGRST204' || !(err.message || '').includes('agencies_source')) return false;
  const probe = await sb.from(TABLE).select('agencies_source').limit(0);
  return isMissingAgenciesSourceColumn(probe.error);
}

/** What a read told us about the column: present, proved missing, or not read yet. */
export type ProvenanceColumn = 'present' | 'missing' | 'unknown';

export type AutomaticAgenciesOutcome =
  | 'written'
  | 'kept_confirmed' // the row is (or became) customer-confirmed; nothing written
  | 'no_row'
  | 'failed';

/**
 * Write an automatic agency list to one row, never over a confirmed list. Include
 * agencies_source in the patch to set it ('auto_seeded', or null to clear); leave it out
 * to keep the row's current (unconfirmed) provenance. Pass `column` when the caller's own read already selected
 * agencies_source; otherwise the helper reads it first.
 */
export async function writeAutomaticAgencies(
  sb: SupabaseClient,
  email: string,
  patch: { agencies: string[]; agencies_source?: 'auto_seeded' | null; [extra: string]: unknown },
  column: ProvenanceColumn = 'unknown',
): Promise<AutomaticAgenciesOutcome> {
  let state = column;
  if (state === 'unknown') {
    const probe = await sb.from(TABLE).select('agencies_source').eq('user_email', email).maybeSingle();
    if (probe.error) {
      if (!isMissingAgenciesSourceColumn(probe.error)) {
        console.error('[agencies-write-guard] provenance read error:', probe.error.message);
        return 'failed';
      }
      state = 'missing';
    } else {
      if (!probe.data) return 'no_row';
      if ((probe.data as { agencies_source?: unknown }).agencies_source === 'user_confirmed') return 'kept_confirmed';
      state = 'present';
    }
  }

  if (state === 'missing') {
    // Proved by a read: the column does not exist, so no list can be confirmed yet.
    const { agencies_source: _drop, ...withoutSource } = patch;
    void _drop;
    const { error, count } = await sb.from(TABLE).update(withoutSource, { count: 'exact' }).eq('user_email', email);
    if (error) {
      console.error('[agencies-write-guard] agencies write error:', error.message);
      return 'failed';
    }
    // 0 rows: the row went away after the probe read; never report a write that did not happen (#3596 Neon P3).
    return count === 0 ? 'no_row' : 'written';
  }

  const { error, count } = await sb
    .from(TABLE)
    .update(patch, { count: 'exact' })
    .eq('user_email', email)
    .or(NOT_CONFIRMED_FILTER);
  if (error) {
    // Never retry without the guard: the column exists, so confirmed lists can exist.
    console.error('[agencies-write-guard] guarded agencies write error:', error.message);
    return 'failed';
  }
  return count === 0 ? 'kept_confirmed' : 'written';
}

/**
 * Read one settings row including agencies_source. Before the migration the column does
 * not exist: the row is re-read without it and agencies_source is null (unknown = not
 * enforced, the legacy behaviour), never an error.
 */
export async function readSettingsWithAgenciesSource(
  sb: SupabaseClient,
  email: string,
  columns: string,
): Promise<{ data: Record<string, unknown> | null; error: DbError }> {
  const first = await sb.from(TABLE).select(`${columns}, agencies_source`).eq('user_email', email).maybeSingle();
  if (!isMissingAgenciesSourceColumn(first.error)) {
    return { data: (first.data as unknown as Record<string, unknown> | null) ?? null, error: first.error };
  }
  const retry = await sb.from(TABLE).select(columns).eq('user_email', email).maybeSingle();
  return {
    data: retry.data ? { ...(retry.data as unknown as Record<string, unknown>), agencies_source: null } : null,
    error: retry.error,
  };
}
