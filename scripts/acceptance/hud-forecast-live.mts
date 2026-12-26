/**
 * Live acceptance for the HUD forecast adapter (read-only: the public OSDBU page + one workbook download, no database).
 *   npx tsx scripts/acceptance/hud-forecast-live.mts
 * PASS = the workbook link is found, every data row parses, >= 100 unique rows, every row HUD with a title, plan-number
 * identity, a six-digit NAICS and a value band.
 */
import * as XLSX from 'xlsx';
import { fetchHudForecastRows, hudXlsxReader } from '../../src/lib/forecasts/hud-forecast';
import { fetchHudOigForecastRows } from '../../src/lib/forecasts/hud-oig-forecast';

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
const oig = await fetchHudOigForecastRows(hudXlsxReader(XLSX as never));
checks.push(
  ['OIG: >= 30 unique rows, every row HUD-OIG-<code> with a title', oig.rows.length >= 30 && new Set(oig.rows.map((r) => r.external_id)).size === oig.rows.length && oig.rows.every((r) => /^HUD-OIG-/.test(String(r.external_id)) && String(r.title ?? '').length > 3)],
  ['OIG: no row writes a contract value (annual cost is not one)', oig.rows.every((r) => r.estimated_value_min == null && r.estimated_value_max == null)],
  ['main and OIG ids never collide', !oig.rows.some((r) => rows.some((m) => m.external_id === r.external_id))],
);
console.log(`HUD OIG forecast live (${oig.sourceUrl}): ${oig.rows.length} rows · NAICS ${oig.rows.filter((r) => !!r.naics_code).length} · set-aside ${oig.rows.filter((r) => !!r.set_aside_type).length} · start date ${oig.rows.filter((r) => !!r.anticipated_award_date).length}`);
for (const [name, ok] of checks) console.log(`${ok ? '✓' : '✗'} ${name}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
