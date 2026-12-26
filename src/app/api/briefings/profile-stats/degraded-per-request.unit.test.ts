import { beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * The "a count query failed" flag must belong to ONE request.
 *
 * It used to be a module-level `let`, reset at the top of GET. A warm serverless instance serves
 * concurrent requests from the same module, so request B's reset could erase request A's failure
 * (A reports a fallback 0 as a real number) and A's failure could leak into B's response (B's good
 * numbers reported as "unavailable"). This drives two GETs through the real route at once, against a
 * fake Supabase where only one profile's count queries fail.
 */

const FAIL_NAICS = '111111';
const OK_NAICS = '222222';
const PROFILES: Record<string, { naics_codes: string[] }> = {
  'fail@example.com': { naics_codes: [FAIL_NAICS] },
  'ok@example.com': { naics_codes: [OK_NAICS] },
};

// Every count query waits here until both requests have issued their first one, so the two
// requests are guaranteed to be in flight together (not run back to back by scheduling luck).
const barrier = vi.hoisted(() => {
  const state = {
    waiting: 0, need: 2, release: () => {}, gate: Promise.resolve(),
    // null: every count of the failing profile fails. N: only its Nth count query (0-based) fails.
    failOnly: null as number | null, seen: 0,
  };
  state.gate = new Promise<void>((r) => { state.release = r; });
  return state;
});

vi.mock('@/lib/app/workspace', () => ({
  resolveActiveWorkspace: async () => ({ workspaceId: 'personal', asClient: false }),
  clientNotificationEmail: (id: string) => id,
}));
// The owner gate (ecoffie/market-assassin#3647) is not what this test is about; let it pass if present.
vi.mock('@/lib/api-auth', () => ({
  verifyClaimedIdentity: async (_req: unknown, email: string) => ({ status: 'verified', email }),
  identityFailureResponse: () => new Response(null, { status: 401 }),
}));

vi.mock('@supabase/supabase-js', () => {
  function from(table: string) {
    const q = { table, email: '', filters: [] as string[], single: false };
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'gte', 'lt', 'gt', 'in', 'eq', 'like']) chain[m] = () => chain;
    chain.ilike = (_col: string, v: string) => { q.email = String(v).replace(/\\/g, ''); return chain; };
    chain.or = (f: string) => { q.filters.push(f); return chain; };
    chain.maybeSingle = () => { q.single = true; return chain; };
    chain.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => run(q).then(res, rej);
    return chain;
  }
  async function run(q: { table: string; email: string; filters: string[]; single: boolean }) {
    if (q.table === 'user_notification_settings') {
      const p = PROFILES[q.email];
      return { data: p ? { ...p, keywords: [], agencies: [], location_states: [] } : null, error: null };
    }
    if (q.table === 'briefing_log') return { count: 0, error: null };
    barrier.waiting += 1;
    if (barrier.waiting >= barrier.need) barrier.release();
    await barrier.gate;
    const forFailProfile = q.filters.some((f) => f.includes(FAIL_NAICS));
    const index = forFailProfile ? barrier.seen++ : -1;
    const failing = forFailProfile && (barrier.failOnly === null || barrier.failOnly === index);
    return failing
      ? { count: null, error: { message: 'canceling statement due to statement timeout' } }
      : { count: 7, error: null };
  }
  return { createClient: () => ({ from }) };
});

beforeAll(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
});

describe('GET /api/briefings/profile-stats: degraded is per request', () => {
  it('two concurrent requests: only the one whose counts failed reports degraded', async () => {
    const { GET } = await import('./route');
    const { NextRequest } = await import('next/server');
    const get = (email: string) =>
      GET(new NextRequest(`http://localhost/api/briefings/profile-stats?email=${encodeURIComponent(email)}`));

    const [failRes, okRes] = await Promise.all([get('fail@example.com'), get('ok@example.com')]);
    const [failing, ok] = await Promise.all([failRes.json(), okRes.json()]);

    expect(failing.hasProfile).toBe(true);
    expect(failing.degraded).toBe(true);

    expect(ok.hasProfile).toBe(true);
    expect(ok.degraded).toBeUndefined();
    expect(ok.stats.totalActiveMatching).toBe(7);
  });

  // Five count queries (this week, last week, today, forecasts, total active). A failure at ANY one of
  // them must surface, so a later success can never reset the flag.
  it.each([0, 1, 2, 3, 4])('a failure at count site %i alone still reports degraded', async (n) => {
    barrier.release();
    barrier.failOnly = n;
    barrier.seen = 0;
    try {
      const { GET } = await import('./route');
      const { NextRequest } = await import('next/server');
      const res = await GET(new NextRequest('http://localhost/api/briefings/profile-stats?email=fail%40example.com'));
      const body = await res.json();
      expect(barrier.seen).toBe(5);
      expect(body.degraded).toBe(true);
    } finally {
      barrier.failOnly = null;
    }
  });
});
