/**
 * #3256: the Pipeline page API and its stats read user_pipeline under PostgREST's 1,000-row response cap.
 * The stub below behaves like PostgREST: every response holds at most 1,000 rows, whatever was asked, and an
 * unranged select silently stops at 1,000. Before the fix both routes returned (and counted) only 1,000 of 1,450.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';

const POSTGREST_MAX_ROWS = 1000;
const st = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  /** Simulate a deployment where .range() is ignored (paging unavailable): every page is the first 1,000. */
  ignoreRange: false,
  /** Exact count reported by PostgREST (defaults to rows.length). */
  countOverride: null as number | null,
}));

function builder(table: string) {
  const q: { range?: [number, number]; count?: boolean } = {};
  const b: Record<string, unknown> = {};
  for (const m of ['eq', 'or', 'in', 'is', 'not', 'ilike', 'order', 'limit', 'gte', 'lte']) b[m] = () => b;
  b.select = (_cols: string, opts?: { count?: string }) => { q.count = opts?.count === 'exact'; return b; };
  b.range = (from: number, to: number) => { q.range = [from, to]; return b; };
  b.then = (ok: (v: unknown) => unknown) => {
    if (table !== 'user_pipeline') return Promise.resolve({ data: [], error: null, count: null }).then(ok);
    const [from, to] = q.range && !st.ignoreRange ? q.range : [0, st.rows.length - 1];
    const data = st.rows.slice(from, Math.min(to + 1, from + POSTGREST_MAX_ROWS));
    const count = q.count ? (st.countOverride ?? st.rows.length) : null;
    return Promise.resolve({ data, error: null, count }).then(ok);
  };
  return b;
}
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => builder(t) }) }));
vi.mock('@/lib/two-factor-session', () => ({ requireMIAuthSession: () => ({ ok: true, email: 'u@example.com' }) }));
vi.mock('@/lib/api-auth', () => ({ verifyUserOwnsEmail: async () => ({ authenticated: true, email: 'u@example.com' }) }));
vi.mock('@/lib/app/workspace', async (orig) => ({
  ...(await orig<typeof import('@/lib/app/workspace')>()),
  resolveActiveWorkspace: async () => ({ workspaceId: 'ws-1', asClient: true }),
  clientNotificationEmail: () => 'client@example.com',
}));

const { GET: listGET } = await import('./route');
const { GET: statsGET } = await import('./stats/route');

const make = (n: number) => Array.from({ length: n }, (_, i) => ({
  id: `p-${String(i).padStart(5, '0')}`, user_email: 'u@example.com', title: `Pursuit ${i}`,
  stage: i % 2 ? 'pursuing' : 'tracking', priority: 'medium', value_estimate: '$1K', response_deadline: null,
}));
const list = async () => (await listGET(new NextRequest('http://localhost/api/pipeline?email=u@example.com&stats=true'))).json();
const stats = async () => (await statsGET(new NextRequest('http://localhost/api/pipeline/stats?email=u@example.com'))).json();

beforeEach(() => { st.rows = []; st.ignoreRange = false; st.countOverride = null; });

describe('/api/pipeline + /api/pipeline/stats page past 1,000 rows (#3256)', () => {
  it('1,450 pursuits: GET returns all 1,450 and its stats count all 1,450', async () => {
    st.rows = make(1450);
    const body = await list();
    expect(body.opportunities).toHaveLength(1450);
    expect(new Set(body.opportunities.map((o: { id: string }) => o.id)).size).toBe(1450);
    expect(body.complete).toBeUndefined();
    expect(body.stats.total).toBe(1450);
    const s = await stats();
    expect(s.totalCount).toBe(1450);
    expect(s.byStage.tracking + s.byStage.pursuing).toBe(1450);
  });

  it('paging unavailable (1,000 rows back, exact count 1,450): totals are null with a note, never 1,000 as exact', async () => {
    st.rows = make(1450);
    st.ignoreRange = true;
    const body = await list();
    expect(body.complete).toBe(false);
    expect(body.stats).toBeNull();
    expect(body.note).toMatch(/partial/);
    const s = await stats();
    expect(s.complete).toBe(false);
    expect(s.totalCount).toBeNull();
    expect(s.byStage).toBeNull();
    expect(s.exactCount).toBe(1450);
    expect(s.note).toMatch(/unknown/);
  });

  it('under 1,000 pursuits: unchanged', async () => {
    st.rows = make(12);
    const body = await list();
    expect(body.opportunities).toHaveLength(12);
    expect(body.complete).toBeUndefined();
    expect(body.stats.total).toBe(12);
    expect((await stats()).totalCount).toBe(12);
  });
});
