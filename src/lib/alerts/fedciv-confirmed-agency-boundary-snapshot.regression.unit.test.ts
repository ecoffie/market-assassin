/**
 * REGRESSION — PR #3561 Codex P2 (discussion_r5002904167).
 *
 * The Market Dashboard serves a last-good snapshot on a transient DB outage. The snapshot key
 * did not include `scope`, so a successful `scope=all` response (which escapes the confirmed
 * target-agency boundary) overwrote the snapshot of the agency-constrained request. A later
 * constrained request hitting a connection failure then served the broader snapshot — DoD rows
 * included — to a FedCiv-only customer, without re-applying the boundary.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  FEDCIV_CONFIRMED_PROFILE,
  buildFedCivBoundarySamCorpus,
  type RegressionSamRow,
} from './__fixtures__/fedciv-confirmed-agency-boundary.fixture';

const state: {
  samRows: RegressionSamRow[];
  dbDown: boolean;
  snapshots: Map<string, { data: unknown; savedAt: string }>;
} = { samRows: [], dbDown: false, snapshots: new Map() };

function makeFakeSupabase() {
  return {
    from(table: string) {
      if (table === 'user_notification_settings') {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({
            data: { ...FEDCIV_CONFIRMED_PROFILE, agencies_source: 'user_confirmed' },
            error: null,
          }),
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
        let inIds: string[] | null = null;
        let rangeBounds: [number, number] | null = null;
        let limitN: number | null = null;
        let isHead = false;
        const run = () => {
          let rows = [...state.samRows];
          if (inIds) rows = rows.filter((r) => inIds!.includes(r.id));
          const total = rows.length;
          if (rangeBounds) rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
          else if (limitN !== null) rows = rows.slice(0, limitN);
          return { data: isHead ? null : rows, count: total, error: null };
        };
        const chain: Record<string, unknown> = {
          select: (_cols?: string, opts?: { head?: boolean }) => {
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
          order: () => chain,
          limit: (n: number) => {
            limitN = n;
            return chain;
          },
          range: (from: number, to: number) => {
            rangeBounds = [from, to];
            return chain;
          },
          then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
            if (state.dbDown) return reject(new TypeError('fetch failed'));
            return resolve(run());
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

describe('mi-dashboard last-good snapshot isolates by scope (PR #3561 P2)', () => {
  const email = encodeURIComponent(FEDCIV_CONFIRMED_PROFILE.user_email);
  const constrainedUrl = `http://localhost/api/mi-dashboard?email=${email}&limit=50`;
  const broaderUrl = `${constrainedUrl}&scope=all`;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    delete process.env.COLLAB_DEMO_TITLE;
    state.samRows = buildFedCivBoundarySamCorpus();
    state.dbDown = false;
    state.snapshots = new Map();
  });

  it('a scope=all success never becomes the outage fallback for the agency-constrained request', async () => {
    const constrained = await (await getMiDashboard(new NextRequest(constrainedUrl))).json();
    expect(ids(constrained).length).toBeGreaterThan(0);
    expect(ids(constrained).every(isFedCiv)).toBe(true);

    const broader = await (await getMiDashboard(new NextRequest(broaderUrl))).json();
    expect(ids(broader).some((id) => !isFedCiv(id))).toBe(true);

    state.dbDown = true;
    const degradedRes = await getMiDashboard(new NextRequest(constrainedUrl));
    expect(degradedRes.status).toBe(200);
    expect(degradedRes.headers.get('x-mindy-degraded')).toBe('1');
    const degraded = await degradedRes.json();

    expect(ids(degraded)).toEqual(ids(constrained));
    expect(ids(degraded).every(isFedCiv)).toBe(true);
  });

  it('the constrained fallback is never served to a scope=all request, and an unsnapshotted view fails closed (503)', async () => {
    await getMiDashboard(new NextRequest(constrainedUrl));
    state.dbDown = true;

    const res = await getMiDashboard(new NextRequest(broaderUrl));
    expect(res.status).toBe(503);
    expect(res.headers.get('x-mindy-degraded')).toBeNull();
  });
});
