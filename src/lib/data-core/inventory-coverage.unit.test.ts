import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { coverageTotals, type CoverageDataset } from './inventory-coverage';

const ds = (key: string, state: string, n: number | null, extra: Partial<CoverageDataset> = {}): CoverageDataset =>
  ({ key, label: key, kind: 'source_corpus', surface: { state }, headlineContribution: n, ...extra });

describe('Customer Coverage: an unmeasured source is unknown, never 0', () => {
  it('excludes the unknown, names it, and marks every total that includes it as a lower bound', () => {
    const t = coverageTotals([
      ds('sam', 'customer_readable', 100),
      ds('gao_protest_decisions', 'internal_only', null), // table not applied yet
      ds('kb', 'internal_only', 40),
      ds('awards', 'customer_readable', 9_999, { grain: 'transaction' }), // transaction grain excluded, not blended
      ds('derived', 'customer_readable', 5, { kind: 'derived_index' }),
    ]);
    expect(t.measuredTotal).toBe(140);
    expect(t.readableMeasured).toBe(100);
    expect(t.readableIsLowerBound).toBe(false);
    expect(t.unmeasured).toEqual(['gao_protest_decisions']);
    expect(t.bySurface.find((r) => r.s === 'internal_only')).toEqual({ s: 'internal_only', measured: 40, unmeasured: ['gao_protest_decisions'] });
  });
  it('a readable source that is unmeasured makes the readable figure a lower bound', () => {
    expect(coverageTotals([ds('a', 'customer_readable', 10), ds('b', 'customer_readable', null)]).readableIsLowerBound).toBe(true);
  });
  it('the chart uses it and shows the unmeasured note (no `headlineContribution ?? 0` sum)', () => {
    const src = readFileSync(`${process.cwd()}/src/app/admin/data-inventory/charts.tsx`, 'utf8');
    const chart = src.slice(src.indexOf('export function CustomerCoverageChart'), src.indexOf('// 4. INTELLIGENCE STACK'));
    expect(chart).toContain('coverageTotals(datasets)');
    expect(chart).not.toMatch(/headlineContribution \?\? 0/);
    expect(chart).toContain('data-testid="coverage-unmeasured"');
  });
});
