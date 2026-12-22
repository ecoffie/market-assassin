/**
 * queryForecasts state-filter normalization (Step 44 unseen-12 AP-H7 regression):
 * Passing full state name "Oklahoma" used to emit `pop_state.ilike.%Oklahoma%`, returning 0 rows
 * against 2-letter codes ("OK") and hiding FAA_MMAC_FY26_065.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Call = [string, ...unknown[]];
const calls: Call[] = [];
let response: { data: unknown; error: unknown; count: number | null } = { data: [], error: null, count: 0 };

function builder() {
  const b: Record<string, unknown> = {};
  for (const m of ['from', 'select', 'eq', 'ilike', 'or', 'limit']) {
    b[m] = (...args: unknown[]) => {
      calls.push([m, ...args]);
      return b;
    };
  }
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(response).then(res, rej);
  return b;
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => builder() }));

import { queryForecasts, forecastStateOrExpr } from './query';

beforeEach(() => {
  calls.length = 0;
  response = { data: [], error: null, count: 0 };
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://stub.local';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'stub';
});

describe('forecastStateOrExpr / queryForecasts — full state name & 2-letter parity', () => {
  it('normalizes "Oklahoma" and "OK" to the same anchored OR matching both code and full-name forms', () => {
    expect(forecastStateOrExpr('')).toBeNull();
    expect(forecastStateOrExpr(null)).toBeNull();
    expect(forecastStateOrExpr('Pacific')).toBeNull();
    const fromFull = forecastStateOrExpr('Oklahoma');
    const fromCode = forecastStateOrExpr('ok');
    expect(fromFull).toBe(fromCode);
    expect(fromFull).toContain('pop_state.ilike.OK');
    expect(fromFull).toContain('pop_state.ilike."OK %"');
    expect(fromFull).toContain('pop_state.ilike."%, OK"');
    expect(fromFull).toContain('pop_state.ilike."%,OK"');
    expect(fromFull).toContain('pop_state.ilike."%, OK %"');
    expect(fromFull).toContain('pop_state.ilike."Oklahoma"');
    expect(fromFull).toContain('pop_state.ilike."Oklahoma %"');
    // Must double-quote patterns with spaces, commas, or dots (e.g. U.S. Virgin Islands) for PostgREST `.or()`.
    expect(forecastStateOrExpr('VI')).toContain('pop_state.ilike."U.S. Virgin Islands"');
    // Must never use bare `%OK%` (would match BROOKLYN / SPOKANE) or `%Virginia%` (would match West Virginia).
    expect(fromFull).not.toContain('%OK%');
  });

  it('does not substring-match "West Virginia" when filtering for "Virginia"', () => {
    const va = forecastStateOrExpr('Virginia');
    expect(va).not.toContain('%Virginia%');
    expect(va).toContain('pop_state.ilike."Virginia"');
    expect(va).toContain('pop_state.ilike.VA');
  });

  it('queryForecasts emits the normalized state OR for "Oklahoma" and falls back safely for unknown tokens', async () => {
    await queryForecasts({ agency: 'FAA', state: 'Oklahoma' });
    const stateOr = calls.find((c) => c[0] === 'or' && String(c[1]).includes('pop_state.ilike.OK'));
    expect(stateOr).toBeDefined();

    calls.length = 0;
    await queryForecasts({ state: 'Pacific' });
    expect(calls).toContainEqual(['ilike', 'pop_state', '%Pacific%']);
  });

  it('returns degraded=true on query error rather than empty grounded forecasts', async () => {
    response = { data: null, error: { message: 'connection reset' }, count: null };
    const r = await queryForecasts({ agency: 'FAA', state: 'Oklahoma' });
    expect(r.degraded).toBe(true);
    expect(r.forecasts).toEqual([]);
  });
});
