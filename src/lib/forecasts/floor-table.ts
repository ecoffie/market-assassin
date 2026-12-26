/**
 * Is the publisher floor table confirmed absent (its migration not yet applied)? A pure, read-only check on a database
 * error, shared by the daily-sync writer guard and the backfill path. It never reads or moves a floor, so the sync path
 * may import it (the floor-changing module stays out of every sync/ingest import graph).
 */
export type DbError = { code?: string | null; message?: string | null };

/** The floor table itself, quoted as PostgREST/Postgres name it — never forecast_publisher_alert_floor_log. */
const FLOOR_TABLE_QUOTED = /["'](?:public\.)?forecast_publisher_alert_floor["']/;

/**
 * The floor table does not exist: 20260924_saved_search_forecast_watermark.sql is not applied.
 * Confirmed absence only: an undefined-table error (42P01, or PostgREST PGRST205 "not in the schema cache") that names
 * THE floor table. A permission error (42501), any other code, or an error about the _log table is NOT absence.
 */
export function isFloorTableAbsent(err: DbError | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code ?? '');
  const message = String(err.message ?? '');
  const undefinedTable = code === '42P01' || code === 'PGRST205'
    || (!code && /relation .* does not exist|could not find the table .* in the schema cache/i.test(message));
  return undefinedTable && FLOOR_TABLE_QUOTED.test(message);
}
