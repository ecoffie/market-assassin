import { describe, it, expect, vi, afterEach } from 'vitest';
import { searchIDVContracts } from './idv-search';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('searchIDVContracts — USASpending NAICS expansion', () => {
  it('expands 3-digit and 5-digit NAICS prefixes to official 4-/6-digit children and keeps 6-digit exact', async () => {
    const posted: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      posted.push(body.filters);
      return new Response(JSON.stringify({ results: [], page_metadata: { hasNext: false } }), { status: 200 });
    });

    await searchIDVContracts({ naicsCode: '236' });
    expect(posted[0].naics_codes).toEqual({ require: ['2361', '2362'] });

    posted.length = 0;
    await searchIDVContracts({ naicsCode: '62422, 541512' });
    expect(posted[0].naics_codes).toEqual({ require: ['624221', '624229', '541512'] });
  });

  it('returns empty with zero requests for an unresolvable NAICS prefix instead of dropping the filter', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const res = await searchIDVContracts({ naicsCode: '999', page: 2, searchType: 'task' });
    expect(spy).not.toHaveBeenCalled();
    expect(res).toEqual({
      contracts: [],
      totalCount: 0,
      page: 2,
      hasNextPage: null,
      searchType: 'task_orders',
      naicsFilter: {
        requested: '999',
        applied: [],
        unresolved: ['999'],
        notQueried: true,
      },
    });
  });
});
