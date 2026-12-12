import { describe, expect, it } from 'vitest';
// @ts-expect-error .mts script import
import { classify, dedupe, fyOf, isSharedCeiling, summarize } from '../../scripts/dod-announcements/headline.mts';

const rows = [
  { date: '2016-01-15', piid: 'N0002416C0001', all_piids: 'N0002416C0001', amount: '5000', kind: 'new' },
  { date: '2016-01-16', piid: 'N0002416C0001', all_piids: 'N0002416C0001', amount: '5000', kind: 'new' }, // repost
  { date: '2016-01-16', piid: 'N0002416C0001', all_piids: 'N0002416C0001', amount: '700', kind: 'modification' }, // same piid, new amount
  { date: '2016-01-17', piid: 'W9000016D0001', all_piids: 'W9000016D0001 W9000016D0002', amount: '90000', kind: 'order' }, // multiple-award
  { date: '2016-01-18', piid: 'FA000016C0009', all_piids: 'FA000016C0009', amount: '300', kind: 'new' },
  { date: '2016-01-19', piid: '', all_piids: '', amount: '999', kind: 'new' }, // no number
];
const matches = [
  { ann_row: 0, n_txn_30d: 2, nearest_gap_days: 0 },
  { ann_row: 1, n_txn_30d: 2, nearest_gap_days: 1 },
  { ann_row: 2, n_txn: 3, n_txn_30d: 0, nearest_gap_days: 400 },
  { ann_row: 3, n_txn_30d: 0, nearest_gap_days: '' },
  { ann_row: 4, n_txn_30d: 1, nearest_gap_days: 9 },
];

describe('dod headline', () => {
  it('an order that names its parent vehicle is one award, not a shared ceiling', () => {
    expect(isSharedCeiling('N0002426F6263 N0002425D6211')).toBe(false); // order + IDIQ parent (Lockheed, 2026-09-03)
    expect(isSharedCeiling('N0038326FYY2B N0038322GYY01')).toBe(false); // order + ordering agreement (Boeing, 2026-09-04)
    expect(isSharedCeiling('W9000016D0001 W9000016D0002')).toBe(true); // two IDIQs = multiple award
    expect(isSharedCeiling('W9000016F0001 W9000016F0002')).toBe(true); // two orders
    expect(isSharedCeiling('W9000016C0001')).toBe(false);
  });
  it('fiscal year is Oct-Sep', () => { expect(fyOf('2015-10-01')).toBe(2016); expect(fyOf('2016-09-30')).toBe(2016); });
  it('dedupe keeps the first (piid, amount) and skips rows without a piid', () => {
    expect(dedupe(rows).map((r: { row: number }) => r.row)).toEqual([0, 2, 3, 4]);
  });
  it('classifies and summarizes; multiple-award ceilings are not summed or reported', () => {
    const a = classify(rows, matches);
    expect(a.map((r: any) => [r.row, r.visible, r.multiple])).toEqual([[0, true, false], [2, false, false], [3, false, true], [4, true, false]]);
    const s = summarize(a, { since: '2016-01-01', totalRowsWithPiid: 5, snapshot: '2016-02-01' });
    expect(s.unique_rows).toBe(4);
    expect(s.since_window).toMatchObject({ announced: 4, visible: 2, not_visible: 2 });
    expect(s.since_window.single_contract_not_visible).toMatchObject({ n: 1, announced_usd: 700 });
    expect(s.since_window.multiple_award_not_visible).toEqual({ n: 1 });
    expect(JSON.stringify(s)).not.toMatch(/ceiling_usd|90000/);
    expect(s.since_window).toMatchObject({ with_transactions_outside_window: 1, parsed_amount_under_7_5m: 2, incomplete_follow_up_window: { announced_after: '2016-01-02', n: 2 } });
    expect(s).toMatchObject({ match_window_days: 30, warehouse_snapshot_date: '2016-02-01' });
    expect(s.by_fiscal_year[0]).toMatchObject({ key: 'FY2016', announced: 4, visible: 2, visible_pct: 50 });
    expect(s.matched_fy2016_2025_gap).toMatchObject({ n: 2, median_abs_gap_days: 4.5 });
  });
});
