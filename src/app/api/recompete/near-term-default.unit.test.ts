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

