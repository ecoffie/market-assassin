/**
 * Mindy Institute study: reproducible headline numbers for the DoD announcement "blind spot".
 *
 *   npx tsx scripts/dod-announcements/headline.mts [--dir docs/research/dod-announcements] [--since 2026-09-01] [--snapshot 2026-12-07]
 *
 * Reads awards.csv.gz + bq-match.csv, writes headline.json. Rules (decided, do not change silently):
 *   - De-duplicate across the whole archive: keep the FIRST row per (piid, amount) among rows with a piid
 *     (war.gov reposts awards on later days).
 *   - Multiple-award = all_piids has more than one token. Its amount is a shared ceiling: never summed into
 *     dollars at all: only the row count is reported (the same ceiling can repeat under several primary PIIDs).
 *   - Fiscal year is Oct-Sep (month >= 10 -> year + 1).
 *   - An award is "visible" when the warehouse holds a transaction for its contract number within 30 days
 *     of the announcement (n_txn_30d > 0). "Not visible" means no warehouse match inside that window, not absent
 *     from the public record: some have transactions outside it (n_txn > 0), and announcements newer than
 *     snapshot - 30 days have an incomplete follow-up window. Dollars are announced face value, not obligations.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type AwardRow = { date: string; piid: string; all_piids?: string; amount: string | number; kind: string };
export type MatchRow = { ann_row: string | number; n_txn_30d: string | number; n_txn?: string | number; nearest_gap_days?: string | number };
export type Award = AwardRow & { row: number; visible: boolean; txnOutsideWindow: boolean; multiple: boolean; gap: number | null; amountNum: number };

export const fyOf = (d: string) => { const [y, m] = d.split('-').map(Number); return m >= 10 ? y + 1 : y; };
const pct = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : null);
const median = (a: number[]) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Keep the first row per (piid, amount) among rows with a piid; `row` is the index in the input. */
export function dedupe<T extends { piid: string; amount: string | number }>(rows: T[]): Array<T & { row: number }> {
  const seen = new Set<string>(); const out: Array<T & { row: number }> = [];
  rows.forEach((r, row) => {
    if (!r.piid) return;
    const k = `${r.piid}|${Number(r.amount) || 0}`;
    if (seen.has(k)) return; seen.add(k); out.push({ ...r, row });
  });
  return out;
}

/** DoD PIID instrument type: the 9th character (DoDAAC 6 + FY 2), e.g. F = order, D = IDIQ, A = BOA, G = BOA/ordering agreement. */
const instrumentType = (piid: string) => (piid.length >= 9 ? piid[8].toUpperCase() : '');

/**
 * A row's amount is a shared multiple-award ceiling only when it names several awards. An order that also names its
 * parent vehicle (exactly two numbers: one order, one D/A/G vehicle) is one award, not a shared ceiling.
 */
export function isSharedCeiling(allPiids: string): boolean {
  const ps = allPiids.split(/\s+/).filter(Boolean);
  if (ps.length <= 1) return false;
  if (ps.length === 2) {
    const types = ps.map(instrumentType);
    if (types.filter((t) => t === 'F').length === 1 && types.some((t) => t === 'D' || t === 'A' || t === 'G')) return false;
  }
  return true;
}

/** Join unique rows to the warehouse match by row index; label visible / multiple-award. */
export function classify(rows: AwardRow[], matches: MatchRow[]): Award[] {
  const m = new Map(matches.map((x) => [Number(x.ann_row), x]));
  return dedupe(rows).map((r) => {
    const x = m.get(r.row);
    const g = x && x.nearest_gap_days !== '' && x.nearest_gap_days != null ? Number(x.nearest_gap_days) : null;
    return { ...r, visible: !!x && Number(x.n_txn_30d) > 0, txnOutsideWindow: !!x && Number(x.n_txn_30d) === 0 && Number(x.n_txn ?? 0) > 0, multiple: isSharedCeiling(r.all_piids ?? ''), gap: g, amountNum: Number(r.amount) || 0 };
  });
}

