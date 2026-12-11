/**
 * Mindy Institute study: score war.gov announcements against the warehouse match (bq-match.csv from Q1 in README.md).
 *
 *   npx tsx scripts/dod-announcements/score.mts [--dir docs/research/dod-announcements]
 *
 * Reads awards.csv.gz (parse.mts) + bq-match.csv (+ bq-frontier.csv if present). Writes score.json and prints:
 *   1. match rate by fiscal year, service and kind: an announcement "matches" when the warehouse holds a transaction
 *      for its contract number within 30 days of the announcement date (n_txn_30d > 0); "contract known" when it
 *      holds any transaction for that number;
 *   2. coverage by age: share of announcements matched, by months since announcement (last 24 months) - the
 *      cross-sectional delay curve;
 *   3. dollars: announced amount vs obligated within 30 days, last 12 months by month;
 *   4. date alignment for matches: nearest transaction minus announcement date.
 * Rows without a contract number are reported as "no contract number", never as unmatched or zero.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ai = process.argv.indexOf('--dir');
const DIR = ai >= 0 ? process.argv[ai + 1] : join(ROOT, 'docs', 'research', 'dod-announcements');

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; } else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const [h, ...rest] = rows;
  return rest.filter((r) => r.length === h.length).map((r) => Object.fromEntries(h.map((k, i) => [k, r[i]])));
}

const awards = parseCsv(gunzipSync(readFileSync(join(DIR, 'awards.csv.gz'))).toString('utf8'));
const match = new Map(parseCsv(readFileSync(join(DIR, 'bq-match.csv'), 'utf8')).map((m) => [Number(m.ann_row), m]));
const frontier = existsSync(join(DIR, 'bq-frontier.csv')) ? parseCsv(readFileSync(join(DIR, 'bq-frontier.csv'), 'utf8')) : [];
const fyOf = (d: string) => { const [y, m] = d.split('-').map(Number); return m >= 10 ? y + 1 : y; };
const pct = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : null);
const median = (a: number[]) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const asOf = awards.reduce((mx, a) => (a.date > mx ? a.date : mx), '');
const monthsBetween = (a: string, b: string) => { const [ya, ma] = a.split('-').map(Number), [yb, mb] = b.split('-').map(Number); return (yb - ya) * 12 + (mb - ma); };

type Bucket = { n: number; noNumber: number; withNumber: number; matched30: number; known: number; announced: number; obligated30: number };
const nb = (): Bucket => ({ n: 0, noNumber: 0, withNumber: 0, matched30: 0, known: 0, announced: 0, obligated30: 0 });
const by = { fy: new Map<string, Bucket>(), service: new Map<string, Bucket>(), kind: new Map<string, Bucket>(), age: new Map<string, Bucket>(), month: new Map<string, Bucket>() };
const gaps: number[] = []; let missingFromMatch = 0;
awards.forEach((a, row) => {
  const keys: Array<[Map<string, Bucket>, string]> = [[by.fy, `FY${fyOf(a.date)}`], [by.service, a.service || '(none)'], [by.kind, a.kind]];
  const age = monthsBetween(a.date, asOf); if (age <= 24) keys.push([by.age, String(age).padStart(2, '0')]);
  if (age <= 12) keys.push([by.month, a.date.slice(0, 7)]);
  const m = a.piid ? match.get(row) : undefined;
  if (a.piid && !m) missingFromMatch++;
  for (const [map, k] of keys) {
    const b = map.get(k) ?? nb(); map.set(k, b); b.n++;
    if (!a.piid) { b.noNumber++; continue; }
    if (!m) continue;
    b.withNumber++; b.announced += Number(a.amount) || 0;
    if (Number(m.n_txn) > 0) b.known++;
    if (Number(m.n_txn_30d) > 0) { b.matched30++; b.obligated30 += Number(m.obligated_30d) || 0; }
  }
  if (m && Number(m.n_txn_30d) > 0 && m.nearest_gap_days !== '') gaps.push(Number(m.nearest_gap_days));
});
const table = (map: Map<string, Bucket>) => [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, b]) => ({
  key: k, announcements: b.n, no_contract_number: b.noNumber, with_number: b.withNumber,
  matched_30d_pct: pct(b.matched30, b.withNumber), contract_known_pct: pct(b.known, b.withNumber),
  announced_usd: Math.round(b.announced), obligated_30d_usd: Math.round(b.obligated30),
}));
const out = {
  as_of_latest_announcement: asOf, announcements: awards.length, missing_from_match_file: missingFromMatch,
  by_fiscal_year: table(by.fy), by_service: table(by.service).filter((r) => r.announcements >= 50), by_kind: table(by.kind),
  coverage_by_age_months: table(by.age), last_12_months: table(by.month),
  nearest_gap_days_for_matches: { n: gaps.length, median: median(gaps), within_7: pct(gaps.filter((g) => g <= 7).length, gaps.length) },
  warehouse_dod_frontier: frontier,
};
writeFileSync(join(DIR, 'score.json'), JSON.stringify(out, null, 1));
console.log(`as of ${asOf}: ${awards.length} announcements; ${missingFromMatch} with a number but absent from bq-match.csv (must be 0)`);
for (const r of out.by_fiscal_year) console.log(`${r.key}: ${r.with_number} with number, ${r.matched_30d_pct}% matched within 30d, ${r.contract_known_pct}% contract known`);
console.log('coverage by age (months):', out.coverage_by_age_months.map((r) => `${r.key}:${r.matched_30d_pct}%`).join(' '));
console.log('date alignment:', out.nearest_gap_days_for_matches);
