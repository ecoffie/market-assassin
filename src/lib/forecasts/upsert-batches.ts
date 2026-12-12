/**
 * Batched agency_forecasts upsert that can never null-fill a column.
 *
 * supabase-js sends ONE column list per request (the union of every row's keys) and PostgREST writes NULL for a
 * key a row lacks. A batch mixing DHS/DOE rows with Treasury rows would therefore wipe `psc_code` on the first two
 * and `program_office`, `pop_city`, `poc_*`, `solicitation_date`, `anticipated_award_date`,
 * `incumbent_contract_number`, `performance_end_date` on the third. (`defaultToNull: false` is NOT a fix: the
 * conflict-update path still takes EXCLUDED.col, i.e. the column default.)
 *
 * So every request carries rows of ONE source with an IDENTICAL key set. A source whose rows disagree on keys is
 * split into one group per key set rather than padded with nulls.
 */
export const FORECAST_UPSERT_BATCH_SIZE = 500;

export interface ForecastUpsertClient {
  from: (table: 'agency_forecasts') => {
    upsert: (
      rows: Record<string, unknown>[],
      options: { onConflict: string },
    ) => PromiseLike<{ error: { message: string } | null }>;
  };
}

export function forecastUpsertGroups(
  rows: Record<string, unknown>[],
  batchSize: number = FORECAST_UPSERT_BATCH_SIZE,
): Array<{ source: string; rows: Record<string, unknown>[] }> {
  const groups = new Map<string, { source: string; rows: Record<string, unknown>[] }>();
  for (const r of rows) {
    const source = String(r.source_agency);
    const signature = `${source}\u0000${Object.keys(r).sort().join('\u0001')}`;
    let g = groups.get(signature);
    if (!g) { g = { source, rows: [] }; groups.set(signature, g); }
    g.rows.push(r);
  }
  const batches: Array<{ source: string; rows: Record<string, unknown>[] }> = [];
  for (const g of groups.values()) {
    for (let i = 0; i < g.rows.length; i += batchSize) {
      batches.push({ source: g.source, rows: g.rows.slice(i, i + batchSize) });
    }
  }
  return batches;
}

/** Upserts every row in uniform-column batches. Returns the number of rows written; throws on the first error. */
export async function upsertForecastRows(
  supabase: ForecastUpsertClient,
  rows: Record<string, unknown>[],
  batchSize: number = FORECAST_UPSERT_BATCH_SIZE,
): Promise<number> {
  let upserted = 0;
  for (const batch of forecastUpsertGroups(rows, batchSize)) {
    const { error } = await supabase
      .from('agency_forecasts')
      .upsert(batch.rows, { onConflict: 'source_agency,external_id' });
    if (error) throw new Error(`upsert failed for ${batch.source} at ${upserted}: ${error.message}`);
    upserted += batch.rows.length;
  }
  return upserted;
}
