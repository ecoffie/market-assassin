/**
 * /api/recompete 3-month near-term default (#2305 follow-up / #3045).
 *
 * Parity with MCP get_expiring_contracts and Coming back alerts:
 *   - Default (monthsMin omitted, months > 3): excludes contracts ending within 3 months,
 *     and returns an exact count of excluded near-term records under the same filters.
 *   - Explicit monthsMin=0 ("Show all"): restores the full list from today forward.
 *   - Short window (months <= 3): includes near-term rows directly with no exclusion.
 *   - Failed/missing count query: near_term.excluded_count is null (unknown ≠ 0, never 0).
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addMonthsIso, federalToday } from '@/lib/dates/federal-day';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

vi.mock('@/lib/two-factor-session', () => ({
  requireMIAuthSession: vi.fn(() => ({ ok: true, email: 'user@example.com' })),
}));
vi.mock('@/lib/resilience/last-good', () => ({
  saveSnapshot: vi.fn(async () => undefined),
  readSnapshot: vi.fn(async () => null),
  freshMeta: () => ({}),
  degradedMeta: (savedAt: string) => ({ _degraded: true, _servedAt: savedAt }),
}));
vi.mock('@/lib/market/vocabulary', () => ({
  getVocabulary: vi.fn(async () => []),
}));

interface CapturedCall {
  selectArgs: unknown[];
  filters: Array<[string, ...unknown[]]>;
}

const calls: CapturedCall[] = [];
let listRows: Array<Record<string, unknown>> = [];
let countResponse: { count: number | null; error: { message: string } | null } = { count: 7, error: null };

function makeBuilder() {
  const captured: CapturedCall = { selectArgs: [], filters: [] };
  calls.push(captured);
  let isHeadCount = false;

  const builder: Record<string, unknown> = {
    select: (...args: unknown[]) => {
      captured.selectArgs = args;
      if (args[1] && typeof args[1] === 'object' && (args[1] as { head?: boolean }).head) {
        isHeadCount = true;
      }
      return builder;
    },
    gt: (col: string, val: unknown) => { captured.filters.push(['gt', col, val]); return builder; },
    lte: (col: string, val: unknown) => { captured.filters.push(['lte', col, val]); return builder; },
    lt: (col: string, val: unknown) => { captured.filters.push(['lt', col, val]); return builder; },
    gte: (col: string, val: unknown) => { captured.filters.push(['gte', col, val]); return builder; },
    eq: (col: string, val: unknown) => { captured.filters.push(['eq', col, val]); return builder; },
    like: (col: string, val: unknown) => { captured.filters.push(['like', col, val]); return builder; },
    ilike: (col: string, val: unknown) => { captured.filters.push(['ilike', col, val]); return builder; },
    is: (col: string, val: unknown) => { captured.filters.push(['is', col, val]); return builder; },
    or: (expr: string) => { captured.filters.push(['or', expr]); return builder; },
    order: () => builder,
    range: () => builder,
    then: (resolve: (v: unknown) => void) => {
      if (isHeadCount) {
        resolve({ count: countResponse.count, error: countResponse.error });
      } else {
        resolve({ data: listRows, error: null });
      }
    },
  };
  return builder;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => makeBuilder(),
  }),
}));

const { GET } = await import('./route');

const FIXED_NOW = new Date('2025-06-15T15:00:00Z');
const TODAY = federalToday(FIXED_NOW);
const THREE_MONTHS = addMonthsIso(TODAY, 3);
const TWENTY_FOUR_MONTHS = addMonthsIso(TODAY, 24);

function makeRow(id: string, endDate: string) {
  return {
    id,
    contract_id: `CONT_${id}`,
    award_id: `AWD_${id}`,
    incumbent_name: 'ACME GOV LLC',
    awarding_agency: 'Department of Veterans Affairs',
    naics_code: '541512',
    description: 'IT infrastructure support',
    total_obligation: 1_500_000,
    potential_total_value: 2_000_000,
    period_of_performance_start: '2022-01-01',
    period_of_performance_current_end: endDate,
    place_of_performance_state: 'VA',
    recompete_likelihood: 'high',
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(FIXED_NOW);
  calls.length = 0;
  listRows = [makeRow('R1', '2026-01-15')];
  countResponse = { count: 7, error: null };
});

afterEach(() => {
  vi.useRealTimers();
});

describe('/api/recompete 3-month near-term default', () => {
  it('the panel opt-in (monthsMin=3) omits contracts ending within 3 months and returns the exact near_term count (MCP bounds)', async () => {
    const res = await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=24&monthsMin=3'));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.success).toBe(true);
    expect(body.query.monthsMin).toBe(3);
    expect(body.near_term).toEqual({
      months: 3,
      excluded_count: 7,
      excluded_count_basis: 'records',
      include_with: 'monthsMin=0',
    });

    // Main list query starts at today + 3 months (same date math as get_expiring_contracts).
    expect(calls).toHaveLength(2);
    // #3045 item 4: the exact-3-month day is LISTED (gte), never counted near-term (lt) — the alerts' rule.
    expect(calls[0].filters).toContainEqual(['gte', 'period_of_performance_current_end', THREE_MONTHS]);
    expect(calls[0].filters).toContainEqual(['lte', 'period_of_performance_current_end', TWENTY_FOUR_MONTHS]);
    expect(calls[0].filters).toContainEqual(['eq', 'naics_code', '541512']);

    // Near-term count query covers (today, today + 3 months) under the exact same filters.
    expect(calls[1].filters).toContainEqual(['gt', 'period_of_performance_current_end', TODAY]);
    expect(calls[1].filters).toContainEqual(['lt', 'period_of_performance_current_end', THREE_MONTHS]);
    expect(calls[1].filters).toContainEqual(['eq', 'naics_code', '541512']);
  });

  it('monthsMin=0 restores the full list from today with no near_term exclusion', async () => {
    const res = await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=24&monthsMin=0'));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.query.monthsMin).toBe(0);
    expect(body.near_term).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].filters).toContainEqual(['gt', 'period_of_performance_current_end', TODAY]);
    expect(calls[0].filters).toContainEqual(['lte', 'period_of_performance_current_end', TWENTY_FOUR_MONTHS]);
  });

  it('short window (months<=3) includes near-term rows directly with no exclusion', async () => {
    const res = await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=3'));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.query.monthsMin).toBe(0);
    expect(body.near_term).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].filters).toContainEqual(['gt', 'period_of_performance_current_end', TODAY]);
    expect(calls[0].filters).toContainEqual(['lte', 'period_of_performance_current_end', THREE_MONTHS]);
  });

  it('unknown is never 0: failed or missing near-term count returns excluded_count=null', async () => {
    countResponse = { count: null, error: { message: 'timeout' } };
    const res = await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=24&monthsMin=3'));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.near_term).toEqual({
      months: 3,
      excluded_count: null,
      excluded_count_basis: 'records',
      include_with: 'monthsMin=0',
    });
  });

  it('PANEL-ONLY contract: an outside caller that omits monthsMin gets every date from today, exactly as before', async () => {
    const res = await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=12'));
    const body = await res.json();
    expect(body.query.monthsMin).toBe(0);
    expect(body.near_term).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].filters).toContainEqual(['gt', 'period_of_performance_current_end', TODAY]);
  });

  it('months is not capped: months=72&monthsMin=0 keeps months 61-72', async () => {
    const res = await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=72&monthsMin=0'));
    const body = await res.json();
    expect(body.query.months).toBe(72);
    expect(calls[0].filters).toContainEqual(['lte', 'period_of_performance_current_end', addMonthsIso(TODAY, 72)]);
  });

  it('the near-term count covers exactly the excluded window (monthsMin=6 counts (today, today+6mo))', async () => {
    const res = await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=24&monthsMin=6'));
    const body = await res.json();
    expect(body.near_term).toMatchObject({ months: 6, excluded_count: 7 });
    expect(calls[0].filters).toContainEqual(['gte', 'period_of_performance_current_end', addMonthsIso(TODAY, 6)]);
    expect(calls[1].filters).toContainEqual(['lt', 'period_of_performance_current_end', addMonthsIso(TODAY, 6)]);
  });

  it('monthsMin that leaves no window (>= months) is a clear 400, never an empty list', async () => {
    for (const q of ['months=3&monthsMin=3', 'months=6&monthsMin=6', 'months=6&monthsMin=9']) {
      calls.length = 0;
      const res = await GET(new NextRequest(`http://localhost/api/recompete?naics=541512&${q}`));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/monthsMin must be less than months/);
      expect(calls).toHaveLength(0);
    }
  });
});

describe('/api/recompete #3100 follow-ups (same-day fresh Show-all count & Jan-31 month-end window)', () => {
  it('countNearTerm=3 with monthsMin=0 returns a fresh server near_term_count for (today, today+3mo) while keeping near_term=null', async () => {
    countResponse = { count: 17, error: null };
    const res = await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=24&monthsMin=0&countNearTerm=3'));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.query.monthsMin).toBe(0);
    expect(body.near_term).toBeNull();
    expect(body.near_term_count).toEqual({
      months: 3,
      count: 17,
      count_basis: 'records',
    });

    // Main list covers (today, today+24mo]; fresh count covers (today, today+3mo) under the same filters.
    expect(calls).toHaveLength(2);
    expect(calls[0].filters).toContainEqual(['gt', 'period_of_performance_current_end', TODAY]);
    expect(calls[0].filters).toContainEqual(['lte', 'period_of_performance_current_end', TWENTY_FOUR_MONTHS]);
    expect(calls[1].filters).toContainEqual(['gt', 'period_of_performance_current_end', TODAY]);
    expect(calls[1].filters).toContainEqual(['lt', 'period_of_performance_current_end', THREE_MONTHS]);
    expect(calls[1].filters).toContainEqual(['eq', 'naics_code', '541512']);
  });

  it('unknown is never 0: failed countNearTerm query returns near_term_count.count=null', async () => {
    countResponse = { count: null, error: { message: 'timeout' } };
    const res = await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=24&monthsMin=0&countNearTerm=3'));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.near_term).toBeNull();
    expect(body.near_term_count).toEqual({
      months: 3,
      count: null,
      count_basis: 'records',
    });
  });

  it('invalid countNearTerm (non-integer, <=0, >= months, or combined with nonzero monthsMin) returns 400', async () => {
    for (const [q, pattern] of [
      ['months=3&monthsMin=0&countNearTerm=3', /countNearTerm must be less than months/],
      ['months=6&monthsMin=0&countNearTerm=9', /countNearTerm must be less than months/],
      ['months=24&monthsMin=0&countNearTerm=0.5', /countNearTerm must be a positive integer/],
      ['months=24&monthsMin=0&countNearTerm=0', /countNearTerm must be a positive integer/],
      ['months=24&monthsMin=0&countNearTerm=abc', /countNearTerm must be a positive integer/],
      ['months=24&monthsMin=3&countNearTerm=2', /countNearTerm cannot be combined with a nonzero monthsMin/],
    ] as const) {
      calls.length = 0;
      const res = await GET(new NextRequest(`http://localhost/api/recompete?naics=541512&${q}`));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(pattern);
      expect(calls).toHaveLength(0);
    }
  });

  it('Jan 31 month-end window uses clamped calendar-month math (Feb 28/29, Apr 30) consistently across omitted monthsMin, monthsMin=0, and monthsMin=3', async () => {
    // Non-leap year: 2025-01-31 (10:00 AM Eastern)
    vi.setSystemTime(new Date('2025-01-31T15:00:00Z'));

    // Omitted monthsMin and monthsMin=0 agree: Jan 31 + 1 month clamps to Feb 28 (never March 3)
    calls.length = 0;
    await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=1'));
    expect(calls[0].filters).toContainEqual(['gt', 'period_of_performance_current_end', '2025-01-31']);
    expect(calls[0].filters).toContainEqual(['lte', 'period_of_performance_current_end', '2025-02-28']);

    calls.length = 0;
    await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=1&monthsMin=0'));
    expect(calls[0].filters).toContainEqual(['gt', 'period_of_performance_current_end', '2025-01-31']);
    expect(calls[0].filters).toContainEqual(['lte', 'period_of_performance_current_end', '2025-02-28']);

    // monthsMin=3 has zero gap day: near-term count excludes Apr 30 and the main list includes it
    calls.length = 0;
    await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=12&monthsMin=3'));
    expect(calls[0].filters).toContainEqual(['gte', 'period_of_performance_current_end', '2025-04-30']);
    expect(calls[1].filters).toContainEqual(['lt', 'period_of_performance_current_end', '2025-04-30']);

    // Leap year: 2024-01-31 + 1 month clamps to Feb 29 (never March 2)
    vi.setSystemTime(new Date('2024-01-31T15:00:00Z'));
    calls.length = 0;
    await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=1'));
    expect(calls[0].filters).toContainEqual(['lte', 'period_of_performance_current_end', '2024-02-29']);
  });
});


describe('/api/recompete follow_on_outcome (dark, #3153 guard)', () => {
  it('every contract carries an unknown outcome and no extra query runs while no follow-on source is verified', async () => {
    const res = await GET(new NextRequest('http://localhost/api/recompete?naics=541512&months=24&monthsMin=0'));
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.contracts.length).toBeGreaterThan(0);
    for (const c of body.contracts) expect(c.follow_on_outcome).toMatchObject({ status: 'unknown', label: 'Follow-on not established yet' });
    // Only the list query ran (no follow-on link lookup): monthsMin=0 skips the near-term count.
    expect(calls.every((c) => !c.filters.some(([op, col]) => op === 'in' && col === 'predecessor_piid'))).toBe(true);
  });
});
