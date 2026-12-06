import { describe, expect, it } from 'vitest';
import {
  aggregateByDay, defaultDailyCeiling, evaluateSpendDay, historyFor, pricedCost, describeSpendBreach, type UsageRow,
} from './spend-watch';

// Fixed historical dates (no wall clock involved).
const row = (day: string, usd: number | string | null, provider = 'openai', tool = 'mindy_chat', model = 'gpt-x'): UsageRow =>
  ({ created_at: `${day}T12:00:00Z`, provider, tool, model, cost_usd: usd });
const week = (usdPerDay: number, extra: Partial<UsageRow> = {}) =>
  ['2015-06-01', '2015-06-02', '2015-06-03', '2015-06-04', '2015-06-05', '2015-06-06', '2015-06-07']
    .map((d) => ({ ...row(d, usdPerDay), ...extra }));

describe('spend-watch', () => {
  it('an unpriced row is counted, never added as $0', () => {
    expect(pricedCost(null)).toBeNull();
    expect(pricedCost('abc')).toBeNull();
    expect(pricedCost('1.25')).toBe(1.25);
    const a = aggregateByDay([row('2015-06-08', null), row('2015-06-08', 2)]).get('2015-06-08')!;
    expect(a.rows).toBe(2);
    expect(a.unpriced).toBe(1);
    expect(a.total).toBe(2);
  });

  it('an incomplete read is UNKNOWN, not "no breach"', () => {
    const r = evaluateSpendDay(new Map(), '2015-06-08', { complete: false, reason: 'page 3 failed' });
    expect(r).toEqual({ kind: 'unknown', day: '2015-06-08', reason: 'page 3 failed' });
  });

  it('history days without rows are a measured $0 inside a complete read', () => {
    const h = historyFor(aggregateByDay([row('2015-06-07', 4)]), '2015-06-08');
    expect(h.map((x) => x.total)).toEqual([0, 0, 0, 0, 0, 0, 4]);
  });

  it('default ceiling is 2x the median daily total; none without history', () => {
    const byDay = aggregateByDay(week(10));
    expect(defaultDailyCeiling(historyFor(byDay, '2015-06-08'))).toBe(20);
    expect(defaultDailyCeiling(historyFor(new Map(), '2015-06-08'))).toBeNull();
  });

  it('daily_total fires above the ceiling, and a configured ceiling wins', () => {
    const byDay = aggregateByDay([...week(10), row('2015-06-08', 25)]);
    const r = evaluateSpendDay(byDay, '2015-06-08', { complete: true });
    expect(r.kind === 'measured' && r.breaches.some((b) => b.kind === 'daily_total')).toBe(true);
    const cfg = evaluateSpendDay(byDay, '2015-06-08', { complete: true, dailyUsd: 100 });
    expect(cfg.kind === 'measured' && cfg.breaches.some((b) => b.kind === 'daily_total')).toBe(false);
  });

  it('spike fires above 3x the median and above the $5 floor; pennies never alert', () => {
    const byDay = aggregateByDay([...week(2), row('2015-06-08', 7)]);
    const r = evaluateSpendDay(byDay, '2015-06-08', { complete: true, dailyUsd: 1000 });
    expect(r.kind === 'measured' && r.breaches.filter((b) => b.kind === 'spike').length).toBe(2); // provider + tool
    const small = aggregateByDay([...week(0.5), row('2015-06-08', 4)]);
    const s = evaluateSpendDay(small, '2015-06-08', { complete: true, dailyUsd: 1000 });
    expect(s.kind === 'measured' && s.breaches.length).toBe(0); // 8x, but under the $5 floor
  });

  it('a new provider/tool above the floor is a new_spender', () => {
    const byDay = aggregateByDay([...week(10), row('2015-06-08', 6, 'claude', 'regression_suite')]);
    const r = evaluateSpendDay(byDay, '2015-06-08', { complete: true, dailyUsd: 1000 });
    expect(r.kind === 'measured' && r.breaches.map((b) => `${b.kind}:${'key' in b ? b.key : ''}`).sort())
      .toEqual(['new_spender:claude', 'new_spender:regression_suite']);
  });

  it('steady spend raises nothing', () => {
    const byDay = aggregateByDay([...week(10), row('2015-06-08', 11)]);
    const r = evaluateSpendDay(byDay, '2015-06-08', { complete: true });
    expect(r.kind === 'measured' && r.breaches).toEqual([]);
  });

  it('describes each breach with both sides', () => {
    expect(describeSpendBreach({ kind: 'spike', day: 'd', dim: 'tool', key: 't', usd: 9, median: 2, multiple: 4.5 }))
      .toContain('$9.00 vs 7-day median $2.00 (4.5x)');
  });
});
