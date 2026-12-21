/**
 * REGRESSION — PR #3561 Reviewer B P2s on the Market Dashboard list route.
 *
 * 1. The list scan pages through the filtered set up to 100 times. PostgREST builders mutate in place, so
 *    calling select()/order() inside the loop stacked `order=` params and `Prefer` tokens on every page
 *    (multi-KB URLs), and `{ count: 'exact' }` forced a redundant COUNT(*) per page although list mode
 *    discards the DB count in favour of the deduped total.
 * 2. A failed `user_notification_settings` read was only logged and the route carried on with profile=null:
 *    the user_confirmed agency boundary was dropped (DoD rows returned) and that unfiltered payload was
 *    saved over the customer's constrained last-good snapshot.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  FEDCIV_CONFIRMED_PROFILE,
  buildFedCivBoundarySamCorpus,
  type RegressionSamRow,
} from '@/lib/alerts/__fixtures__/fedciv-confirmed-agency-boundary.fixture';

type BuilderLog = {
  selects: Array<{ cols: string | undefined; opts: Record<string, unknown> | undefined }>;
  orders: string[];
  ranges: Array<[number, number]>;
};

const state: {
  samRows: RegressionSamRow[];
  profileError: { message: string } | null;
  samQueryCount: number;
  builders: BuilderLog[];
  snapshots: Map<string, { data: unknown; savedAt: string }>;
  saveCalls: number;
} = { samRows: [], profileError: null, samQueryCount: 0, builders: [], snapshots: new Map(), saveCalls: 0 };

function makeFakeSupabase() {
  return {
    from(table: string) {
      if (table === 'user_notification_settings') {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () =>
            state.profileError
              ? { data: null, error: state.profileError }
              : { data: { ...FEDCIV_CONFIRMED_PROFILE, agencies_source: 'user_confirmed' }, error: null },
        };
        return chain;
      }
      if (table === 'user_pipeline') {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          neq: async () => ({ data: [], error: null }),
        };
        return chain;
      }
      if (table === 'sam_opportunities') {
        const log: BuilderLog = { selects: [], orders: [], ranges: [] };
        state.builders.push(log);
        let inIds: string[] | null = null;
        let rangeBounds: [number, number] | null = null;
        let isHead = false;
        const chain: Record<string, unknown> = {
          select: (cols?: string, opts?: { head?: boolean }) => {
            log.selects.push({ cols, opts });
            if (opts?.head) isHead = true;
            return chain;
          },
          eq: () => chain,
          gt: () => chain,
          lt: () => chain,
          or: () => chain,
          ilike: () => chain,
          in: (col: string, vals: string[]) => {
            if (col === 'id') inIds = vals;
            return chain;
          },
          order: (col: string) => {
            log.orders.push(col);
            return chain;
          },
          limit: () => chain,
          range: (from: number, to: number) => {
            log.ranges.push([from, to]);
            rangeBounds = [from, to];
            return chain;
          },
          then: (resolve: (v: unknown) => void) => {
            state.samQueryCount++;
            let rows = [...state.samRows];
            if (inIds) rows = rows.filter((r) => inIds!.includes(r.id));
            const total = rows.length;
            if (rangeBounds) rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
            return resolve({ data: isHead ? null : rows, count: total, error: null });
          },
        };
        return chain;
      }
      throw new Error(`Unexpected mock table: ${table}`);
    },
  };
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => makeFakeSupabase() }));
vi.mock('@/lib/two-factor-session', () => ({ requireMIAuthSession: () => ({ ok: true }) }));
vi.mock('@/lib/app/workspace', () => ({
  resolveActiveWorkspace: async () => ({ workspaceId: '', asClient: false }),
  clientNotificationEmail: (id: string) => `client+${id}@example.com`,
}));
vi.mock('@/lib/sam/newer-version', () => ({
  findNewerVersion: async () => null,
  newerVersionNote: () => null,
}));
vi.mock('@/lib/resilience/last-good', () => ({
  saveSnapshot: async (key: string, data: unknown) => {
    state.saveCalls++;
    state.snapshots.set(key, { data, savedAt: new Date().toISOString() });
  },
  readSnapshot: async (key: string) => state.snapshots.get(key) ?? null,
  freshMeta: () => ({ fresh: true }),
  degradedMeta: (savedAt: string) => ({ fresh: false, degraded: true, asOf: savedAt }),
}));

import { GET as getMiDashboard } from '@/app/api/mi-dashboard/route';

type Opp = { notice_id: string };
const ids = (body: { opportunities?: Opp[] }) => (body.opportunities || []).map((o) => o.notice_id);
const isFedCiv = (id: string) => id.startsWith('fedciv-');

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  delete process.env.COLLAB_DEMO_TITLE;
  state.samRows = buildFedCivBoundarySamCorpus();
  state.profileError = null;
  state.samQueryCount = 0;
  state.builders = [];
  state.snapshots = new Map();
  state.saveCalls = 0;
});

describe('mi-dashboard list scan does not mutate/bloat the PostgREST builder across pages (PR #3561 P2)', () => {
  it('select/order are configured once and only .range() varies across pages; no count: exact', async () => {
    const base = buildFedCivBoundarySamCorpus()[0];
    state.samRows = Array.from({ length: 2500 }, (_, i) => ({
      ...base,
      id: `scan-${i}`,
      notice_id: `scan-notice-${i}`,
      solicitation_number: `SCAN-SOL-${i}`,
    }));

    const res = await getMiDashboard(new NextRequest('http://localhost/api/mi-dashboard?limit=10'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pagination.total).toBe(2500);

    const scan = state.builders.filter((b) => b.ranges.length > 0 && b.selects.some((s) => s.cols !== '*'));
    expect(scan).toHaveLength(1);
    const [log] = scan;

    expect(log.ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
    expect(log.selects).toHaveLength(1);
    expect(log.orders).toEqual(['response_deadline', 'posted_date', 'id']);

    const requestedCount = state.builders.flatMap((b) => b.selects).filter((s) => s.opts?.count);
    expect(requestedCount).toEqual([]);
  });
});

describe('mi-dashboard fails closed when the profile read fails (PR #3561 P2)', () => {
  const email = encodeURIComponent(FEDCIV_CONFIRMED_PROFILE.user_email);
  const url = `http://localhost/api/mi-dashboard?email=${email}&limit=50`;

  async function primeConstrainedSnapshot() {
    const ok = await (await getMiDashboard(new NextRequest(url))).json();
    expect(ids(ok).length).toBeGreaterThan(0);
    expect(ids(ok).every(isFedCiv)).toBe(true);
    expect(state.saveCalls).toBe(1);
    const [key, saved] = [...state.snapshots.entries()][0];
    return { ok, key, saved };
  }

  it('upstream timeout on the profile read: serves the constrained snapshot, never DoD rows, never overwrites it', async () => {
    const { ok, key, saved } = await primeConstrainedSnapshot();
    const samQueriesBefore = state.samQueryCount;

    state.profileError = { message: 'TypeError: fetch failed' };
    const res = await getMiDashboard(new NextRequest(url));
    expect(res.status).toBe(200);
    expect(res.headers.get('x-mindy-degraded')).toBe('1');
    const degraded = await res.json();
    expect(ids(degraded)).toEqual(ids(ok));
    expect(ids(degraded).every(isFedCiv)).toBe(true);

    expect(state.samQueryCount).toBe(samQueriesBefore);
    expect(state.saveCalls).toBe(1);
    expect(state.snapshots.get(key)).toBe(saved);
  });

  it('any other profile read failure: errors out with no rows, no unfiltered query, snapshot untouched', async () => {
    const { key, saved } = await primeConstrainedSnapshot();
    const samQueriesBefore = state.samQueryCount;

    state.profileError = { message: 'permission denied for table user_notification_settings' };
    const res = await getMiDashboard(new NextRequest(url));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.opportunities).toBeUndefined();

    expect(state.samQueryCount).toBe(samQueriesBefore);
    expect(state.saveCalls).toBe(1);
    expect(state.snapshots.get(key)).toBe(saved);
  });

  it('with no prior snapshot, a profile read failure returns no rows and saves nothing', async () => {
    state.profileError = { message: 'TypeError: fetch failed' };
    const res = await getMiDashboard(new NextRequest(url));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.opportunities).toBeUndefined();
    expect(state.samQueryCount).toBe(0);
    expect(state.saveCalls).toBe(0);
  });
});
