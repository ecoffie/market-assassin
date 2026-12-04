/**
 * micc MRR (the 'micc-mrr' panel path): a failed supplier query is UNKNOWN, never "0 small businesses → full and
 * open" (MRR audit, 2026-11-28); the count is described as the dollar screen it is, not a SAM size determination.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let mode: 'throw' | 'ok' = 'throw';
vi.mock('@/lib/bigquery/recipients', () => ({
  procurementHistoryByCode: vi.fn(async () => []),
  findCapableSmallBusinesses: vi.fn(async (o: { maxObligated: number }) => {
    if (mode === 'throw') throw new Error('BigQuery quota');
    return { rows: [{ recipient_uei: 'U', recipient_name: 'A', total_obligated: 1e6, award_count: 2, won_set_aside: true }], total: o.maxObligated === 25_000_000 ? 3 : 12 };
  }),
}));
vi.mock('@/lib/market/keyword-coverage', () => ({ queryKeywordCoverage: vi.fn(async () => ({ status: 'NOT_ESTABLISHED' })), codeMarketSize: vi.fn(async () => null) }));

const { buildMrr } = await import('./mrr');

beforeEach(() => { mode = 'throw'; });

describe('buildMrr set-aside recommendation', () => {
  it('a thrown supplier query → Undetermined, never "Only 0 … full and open"', async () => {
    const r = await buildMrr({ naics: '541330', psc: 'R425' } as never) as unknown as { smallBizRecommendation: { recommendedSetAside: string; rationale: string }; marketIntel: { smallBusinessCount: number | null; supplierCount: number | null } };
    expect(r.marketIntel.smallBusinessCount).toBeNull();
    expect(r.marketIntel.supplierCount).toBeNull();
    expect(r.smallBizRecommendation.recommendedSetAside).toBe('Not determined here — use the full Market Research Report');
    expect(r.smallBizRecommendation.rationale).not.toMatch(/Only 0/);
    expect(r.smallBizRecommendation.rationale).toMatch(/could not be run .*not "0 small businesses"/);
  });
  it('a measured dollar-screen count is context only: never a set-aside or full-and-open recommendation (Ralph, 2026-11-29)', async () => {
    mode = 'ok';
    const r = await buildMrr({ naics: '541330', psc: 'R425' } as never) as unknown as { smallBizRecommendation: { recommendedSetAside: string; rationale: string } };
    expect(r.smallBizRecommendation.recommendedSetAside).toBe('Not determined here — use the full Market Research Report');
    const why = r.smallBizRecommendation.rationale;
    expect(why).toMatch(/contract total of \$25M or less/);
    expect(why).toMatch(/cannot support or rule out a set-aside/);
    expect(why).toMatch(/full Market Research Report/);
    expect(why).not.toMatch(/set-aside is recommended|recommend full and open|rule of two" supported|below the threshold/i);
  });
});