const MATCH_WINDOW_DAYS = 30;
const sum = (a: Award[]) => a.reduce((s, r) => s + r.amountNum, 0);
const kindBlock = (a: Award[]) => Object.fromEntries(['new', 'modification', 'order'].map((k) => {
  const s = a.filter((r) => r.kind === k); return [k, { n: s.length, announced_usd: sum(s) }];
}));

export function summarize(awards: Award[], opts: { since: string; totalRowsWithPiid: number; snapshot: string }) {
  const rate = (a: Award[]) => ({ announced: a.length, visible: a.filter((r) => r.visible).length });
  const withPct = <T extends { announced: number; visible: number }>(x: T) => ({ ...x, visible_pct: pct(x.visible, x.announced) });
  const recent = awards.filter((r) => r.date >= opts.since);
  const notVisible = recent.filter((r) => !r.visible);
  const single = notVisible.filter((r) => !r.multiple); const multi = notVisible.filter((r) => r.multiple);
  const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const windowCompleteBy = addDays(opts.snapshot, -MATCH_WINDOW_DAYS);
  const grp = (key: (r: Award) => string) => {
    const m = new Map<string, Award[]>(); for (const r of awards) { const k = key(r); (m.get(k) ?? m.set(k, []).get(k)!).push(r); }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, a]) => ({ key, ...withPct(rate(a)) }));
  };
  const gaps = awards.filter((r) => r.visible && r.gap != null && fyOf(r.date) >= 2016 && fyOf(r.date) <= 2025).map((r) => Math.abs(r.gap!));
  return {
    rules: 'dedupe first (piid, amount); multiple-award = several awards named (an order plus its parent vehicle is one award), ceiling never summed (row count only); FY Oct-Sep; visible = n_txn_30d > 0; dollars are announced face value, not obligations',
    rows_with_piid: opts.totalRowsWithPiid, unique_rows: awards.length,
    since: opts.since,
    match_window_days: MATCH_WINDOW_DAYS,
    warehouse_snapshot_date: opts.snapshot,
    since_window: {
      announced: recent.length, visible: recent.length - notVisible.length, not_visible: notVisible.length,
      single_contract_not_visible: { n: single.length, announced_usd: sum(single), by_kind: kindBlock(single) },
      multiple_award_not_visible: { n: multi.length },
      no_match_within_window_meaning: 'no warehouse transaction for the contract number within match_window_days of the announcement date at warehouse_snapshot_date; not proof the award is absent from the public record',
      with_transactions_outside_window: notVisible.filter((r) => r.txnOutsideWindow).length,
      incomplete_follow_up_window: { announced_after: windowCompleteBy, n: notVisible.filter((r) => r.date > windowCompleteBy).length },
      parsed_amount_under_7_5m: notVisible.filter((r) => r.amountNum < 7_500_000).length,
    },
    by_fiscal_year: grp((r) => `FY${fyOf(r.date)}`),
    by_month_2025_01_on: grp((r) => r.date.slice(0, 7)).filter((r) => r.key >= '2025-01'),
    matched_fy2016_2025_gap: { n: gaps.length, median_abs_gap_days: median(gaps), within_7_days_pct: pct(gaps.filter((g) => g <= 7).length, gaps.length) },
  };
}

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

function main() {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const arg = (n: string, d: string) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
  const DIR = arg('--dir', join(ROOT, 'docs', 'research', 'dod-announcements'));
  const rows = parseCsv(gunzipSync(readFileSync(join(DIR, 'awards.csv.gz'))).toString('utf8')) as unknown as AwardRow[];
  const matches = parseCsv(readFileSync(join(DIR, 'bq-match.csv'), 'utf8')) as unknown as MatchRow[];
  const awards = classify(rows, matches);
  const out = summarize(awards, { since: arg('--since', '2026-09-01'), totalRowsWithPiid: rows.filter((r) => r.piid).length, snapshot: arg('--snapshot', '2026-12-07') });
  writeFileSync(join(DIR, 'headline.json'), JSON.stringify(out, null, 1) + '\n');
  console.log(`unique ${out.unique_rows} of ${out.rows_with_piid}; since ${out.since}: ${out.since_window.announced} announced, ${out.since_window.visible} visible, ${out.since_window.not_visible} not visible`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
