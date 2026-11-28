/** D2 (ii): the agency-scoped Contractors query sums NET obligations (deobligations kept), not gross positive. */
import { describe, it, expect, vi } from 'vitest';

const captured: Array<{ query: string; cacheKey: string }> = [];
vi.mock('./cache', async (orig) => ({
  ...(await orig<typeof import('./cache')>()),
  queryCached: vi.fn(async (o: { query: string; cacheKey: string }) => { captured.push({ query: o.query, cacheKey: o.cacheKey }); return []; }),
  bqResultState: vi.fn(() => 'ok'),
}));

const { searchRecipients } = await import('./recipients');

describe('agency path SQL', () => {
  it('no obligation_amount > 0 row filter; positive-only counts; HAVING net > 0; cache key bumped', async () => {
    await searchRecipients({ agency: 'Department of Veterans Affairs', naics: '238220', state: 'GA', liveBq: true } as never);
    const q = captured.find((c) => c.cacheKey.startsWith('recipient-search-agency:'));
    expect(q).toBeTruthy();
    const where = q!.query.slice(q!.query.indexOf('WHERE'), q!.query.indexOf('GROUP BY'));
    expect(where).not.toMatch(/obligation_amount\s*>\s*0/);
    expect(q!.query).toMatch(/SUM\(obligation_amount\) AS total_obligated/);
    expect(q!.query).toMatch(/COUNT\(DISTINCT IF\(obligation_amount > 0, award_id, NULL\)\) AS award_count/);
    expect(q!.query).toMatch(/HAVING SUM\(obligation_amount\) > 0/);
    expect(q!.cacheKey).toMatch(/:v3/);
  });
});
