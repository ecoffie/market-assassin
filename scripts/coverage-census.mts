/**
 * Repeatable FORECAST coverage census by contract dollars (read-only; public USAspending API, no database).
 * Re-runs the method recorded in docs/DATA-GAP-CENSUS-2026-12-12.md so the dollar baseline can be re-measured on demand.
 *   npx tsx scripts/coverage-census.mts            # FY2025 (Oct 1 2024 – Sep 30 2025)
 *   npx tsx scripts/coverage-census.mts --fy 2026
 *
 * Buyers ranked by contract obligations (award types A–D): top 40 agencies and top 60 sub-agencies. Each name is
 * classified by the SAME rule every forecast surface uses (forecastAgencyCoverage): covered, or a gap with its reason.
 */
import { forecastAgencyCoverage } from '../src/mcp/tools/forecasts';

const fyArg = process.argv.indexOf('--fy');
const fy = fyArg > 0 ? Number(process.argv[fyArg + 1]) : 2025;
const period = { start_date: String(fy - 1) + '-10-01', end_date: String(fy) + '-09-30' };

type Row = { name: string; code?: string; amount: number };

async function category(kind: 'awarding_agency' | 'awarding_subagency', limit: number): Promise<Row[]> {
  const res = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_category/' + kind + '/', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'MindyCoverageCensus/1.0' },
    body: JSON.stringify({ filters: { time_period: [period], award_type_codes: ['A', 'B', 'C', 'D'] }, limit, page: 1 }),
  });
  if (!res.ok) throw new Error('USAspending ' + kind + ' HTTP ' + res.status);
  const j = (await res.json()) as { results: Row[] };
  return j.results;
}

const B = (n: number) => '$' + (n / 1e9).toFixed(1) + 'B';

for (const [kind, limit] of [['awarding_agency', 40], ['awarding_subagency', 60]] as const) {
  const rows = await category(kind, limit);
  let total = 0;
  let covered = 0;
  const gaps: Array<{ name: string; amount: number; reason: string }> = [];
  for (const r of rows) {
    total += r.amount;
    const c = forecastAgencyCoverage(r.name);
    if (c.coverage === 'ok') covered += r.amount;
    else gaps.push({ name: r.name, amount: r.amount, reason: c.gaps.map((g) => g.reason).join('+') || c.coverage });
  }
  const pct = Math.round((covered / total) * 100);
  console.log('\n' + kind + ' FY' + fy + ' top ' + limit + ': total ' + B(total) + ' | covered ' + B(covered) + ' (' + pct + '%) | gap ' + B(total - covered));
  for (const g of gaps.sort((a, b) => b.amount - a.amount)) console.log('  ' + B(g.amount).padStart(8) + '  ' + g.name + '  [' + g.reason + ']');
}
