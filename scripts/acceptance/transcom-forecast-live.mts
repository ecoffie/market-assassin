/**
 * Live acceptance for the USTRANSCOM forecast adapter (read-only: one public SAM attachment download, no database).
 *   npx tsx scripts/acceptance/transcom-forecast-live.mts [noticeId fileUrl]
 * Defaults to the edition measured 2026-12-12 (FY27-FY28 Quarter 3 Rev1). Production finds the newest notice in
 * sam_opportunities instead (scripts/backfill-transcom-forecast.mts).
 * PASS = both sheets parse with no unparsed line, >= 50 unique rows, every row USTRANSCOM with a title.
 */
import * as XLSX from 'xlsx';
import { fetchTranscomForecastRows, xlsxReader } from '../../src/lib/forecasts/transcom-forecast';

const [noticeId = '4720c1f01fd249cbbe1cf5bbf8191aec', fileUrl = 'https://sam.gov/api/prod/opps/v3/opportunities/resources/files/78292939cb4642c58c5dcefcb8a8d540/download'] = process.argv.slice(2);
const { rows, updatedAsOf, sheets } = await fetchTranscomForecastRows({ noticeId, fileUrls: [fileUrl] }, xlsxReader(XLSX as never));
const n = (f: (r: Record<string, unknown>) => boolean) => rows.filter(f).length;
const checks: Array<[string, boolean]> = [
  ['>= 50 unique rows', rows.length >= 50 && new Set(rows.map((r) => r.external_id)).size === rows.length],
  ['both sheets parsed', sheets.length >= 2],
  ['every row is USTRANSCOM with a title', rows.every((r) => r.source_agency === 'USTRANSCOM' && String(r.title ?? '').length > 3)],
];
console.log(`USTRANSCOM forecast live (updated ${updatedAsOf ?? 'unknown'}): ${rows.length} rows · ${sheets.map((s) => `${s.name} ${s.rows}`).join(' · ')}`);
console.log(`  with NAICS ${n((r) => !!r.naics_code)} · with FY ${n((r) => !!r.fiscal_year)} · with a value ${n((r) => r.estimated_value_min != null || r.estimated_value_max != null)} · with incumbent ${n((r) => !!r.incumbent_name)}`);
for (const [name, ok] of checks) console.log(`${ok ? '✓' : '✗'} ${name}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
