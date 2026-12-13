/**
 * HUD forecast publisher backfill (coverage ladder D2 → D3). DRY RUN unless --go.
 *
 *   npx tsx --env-file=.env.local scripts/backfill-hud-forecast.mts          # dry run: fetch + parse, write nothing
 *   npx tsx --env-file=.env.local scripts/backfill-hud-forecast.mts --go     # Eric only: suspend → load → reconcile
 *
 * --go runs through runPublisherBackfill (src/lib/forecasts/alert-floor.ts): the HUD publisher floor is suspended BEFORE
 * the load, so the onboarding can never become saved-search alerts, and the load must reconcile or HUD stays suspended.
 * Before the floor migration is applied (and with #3380), the load runs without a floor step and nothing is alertable.
 */
import * as XLSX from 'xlsx';
import { fetchHudForecastRows, hudXlsxReader, HUD_SOURCE_AGENCY } from '../src/lib/forecasts/hud-forecast';
import { fetchHudOigForecastRows } from '../src/lib/forecasts/hud-oig-forecast';
import { forecastWriterClient } from '../src/lib/forecasts/writer';
import { runPublisherBackfill } from '../src/lib/forecasts/alert-floor';
import { upsertForecastRows } from '../src/lib/forecasts/upsert-batches';

const GO = process.argv.includes('--go');
const main = await fetchHudForecastRows(hudXlsxReader(XLSX as never));
const oig = await fetchHudOigForecastRows(hudXlsxReader(XLSX as never));
const rows = [...main.rows, ...oig.rows];
const sourceUrl = main.sourceUrl;
console.log(`HUD forecast (${main.sourceUrl}): ${main.rows.length} rows (${main.cancelled} cancelled, not loaded)`);
console.log(`HUD OIG forecast (${oig.sourceUrl}): ${oig.rows.length} rows`);
for (const r of rows.slice(0, 5)) console.log(`  ${String(r.external_id).padEnd(20)} ${String(r.title).slice(0, 50).padEnd(50)} ${r.naics_code ?? '—'} ${r.estimated_value_range ?? '—'} ${r.set_aside_type ?? ''}`);

if (!GO) {
  console.log('\nDRY RUN — nothing written. Re-run with --go to suspend → load → reconcile.');
  process.exit(0);
}

const db = forecastWriterClient('backfill');
const out = await runPublisherBackfill(
  db, HUD_SOURCE_AGENCY, `HUD forecast onboarding (${sourceUrl.split('/').pop()})`, 'scripts/backfill-hud-forecast.mts',
  () => upsertForecastRows(db, rows),
  async () => {
    const ids = rows.map((r) => String(r.external_id));
    const { data, error } = await db.from('agency_forecasts').select('external_id').eq('source_agency', HUD_SOURCE_AGENCY).in('external_id', ids).range(0, 999); // ids <= 1000 (one workbook, ~170 rows)
    if (error) return { ok: false, detail: error.message };
    const held = new Set((data ?? []).map((d: { external_id: string }) => d.external_id));
    const missing = ids.filter((id) => !held.has(id));
    return missing.length ? { ok: false, detail: `${missing.length} of ${ids.length} rows missing after load` } : { ok: true };
  },
);
if (String(out.state) === 'loaded_without_floor') { // set by runPublisherBackfill once #3380 is merged
  console.log(`\nLoaded and reconciled. No alert-floor table yet (that migration is not applied), so there is no floor step and nothing is alertable. Boundary: ${out.proposedFloor}.`);
  console.log('When the migration is applied: add HUD to FORECAST_SOURCE_AGENCY_CODES with its identity, then seed its floor (scripts/forecast-publisher-floor.ts --seed).');
} else {
  console.log(`\nLoaded and reconciled. HUD is ${out.state}; proposed floor ${out.proposedFloor}.`);
  console.log('Activate explicitly: npx tsx --env-file=.env.local scripts/forecast-publisher-floor.ts --activate HUD --after last --reason "HUD forecast onboarded" --go');
}
