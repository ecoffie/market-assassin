/**
 * Start Tracking → Track (2026-12-05): Total spend / window / scope / incumbents are saved ONLY from a
 * server-signed target_snapshot that verifies for this caller and row. A forged client amount is ignored;
 * any invalid snapshot saves the target with the four fields NULL (the track never errors). Missing
 * columns (pre-migration) retry without them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { buildTargetSnapshotPayload, signTargetSnapshot, TARGET_SNAPSHOT_TTL_MS } from '@/lib/target-list/target-snapshot';

const state: { inserts: Record<string, unknown>[]; columnsMissing: boolean } = { inserts: [], columnsMissing: false };

vi.mock('@/lib/two-factor-session', () => ({ requireMIAuthSession: () => ({ ok: true }) }));
vi.mock('@/lib/app/workspace', () => ({
  resolveActiveWorkspace: async () => ({ workspaceId: null, asClient: false }),
  clientNotificationEmail: () => 'client@example.com',
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      insert: (p: Record<string, unknown>) => {
        state.inserts.push(p);
        const fail = state.columnsMissing && 'total_spending' in p;
        return { select: () => ({ single: async () => fail
          ? { data: null, error: { code: '42703', message: 'column "total_spending" of relation "user_target_list" does not exist' } }
          : { data: { id: 'row-1', ...p }, error: null } }) };
      },
    }),
  }),
}));

import { POST } from './route';

const ME = 'pro@example.com';
const WINDOW = 'FY2023–2025 (3 fiscal years)';
const row = {
  contractingOffice: 'Department of the Army', name: 'Department of the Army',
  subAgency: 'Department of the Army', parentAgency: 'Department of Defense',
  totalSpending: 41_800_000, savedTotalSpending: 41_800_000, totalSpendingBasis: 'agency_category' as const, totalSpendingWindow: WINDOW,
  topPrimes: [{ name: 'Fluor Corp', matched_level: 'sub_agency' as const, matched_name: 'Department of the Army' }],
};
const snap = (overrides: { email?: string; now?: number; row?: typeof row } = {}) =>
  signTargetSnapshot(buildTargetSnapshotPayload(overrides.row ?? row, { email: overrides.email ?? ME, scopeLabel: 'NAICS 237990', now: overrides.now ?? Date.now() }));

function req(trackPayload: Record<string, unknown>) {
  return new Request('http://x/api/app/triage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'track', email: ME, naics: '237990',
      office_name: row.contractingOffice, agency_name: row.parentAgency, sub_agency_name: row.subAgency,
      track_payload: trackPayload,
    }),
  }) as unknown as import('next/server').NextRequest;
}
const NULLS = { total_spending: null, total_spending_window: null, total_spending_scope: null, incumbents: null };

beforeEach(() => {
  state.inserts = []; state.columnsMissing = false;
  vi.stubEnv('TWO_FACTOR_SECRET', 'test-secret');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('POST /api/app/triage action=track — signed snapshot', () => {
  it('a valid snapshot is persisted', async () => {
    const res = await POST(req({ target_snapshot: snap() }));
    expect((await res.json()).success).toBe(true);
    expect(state.inserts[0]).toMatchObject({
      total_spending: 41_800_000, total_spending_window: WINDOW, total_spending_scope: 'NAICS 237990',
      incumbents: [{ name: 'Fluor Corp', matched_level: 'sub_agency', matched_name: 'Department of the Army' }],
    });
  });

  it('a forged client amount without a snapshot is ignored → NULL', async () => {
    await POST(req({ total_spending: 9e12, total_spending_window: WINDOW, total_spending_scope: 'NAICS 1', incumbents: ['Forged Inc'] }));
    expect(state.inserts[0]).toMatchObject(NULLS);
  });

  it.each([
    ['expired', () => snap({ now: Date.now() - TARGET_SNAPSHOT_TTL_MS - 1000 })],
    ['another user’s snapshot', () => snap({ email: 'other@example.com' })],
    ['another row’s snapshot', () => snap({ row: { ...row, contractingOffice: 'Some Other Office' } })],
    ['a bad signature', () => snap().slice(0, -2) + 'xx'],
  ])('%s → target saved, four fields NULL', async (_l, make) => {
    const res = await POST(req({ target_snapshot: make(), total_spending: 5 }));
    expect((await res.json()).success).toBe(true);
    expect(state.inserts[0]).toMatchObject(NULLS);
  });

  it('still tracks when the columns are missing: retries without them', async () => {
    state.columnsMissing = true;
    const res = await POST(req({ target_snapshot: snap() }));
    expect((await res.json()).success).toBe(true);
    expect(state.inserts).toHaveLength(2);
    expect(Object.keys(state.inserts[1]).some((k) => k.startsWith('total_spending') || k === 'incumbents')).toBe(false);
    expect(state.inserts[1].office_name).toBe(row.contractingOffice);
  });

  it('a snapshot issued for another office code → NULL (the code is part of the saved identity)', async () => {
    const coded = { ...row, officeId: 'W912PL' };
    const t = signTargetSnapshot(buildTargetSnapshotPayload(coded, { email: ME, scopeLabel: 'NAICS 237990', now: Date.now() }));
    await POST(req({ target_snapshot: t, office_code: 'W912BV' }));
    expect(state.inserts[0]).toMatchObject(NULLS);
    state.inserts = [];
    await POST(req({ target_snapshot: t, office_code: 'W912PL' }));
    expect(state.inserts[0]).toMatchObject({ office_code: 'W912PL', total_spending: 41_800_000 });
  });
});
