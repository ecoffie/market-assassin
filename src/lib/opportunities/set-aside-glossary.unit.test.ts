/**
 * Customer call (2026-12): a rep read "Full and Open" on a Coming soon row as "open to bid now".
 * It means full and open competition (FAR Part 6): not reserved for small business. The FIND
 * presentation and get_agency_forecasts must carry that plain meaning so the host never repeats it.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/forecasts/query', () => ({
  queryForecastsWithFallback: vi.fn(async () => ({
    forecasts: [{ title: 'Janitorial services', agency: 'NAVY', set_aside_type: 'Full and Open', fiscal_year: 2031 }],
    total: 1, degraded: false, sources: [], served_from: 'live', snapshot_at: null,
  })),
}));

const { buildFindPresentation } = await import('./find-opportunities');
const { agencyForecasts } = await import('@/mcp/tools/forecasts');

const ruleOf = (rules: readonly string[]) => rules.find((r) => r.startsWith('SET-ASIDE PLAIN MEANING'));

describe('set-aside plain meaning in the find_opportunities presentation', () => {
  const line = ruleOf(buildFindPresentation().host_rules);

  it('glosses Full and Open as any business can compete, and says it is not open for bids now', () => {
    expect(line).toBeTruthy();
    expect(line).toMatch(/Full and Open[^·]*any business[^·]*not reserved for small business/);
    expect(line).toMatch(/Full and Open[^·]*does NOT mean open for bids now/);
  });

  it('glosses TBD as not decided, never full and open', () => {
    expect(line).toMatch(/TBD[^·]*not decided/);
  });

  it('glosses the small-business set-aside groups that forecast data is classified into', () => {
    for (const label of ['Small Business (total or partial)', '8(a)', 'HUBZone', 'SDVOSB', 'VOSB', 'WOSB']) {
      expect(line).toContain(label);
    }
  });

  it('ships on company-anchored FIND calls too', () => {
    expect(ruleOf(buildFindPresentation(true).host_rules)).toBe(line);
  });
});

describe('get_agency_forecasts carries the same gloss', () => {
  it('returns the plain meaning in _meta next to the set-aside labels', async () => {
    const r = await agencyForecasts({ naics: '561720' });
    expect(r._meta.set_aside_meaning).toBe(ruleOf(buildFindPresentation().host_rules));
  });
});
