import { INTERNAL_TEAM_EMAILS } from '@/lib/access/staff-role';
/**
 * Monthly LLM spend: every row of the month is summed (paged past PostgREST's 1,000-row response cap), and admin,
 * staff and the internal team are never held to the monthly dollar limit (Eric, 2026-11-25).
 */
import { describe, it, expect, vi } from 'vitest';
const noted = vi.hoisted(() => ({ n: 0 }));
vi.mock('./budget-fail-open-alert', () => ({ scheduleBudgetFailOpenAlert: () => { noted.n++; } }));

const rows = vi.hoisted(() => ({ all: [] as Array<{ cost_usd: number }>, ranges: [] as Array<[number, number]>, failFrom: null as number | null, throws: false }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'gte', 'order']) q[m] = () => q;
      q.range = async (a: number, b: number) => {
        rows.ranges.push([a, b]);
        if (rows.failFrom != null && a >= rows.failFrom) {
          if (rows.throws) throw new Error('network');
          return { data: null, error: { message: 'canceling statement due to statement timeout' } };
        }
        return { data: rows.all.slice(a, b + 1), error: null };
      };
      q.insert = async () => ({ error: null });
      return q;
    },
  }),
}));

describe('getUserMonthSpend', () => {
  it('sums every row of the month, past the 1,000-row page (2,500 rows of $0.01 = $25)', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
    rows.all = Array.from({ length: 2500 }, () => ({ cost_usd: 0.01 }));
    rows.ranges.length = 0;
    const { getUserMonthSpend } = await import('./usage-cost');
    expect(await getUserMonthSpend('heavy@example.com')).toBeCloseTo(25, 6);
    expect(rows.ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });
});

describe('isUserOverBudget', () => {
  it('a customer over the limit is over; admin, staff and the internal team never are', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
    rows.all = Array.from({ length: 1500 }, () => ({ cost_usd: 0.02 })); // $30 > $15
    const { isUserOverBudget } = await import('./usage-cost');
    expect(await isUserOverBudget('customer@example.com')).toBe(true);
    expect(await isUserOverBudget('eric@govcongiants.com')).toBe(false);
    expect(INTERNAL_TEAM_EMAILS.size).toBeGreaterThan(0);
    for (const email of INTERNAL_TEAM_EMAILS) {
      expect(await isUserOverBudget(email)).toBe(false);
    }
  });
});

describe('unknown spend is never a partial sum or 0 (Reviewer B on #2971)', () => {
  const env = () => { process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'k'; };
  it('a page that fails after the first: getUserMonthSpend is null (it used to return the partial sum)', async () => {
    env(); rows.all = Array.from({ length: 2500 }, () => ({ cost_usd: 0.001 })); rows.failFrom = 1000; rows.throws = false;
    const { getUserMonthSpend, readMonthSpend } = await import('./usage-cost');
    expect(await getUserMonthSpend('c@example.com')).toBeNull();
    const r = await readMonthSpend('c@example.com');
    expect(r).toEqual({ usd: expect.closeTo(1, 6), complete: false });
    rows.failFrom = null;
  });
  it('a throw: null (it used to return 0)', async () => {
    env(); rows.all = [{ cost_usd: 1 }]; rows.failFrom = 0; rows.throws = true;
    const { getUserMonthSpend } = await import('./usage-cost');
    expect(await getUserMonthSpend('c@example.com')).toBeNull();
    rows.failFrom = null; rows.throws = false;
  });
  it('what was read is a lower bound: already past the budget is over even when a later page fails', async () => {
    env(); rows.all = Array.from({ length: 2500 }, () => ({ cost_usd: 0.02 })); rows.failFrom = 1000; // $20 read > $15
    const { isUserOverBudget } = await import('./usage-cost');
    expect(await isUserOverBudget('customer@example.com')).toBe(true);
    rows.failFrom = null;
  });
  it('unknown and under the budget so far fails OPEN (policy), and says so', async () => {
    env(); rows.all = Array.from({ length: 2500 }, () => ({ cost_usd: 0.001 })); rows.failFrom = 1000;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { isUserOverBudget } = await import('./usage-cost');
    expect(await isUserOverBudget('customer@example.com')).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('fail-open'));
    await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
    expect(noted.n).toBeGreaterThan(0); // counted + alert path taken (Reviewer A on #2975)
    warn.mockRestore(); rows.failFrom = null;
  });
});


describe('Haiku 5.5 long-prompt tier (Reviewer A on #2971)', () => {
  it('up to 100K prompt tokens: $0.10/$0.50; beyond: the whole request at $0.50/$2.50', async () => {
    const { costOf } = await import('./usage-cost');
    expect(costOf('claude-haiku-5-5', { prompt_tokens: 100_000, completion_tokens: 1_000 })).toBeCloseTo(0.01 + 0.0005, 6);
    expect(costOf('claude-haiku-5-5', { prompt_tokens: 200_000, completion_tokens: 1_000 })).toBeCloseTo(0.1 + 0.0025, 6);
  });
});
