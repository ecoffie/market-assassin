/**
 * Live acceptance for the Treasury forecast fetch (read-only: 4 public guest requests, no database).
 *   npx tsx scripts/acceptance/treasury-forecast-live.mts
 * PASS = >= 50 distinct forecasts, every row a TREAS- id, IRS and BEP present under their exact bureau names,
 * no opaque Salesforce ids in naics/psc/incumbent.
 */
import { fetchTreasuryForecastRows } from '../../src/lib/forecasts/treasury-forecast';

const rows = await fetchTreasuryForecastRows();
const by: Record<string, number> = {};
for (const r of rows) by[String(r.bureau)] = (by[String(r.bureau)] ?? 0) + 1;
const sfid = /^[a-zA-Z0-9]{15,18}$/;
const checks: Array<[string, boolean]> = [
  ['>= 50 distinct forecasts', rows.length >= 50],
  ['ids are unique TREAS-', new Set(rows.map((r) => r.external_id)).size === rows.length && rows.every((r) => /^TREAS-/.test(String(r.external_id)))],
  ['IRS present', (by['INTERNAL REVENUE SERVICE'] ?? 0) > 0],
  ['BEP present', (by['BUREAU OF ENGRAVING AND PRINTING'] ?? 0) > 0],
  ['no opaque ids', rows.every((r) => ['naics_code', 'psc_code', 'incumbent_name'].every((f) => !r[f] || !sfid.test(String(r[f]))))],
];
console.log(`Treasury live: ${rows.length} distinct forecasts`, by);
for (const [n, ok] of checks) console.log(`${ok ? '✓' : '✗'} ${n}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
