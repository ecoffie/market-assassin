import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareTopSpendingDesc, pickTopSpending, satFallbackTotal, selectChartRowSource, smallBusinessMix } from './market-research-top-spending';

type Row = { id: string; metric_top_spending: number | null; dod?: boolean };
const r = (id: string, v: number | null, dod = false): Row => ({ id, metric_top_spending: v, dod });

describe('Biggest Spender pick on the set-aside lens', () => {
  it('a NAICS result with only office rows (all unknown) has NO winner, not the first row at $0', () => {
    expect(pickTopSpending([r('ustranscom', null), r('dla-energy', null)])).toBeUndefined();
  });

  it('a verified $0 is not spend: no winner when nothing has measured positive spend', () => {
    expect(pickTopSpending([r('office', null), r('rollup', 0)])).toBeUndefined();
  });

  it('unknown rows never tie with or beat a measured row', () => {
    const rows = [r('office', null), r('rollup-zero', 0), r('coast-guard', 128_880.82), r('dla', 11_807_176.03)];
    expect(pickTopSpending(rows)?.id).toBe('dla');
  });

  it('keyword searches (metric = grounded total) still rank on total', () => {
    expect(pickTopSpending([r('a', 5_000), r('b', 9_000)])?.id).toBe('b');
  });

  it('eligibility filter (civilian_first) narrows the field', () => {
    const rows = [r('dod', 9e9, true), r('civ', 1e6)];
    expect(pickTopSpending(rows, (x) => !x.dod)?.id).toBe('civ');
  });
});

describe('compareTopSpendingDesc', () => {
  it('sorts measured values descending and unknown after every measured value (incl. $0)', () => {
    const sorted = [r('u1', null), r('z', 0), r('big', 10), r('u2', null), r('mid', 5)].sort(compareTopSpendingDesc);
    expect(sorted.map((x) => x.id)).toEqual(['big', 'mid', 'z', 'u1', 'u2']);
  });
});

describe('smallBusinessMix: numerator and denominator from the same measured rows', () => {
  const row = (v: number | null, share: number | null) => ({ setAsideSpending: v, share });
  const shareFor = (x: { share: number | null }) => x.share;
  const FULL = { fullCoverage: true };

  it('all measured + evidence of full coverage → complete, market-wide', () => {
    const m = smallBusinessMix([row(100, 0.5), row(300, 0.2)], shareFor, FULL);
    expect(m).toEqual({ status: 'complete', weighted: 110, base: 400, measuredRows: 2, totalRows: 2 });
  });

  it('all supplied rows measured but NO coverage evidence (Free 10-row slice / truncated pass) → subset', () => {
    const m = smallBusinessMix([row(100, 0.5), row(300, 0.2)], shareFor, { fullCoverage: false });
    expect(m.status).toBe('subset');
  });

  it('mixed → subset over the measured rows only; unknown is in neither sum', () => {
    const m = smallBusinessMix([row(100, 0.5), row(null, 0.9), row(null, 0.9)], shareFor, FULL);
    expect(m).toEqual({ status: 'subset', weighted: 50, base: 100, measuredRows: 1, totalRows: 3 });
  });

  it('unknown SBA share (no goaling match) is excluded from BOTH sums, not a measured 0%', () => {
    const m = smallBusinessMix([row(100, 0.5), row(900, null)], shareFor, FULL);
    expect(m).toEqual({ status: 'subset', weighted: 50, base: 100, measuredRows: 1, totalRows: 2 });
  });

  it('all unknown → unavailable (no figure; caller must not substitute SAT spend)', () => {
    const m = smallBusinessMix([row(null, 0.5), row(null, 0.2)], shareFor, FULL);
    expect(m.status).toBe('unavailable');
    expect(m.base).toBe(0);
  });
});

describe('Q5 Gap 2 — selectChartRowSource: coverage flag stays paired with its row population', () => {
  it('uses AgencyTable rows + AgencyTable coverage once table rows arrive (never bootstrap coverage)', () => {
    const picked = selectChartRowSource(
      { rows: [{ id: 't1' }], setAsideFullCoverage: false },
      { rows: [{ id: 'b1' }], setAsideFullCoverage: true },
    );
    expect(picked.rows).toEqual([{ id: 't1' }]);
    expect(picked.setAsideFullCoverage).toBe(false);
  });

  it('falls back to bootstrap rows + bootstrap coverage before AgencyTable reports', () => {
    const picked = selectChartRowSource(
      { rows: [], setAsideFullCoverage: true },
      { rows: [{ id: 'b1' }], setAsideFullCoverage: false },
    );
    expect(picked.rows).toEqual([{ id: 'b1' }]);
    expect(picked.setAsideFullCoverage).toBe(false);
  });
});

