/**
 * USPTO forecast publisher backfill (coverage ladder D2 → D3). DRY RUN unless --go.
 *
 *   npx tsx --env-file=.env.local scripts/backfill-uspto-forecast.mts          # dry run: fetch + parse, write nothing
 *   npx tsx --env-file=.env.local scripts/backfill-uspto-forecast.mts --go     # Eric only: suspend → load → reconcile
 *
 * --go runs through runPublisherBackfill (src/lib/forecasts/alert-floor.ts): the USPTO publisher floor is suspended BEFORE
 * the load, so the onboarding can never become saved-search alerts, and the load must reconcile or USPTO stays suspended.
 * Activation is a separate, explicit step:
 *   npx tsx --env-file=.env.local scripts/forecast-publisher-floor.ts --activate USPTO --after last --reason "USPTO forecast onboarded" --go
 */
import * as XLSX from 'xlsx';
import { fetchUsptoForecastRows, usptoXlsxReader, USPTO_SOURCE_AGENCY } from '../src/lib/forecasts/uspto-forecast';
import { forecastWriterClient } from '../src/lib/forecasts/writer';
import { runPublisherBackfill } from '../src/lib/forecasts/alert-floor';
import { upsertForecastRows } from '../src/lib/forecasts/upsert-batches';

const GO = process.argv.includes('--go');
const { rows, sourceUrl } = await fetchUsptoForecastRows(usptoXlsxReader(XLSX as never));
console.log(`USPTO forecast (${sourceUrl}): ${rows.length} rows`);
for (const r of rows.slice(0, 5)) console.log(`  ${String(r.title).slice(0, 60).padEnd(60)} ${r.naics_code ?? '—'} ${r.estimated_value_range ?? '—'} ${r.set_aside_type ?? ''}`);

if (!GO) {
  console.log('\nDRY RUN — nothing written. Re-run with --go to suspend → load → reconcile.');
  process.exit(0);
}

const db = forecastWriterClient('backfill');
const out = await runPublisherBackfill(
  db, USPTO_SOURCE_AGENCY, `USPTO forecast onboarding (${sourceUrl.split('/').pop()})`, 'scripts/backfill-uspto-forecast.mts',
  () => upsertForecastRows(db, rows),
  async () => {
    const ids = rows.map((r) => String(r.external_id));
    const { data, error } = await db.from('agency_forecasts').select('external_id').eq('source_agency', USPTO_SOURCE_AGENCY).in('external_id', ids).range(0, 999); // ids <= 1000 (one workbook, ~15 rows)
    if (error) return { ok: false, detail: error.message };
    const held = new Set((data ?? []).map((d: { external_id: string }) => d.external_id));
    const missing = ids.filter((id) => !held.has(id));
    return missing.length ? { ok: false, detail: `${missing.length} of ${ids.length} rows missing after load` } : { ok: true };
  },
);
console.log(`\nLoaded and reconciled. USPTO is ${out.state}; proposed floor ${out.proposedFloor}.`);
console.log('Activate explicitly: npx tsx --env-file=.env.local scripts/forecast-publisher-floor.ts --activate USPTO --after last --reason "USPTO forecast onboarded" --go');
