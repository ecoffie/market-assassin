/**
 * USTRANSCOM forecast publisher backfill (coverage ladder D2 → D3). DRY RUN unless --go.
 *
 *   npx tsx --env-file=.env.local scripts/backfill-transcom-forecast.mts          # dry run: find notice + fetch + parse, write nothing
 *   npx tsx --env-file=.env.local scripts/backfill-transcom-forecast.mts --go     # Eric only: suspend → load → reconcile
 *
 * The notice is found in OUR sam_opportunities (cache first; never a live SAM search); the attachment download is public.
 * --go runs through runPublisherBackfill (src/lib/forecasts/alert-floor.ts): the USTRANSCOM publisher floor is suspended
 * BEFORE the load, so the historical onboarding can never become saved-search alerts, and the load must reconcile (every
 * fetched id present) or USTRANSCOM stays suspended. Activation is a separate, explicit step:
 *   npx tsx --env-file=.env.local scripts/forecast-publisher-floor.ts --activate USTRANSCOM --after last --reason "USTRANSCOM forecast onboarded" --go
 */
import * as XLSX from 'xlsx';
import { findLatestTranscomForecastNotice, fetchTranscomForecastRows, xlsxReader, TRANSCOM_SOURCE_AGENCY, type SamReader } from '../src/lib/forecasts/transcom-forecast';
import { forecastWriterClient } from '../src/lib/forecasts/writer';
import { runPublisherBackfill } from '../src/lib/forecasts/alert-floor';
import { upsertForecastRows } from '../src/lib/forecasts/upsert-batches';

const GO = process.argv.includes('--go');
const db = forecastWriterClient('backfill');
const notice = await findLatestTranscomForecastNotice(db as unknown as SamReader);
const { rows, updatedAsOf, sheets } = await fetchTranscomForecastRows(notice, xlsxReader(XLSX as never));
console.log(`${notice.title} (notice ${notice.noticeId}, workbook updated ${updatedAsOf ?? 'unknown'}): ${rows.length} rows`);
for (const s of sheets) console.log(`  sheet ${s.name}: ${s.rows}`);
for (const r of rows.slice(0, 5)) console.log(`  ${String(r.title).slice(0, 60).padEnd(60)} ${r.naics_code ?? '—'} ${r.estimated_value_range ?? '—'} ${r.fiscal_year ?? ''} ${r.anticipated_quarter ?? ''}`);

if (!GO) {
  console.log('\nDRY RUN — nothing written. Re-run with --go to suspend → load → reconcile.');
  process.exit(0);
}

const out = await runPublisherBackfill(
  db, TRANSCOM_SOURCE_AGENCY, `USTRANSCOM forecast onboarding (${updatedAsOf ?? 'undated'}, notice ${notice.noticeId})`, 'scripts/backfill-transcom-forecast.mts',
  () => upsertForecastRows(db, rows),
  async () => {
    const ids = rows.map((r) => String(r.external_id));
    const { data, error } = await db.from('agency_forecasts').select('external_id').eq('source_agency', TRANSCOM_SOURCE_AGENCY).in('external_id', ids).range(0, 999); // ids <= 1000 (one workbook, ~115 rows)
    if (error) return { ok: false, detail: error.message };
    const held = new Set((data ?? []).map((d: { external_id: string }) => d.external_id));
    const missing = ids.filter((id) => !held.has(id));
    return missing.length ? { ok: false, detail: `${missing.length} of ${ids.length} rows missing after load` } : { ok: true };
  },
);
console.log(`\nLoaded and reconciled. USTRANSCOM is ${out.state}; proposed floor ${out.proposedFloor}.`);
console.log('Activate explicitly: npx tsx --env-file=.env.local scripts/forecast-publisher-floor.ts --activate USTRANSCOM --after last --reason "USTRANSCOM forecast onboarded" --go');