describe('Q5 Gap 3 — satFallbackTotal: suppress coveredByRollup offices ONLY when an established rollup is in the same sum', () => {
  it('suppresses coveredByRollup office when its matching rollup with established SAT is present (no double-count)', () => {
    const total = satFallbackTotal([
      { id: 'cat:VETERANS HEALTH ADMINISTRATION', name: 'Veterans Health Administration', subAgency: 'Veterans Health Administration', isRollup: true, satSpending: 1_200_000, satEstablished: true },
      { id: 'va-off-1', name: 'VA Network 8', subAgency: 'Veterans Health Administration', isRollup: false, coveredByRollup: true, satSpending: 350_000 },
    ]);
    expect(total).toBe(1_200_000);
  });

  it('keeps coveredByRollup office when its rollup was cut from the slice (Free top-10)', () => {
    const total = satFallbackTotal([
      { id: 'va-off-1', name: 'VA Network 8', subAgency: 'Veterans Health Administration', isRollup: false, coveredByRollup: true, satSpending: 350_000 },
    ]);
    expect(total).toBe(350_000);
  });

  it('keeps coveredByRollup office when its rollup is present but the SAT pass failed (satEstablished=false)', () => {
    const total = satFallbackTotal([
      { id: 'cat:VETERANS HEALTH ADMINISTRATION', name: 'Veterans Health Administration', subAgency: 'Veterans Health Administration', isRollup: true, satSpending: 0, satEstablished: false },
      { id: 'va-off-1', name: 'VA Network 8', subAgency: 'Veterans Health Administration', isRollup: false, coveredByRollup: true, satSpending: 350_000 },
    ]);
    expect(total).toBe(350_000);
  });

  it('suppresses coveredByRollup office when its rollup has an established $0 SAT pass', () => {
    const total = satFallbackTotal([
      { id: 'cat:VETERANS HEALTH ADMINISTRATION', name: 'Veterans Health Administration', subAgency: 'Veterans Health Administration', isRollup: true, satSpending: 0, satEstablished: true },
      { id: 'va-off-1', name: 'VA Network 8', subAgency: 'Veterans Health Administration', isRollup: false, coveredByRollup: true, satSpending: 350_000 },
    ]);
    expect(total).toBe(0);
  });
});

describe('wiring: unknown stays unknown in the ranking path', () => {
  const strip = (s: string) => s.replace(/\/\/.*$/gm, '');
  const panel = strip(readFileSync(join(__dirname, 'MarketResearchPanel.tsx'), 'utf8'));
  const route = strip(readFileSync(join(__dirname, '../../../app/api/app/target-market-research/route.ts'), 'utf8'));

  it('the route never coalesces metric_top_spending to 0', () => {
    expect(route).not.toMatch(/metric_top_spending:[^\n]*\?\?\s*0/);
    expect(route).not.toMatch(/metric_top_spending:[^\n]*\|\|\s*0/);
  });

  it('the Small Business Mix chart no longer sums `setAsideSpending || 0` and passes the mix status', () => {
    expect(panel).not.toMatch(/sum \+ \(row\.setAsideSpending\s*\|\|\s*0\)/);
    expect(panel).toMatch(/smallBusinessMix\(chartRows, sbShareForRow, /);
    expect(panel).toMatch(/mix=\{chartSbMix\}/);
  });

  it('complete requires coverage evidence from the response; unknown SBA share is null, not 0', () => {
    expect(panel).toMatch(/fullCoverage: tmrSetAsideFullCoverage/);
    expect(panel).toMatch(/data\.set_aside_complete === true && !data\.free_tier_limited/);
    expect(panel).toMatch(/parentSbShareMap\[row\.name\] \?\?\s*null;/);
  });

  it('the SAT-spend fallback sums a rollup OR its offices, never both', () => {
    expect(panel).toMatch(/satFallbackTotal\(chartRows\)/);
  });

  it('the panel ranks/picks the set-aside lens with the null-safe helpers', () => {
    expect(panel).not.toMatch(/b\.metric_top_spending\s*-\s*a\.metric_top_spending/);
    expect(panel).toMatch(/pickTopSpending\(rows\)/);
    expect(panel).toMatch(/copy\.sort\(compareTopSpendingDesc\)/);
  });
});
