/**
 * DHA forecast publisher backfill (coverage ladder D2 → D3). DRY RUN unless --go.
 *
 *   npx tsx --env-file=.env.local scripts/backfill-dha-forecast.mts          # dry run: fetch + parse, write nothing
 *   npx tsx --env-file=.env.local scripts/backfill-dha-forecast.mts --go     # Eric only: suspend → load → reconcile
 *
 * --go runs through runPublisherBackfill (src/lib/forecasts/alert-floor.ts): the DHA publisher floor is suspended
 * BEFORE the load, so the historical onboarding can never become saved-search alerts, and the load must reconcile
 * (every fetched id present) or DHA stays suspended. It leaves DHA "suspended_awaiting_activation" and prints the
 * proposed floor; activation is a separate, explicit step:
 *   npx tsx --env-file=.env.local scripts/forecast-publisher-floor.ts --activate DHA --after last --reason "DHA LRAF onboarded" --go
 */
import { extractPdf } from '../src/lib/sam/pdf-extract';
import { fetchDhaForecastRows, DHA_SOURCE_AGENCY } from '../src/lib/forecasts/dha-forecast';
import { forecastWriterClient } from '../src/lib/forecasts/writer';
import { runPublisherBackfill } from '../src/lib/forecasts/alert-floor';
import { upsertForecastRows } from '../src/lib/forecasts/upsert-batches';

const GO = process.argv.includes('--go');
const { rows, updatedAsOf } = await fetchDhaForecastRows(extractPdf);
console.log(`DHA LRAF (updated ${updatedAsOf ?? 'unknown'}): ${rows.length} rows parsed`);
for (const r of rows.slice(0, 5)) console.log(`  ${String(r.title).slice(0, 60).padEnd(60)} ${r.naics_code ?? 'TBD'} ${r.estimated_value_range ?? 'TBD'} ${r.anticipated_award_date ?? ''}`);

if (!GO) {
  console.log('\nDRY RUN — nothing written. Re-run with --go to suspend → load → reconcile.');
  process.exit(0);
}

const db = forecastWriterClient('backfill');
const out = await runPublisherBackfill(
  db, DHA_SOURCE_AGENCY, `DHA LRAF onboarding (${updatedAsOf ?? 'undated'})`, 'scripts/backfill-dha-forecast.mts',
  () => upsertForecastRows(db, rows),
  async () => {
    const ids = rows.map((r) => String(r.external_id));
    const { data, error } = await db.from('agency_forecasts').select('external_id').eq('source_agency', DHA_SOURCE_AGENCY).in('external_id', ids).range(0, 999); // ids <= 1000 (one PDF page of rows)
    if (error) return { ok: false, detail: error.message };
    const held = new Set((data ?? []).map((d: { external_id: string }) => d.external_id));
    const missing = ids.filter((id) => !held.has(id));
    return missing.length ? { ok: false, detail: `${missing.length} of ${ids.length} rows missing after load` } : { ok: true };
  },
);
if (String(out.state) === 'loaded_without_floor') { // set by runPublisherBackfill once #3380 is merged
  // Before 20260924_saved_search_forecast_watermark.sql: no floor table, so no floor step (nothing is alertable yet).
  console.log(`\nLoaded and reconciled. No alert-floor table yet (that migration is not applied), so there is no floor step and nothing is alertable. Boundary: ${out.proposedFloor}.`);
  console.log('When the migration is applied: add DHA to FORECAST_SOURCE_AGENCY_CODES with its identity, then seed its floor (scripts/forecast-publisher-floor.ts --seed).');
} else {
  console.log(`\nLoaded and reconciled. DHA is ${out.state}; proposed floor ${out.proposedFloor}.`);
  console.log('Activate explicitly: npx tsx --env-file=.env.local scripts/forecast-publisher-floor.ts --activate DHA --after last --reason "DHA LRAF onboarded" --go');
}
