import { describe, it, expect, vi, afterEach } from 'vitest';
import { searchAwardsByLocation } from './awards-search';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('searchAwardsByLocation — USASpending NAICS expansion', () => {
  it('expands 3-digit and 5-digit NAICS codes to official 4-/6-digit children before calling USASpending', async () => {
    const posted: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      posted.push(body.filters);
      return new Response(JSON.stringify({ results: [], page_metadata: { hasNext: false } }), { status: 200 });
    });

    const res = await searchAwardsByLocation({ naics: '238, 62422', state: 'FL' });
    expect(res.degraded).toBe(false);
    expect(posted).toHaveLength(2);
    expect(posted[0].naics_codes).toEqual({ require: ['2381', '2382', '2383', '2389', '624221', '624229'] });
    // spending_by_award_count receives the exact same expanded NAICS list
    expect(posted[1].naics_codes).toEqual({ require: ['2381', '2382', '2383', '2389', '624221', '624229'] });
  });

  it('returns empty with zero requests for an unresolvable NAICS prefix rather than dropping the filter', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const res = await searchAwardsByLocation({ naics: '999', state: 'FL' });
    expect(spy).not.toHaveBeenCalled();
    expect(res).toMatchObject({
      awards: [],
      count: 0,
      totalEstimate: null,
      totalIsCount: false,
      requestsFired: 0,
      degraded: false,
    });
  });
});
