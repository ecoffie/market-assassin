/**
 * Live acceptance for the HUD forecast adapter (read-only: the public OSDBU page + one workbook download, no database).
 *   npx tsx scripts/acceptance/hud-forecast-live.mts
 * PASS = the workbook link is found, every data row parses, >= 100 unique rows, every row HUD with a title, plan-number
 * identity, a six-digit NAICS and a value band.
 */
import * as XLSX from 'xlsx';
import { fetchHudForecastRows, hudXlsxReader } from '../../src/lib/forecasts/hud-forecast';

const { rows, sourceUrl, cancelled } = await fetchHudForecastRows(hudXlsxReader(XLSX as never));
const n = (f: (r: Record<string, unknown>) => boolean) => rows.filter(f).length;
const checks: Array<[string, boolean]> = [
  ['>= 100 unique rows', rows.length >= 100 && new Set(rows.map((r) => r.external_id)).size === rows.length],
  ['every row is HUD with a title and a plan-number id', rows.every((r) => r.source_agency === 'HUD' && String(r.title ?? '').length > 3 && /^HUD-APP-/.test(String(r.external_id)))],
  ['every row has a six-digit NAICS', rows.every((r) => /^\d{6}$/.test(String(r.naics_code ?? '')))],
  ['every row has a value bound', rows.every((r) => r.estimated_value_min != null || r.estimated_value_max != null)],
];
console.log(`HUD forecast live (${sourceUrl}): ${rows.length} rows (+${cancelled} cancelled) · set-aside ${n((r) => !!r.set_aside_type)} · award date ${n((r) => !!r.anticipated_award_date)} · contract # ${n((r) => !!r.incumbent_contract_number)}`);
const offices: Record<string, number> = {};
for (const r of rows) offices[String(r.bureau)] = (offices[String(r.bureau)] ?? 0) + 1;
console.log('offices:', JSON.stringify(offices));
for (const [name, ok] of checks) console.log(`${ok ? '✓' : '✗'} ${name}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
