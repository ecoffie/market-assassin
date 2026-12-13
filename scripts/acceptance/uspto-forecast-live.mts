/**
 * Live acceptance for the USPTO forecast adapter (read-only: the public vendor page + one workbook download, no database).
 *   npx tsx scripts/acceptance/uspto-forecast-live.mts
 * PASS = the workbook link is found, every row parses (no untitled data line), >= 10 unique rows, every row USPTO.
 */
import * as XLSX from 'xlsx';
import { fetchUsptoForecastRows, usptoXlsxReader } from '../../src/lib/forecasts/uspto-forecast';

const { rows, sourceUrl } = await fetchUsptoForecastRows(usptoXlsxReader(XLSX as never));
const n = (f: (r: Record<string, unknown>) => boolean) => rows.filter(f).length;
const checks: Array<[string, boolean]> = [
  ['>= 10 unique rows', rows.length >= 10 && new Set(rows.map((r) => r.external_id)).size === rows.length],
  ['every row is USPTO with a title', rows.every((r) => r.source_agency === 'USPTO' && String(r.title ?? '').length > 3)],
];
console.log(`USPTO forecast live (${sourceUrl}): ${rows.length} rows · NAICS ${n((r) => !!r.naics_code)} · value ${n((r) => r.estimated_value_min != null || r.estimated_value_max != null)} · set-aside ${n((r) => !!r.set_aside_type)}`);
for (const [name, ok] of checks) console.log(`${ok ? '✓' : '✗'} ${name}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
