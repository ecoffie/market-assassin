/**
 * Live acceptance for the DHA forecast adapter (read-only: one public PDF download, no database).
 *   npx tsx scripts/acceptance/dha-forecast-live.mts
 * PASS = the live PDF parses with no unparsed record line, >= 10 unique rows, every row DHA with a title.
 */
import { extractPdf } from '../../src/lib/sam/pdf-extract';
import { fetchDhaForecastRows } from '../../src/lib/forecasts/dha-forecast';

const { rows, updatedAsOf } = await fetchDhaForecastRows(extractPdf);
const withNaics = rows.filter((r) => r.naics_code).length;
const withValue = rows.filter((r) => r.estimated_value_min != null || r.estimated_value_max != null).length;
const checks: Array<[string, boolean]> = [
  ['>= 10 unique rows', rows.length >= 10 && new Set(rows.map((r) => r.external_id)).size === rows.length],
  ['every row is DHA with a title', rows.every((r) => r.source_agency === 'DHA' && String(r.title ?? '').length > 3)],
];
console.log(`DHA LRAF live (updated ${updatedAsOf ?? 'unknown'}): ${rows.length} rows · ${withNaics} with NAICS · ${withValue} with a value`);
for (const [n, ok] of checks) console.log(`${ok ? '✓' : '✗'} ${n}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
