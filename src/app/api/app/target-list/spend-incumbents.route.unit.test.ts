/**
 * Agency drawer "+ Add" (2026-12-05): Total spend / window / scope / incumbents are saved ONLY from a
 * server-signed target_snapshot for this caller and row (keyed on the names AS SENT). Client amounts are
 * ignored; an invalid snapshot saves the target with the four fields NULL. Missing columns retry.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { buildTargetSnapshotPayload, signTargetSnapshot, TARGET_SNAPSHOT_TTL_MS } from '@/lib/target-list/target-snapshot';

const state: { inserts: Record<string, unknown>[]; columnsMissing: boolean; dodaac: Record<string, unknown> | null } = { inserts: [], columnsMissing: false, dodaac: null };

vi.mock('@/lib/two-factor-session', () => ({ requireMIAuthSession: () => ({ ok: true }) }));
vi.mock('@/lib/app/workspace', () => ({
  resolveActiveWorkspace: async () => ({ workspaceId: null, asClient: false }),
  clientNotificationEmail: () => 'client@example.com',
}));
vi.mock('@/lib/api-auth', () => ({ verifyMIAccess: async () => ({ tier: 'pro', isStaff: false }) }));
vi.mock('@/lib/entitlements/shadow', () => ({ shadowEntitlement: () => {} }));
vi.mock('@/lib/bigquery/agencies', () => ({ getAgencySatForNaics: async () => [] }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      // DoDAAC directory lookup (dodaac_directory_display / dodaac_directory).
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.dodaac, error: null }) }) }),
      insert: (p: Record<string, unknown>) => {
        state.inserts.push(p);
        const fail = state.columnsMissing && 'total_spending' in p;
        return { select: () => ({ single: async () => fail
          ? { data: null, error: { code: 'PGRST204', message: "Could not find the 'incumbents' column of 'user_target_list' in the schema cache" } }
          : { data: { id: 'row-1', ...p }, error: null } }) };
      },
    }),
  }),
}));

import { POST } from './route';

const ME = 'pro@example.com';
const WINDOW = 'FY2023–2025 (3 fiscal years)';
const row = {
  contractingOffice: 'Veterans Health Administration', name: 'Veterans Health Administration',
  subAgency: 'Veterans Health Administration', parentAgency: 'Department of Veterans Affairs',
  totalSpending: 250_000_000, totalSpendingBasis: 'agency_category' as const, totalSpendingWindow: WINDOW,
  topPrimes: [{ name: 'SAIC', matched_level: 'department' as const, matched_name: 'Department of Veterans Affairs' }],
};
const snap = (o: { email?: string; now?: number; row?: typeof row } = {}) =>
  signTargetSnapshot(buildTargetSnapshotPayload(o.row ?? row, { email: o.email ?? ME, scopeLabel: 'keyword "telehealth"', now: o.now ?? Date.now() }));

function req(extra: Record<string, unknown>) {
  return new Request('http://x/api/app/target-list', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      user_email: ME, agency_name: row.parentAgency, sub_agency_name: row.subAgency, office_name: row.contractingOffice,
      ...extra,
    }),
  }) as unknown as import('next/server').NextRequest;
}
const NULLS = { total_spending: null, total_spending_window: null, total_spending_scope: null, incumbents: null };

beforeEach(() => {
  state.inserts = []; state.columnsMissing = false; state.dodaac = null;
  vi.stubEnv('TWO_FACTOR_SECRET', 'test-secret');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('POST /api/app/target-list — signed snapshot', () => {
  it('a valid snapshot is persisted', async () => {
    const res = await POST(req({ target_snapshot: snap() }));
    expect((await res.json()).success).toBe(true);
    expect(state.inserts[0]).toMatchObject({
      total_spending: 250_000_000, total_spending_window: WINDOW, total_spending_scope: 'keyword "telehealth"',
      incumbents: [{ name: 'SAIC', matched_level: 'department', matched_name: 'Department of Veterans Affairs' }],
    });
  });

  it('a forged client amount without a snapshot is ignored → NULL (not num()’s 0)', async () => {
    await POST(req({ total_spending: 9e12, total_spending_window: WINDOW, total_spending_scope: 'NAICS 1', incumbents: ['Forged Inc'] }));
    await POST(req({ office_name: 'OTHER OFFICE' }));
    expect(state.inserts).toHaveLength(2);
    for (const ins of state.inserts) expect(ins).toMatchObject(NULLS);
  });

  it.each([
    ['expired', () => snap({ now: Date.now() - TARGET_SNAPSHOT_TTL_MS - 1000 })],
    ['another user’s snapshot', () => snap({ email: 'other@example.com' })],
    ['another row’s snapshot', () => snap({ row: { ...row, subAgency: 'Veterans Benefits Administration' } })],
    ['a bad signature', () => snap().slice(0, -2) + 'xx'],
  ])('%s → saved with NULL fields', async (_l, make) => {
    const res = await POST(req({ target_snapshot: make() }));
    expect((await res.json()).success).toBe(true);
    expect(state.inserts[0]).toMatchObject(NULLS);
  });

  it('still saves when the columns are missing: retries without them', async () => {
    state.columnsMissing = true;
    const res = await POST(req({ target_snapshot: snap() }));
    expect((await res.json()).success).toBe(true);
    expect(state.inserts).toHaveLength(2);
    expect(Object.keys(state.inserts[1]).some((k) => k.startsWith('total_spending') || k === 'incumbents')).toBe(false);
  });

  describe('office code binding (DoDAAC rename)', () => {
    const dodRow = {
      ...row,
      contractingOffice: 'ENDIST LOS ANGELES', name: 'ENDIST LOS ANGELES',
      subAgency: 'Department of the Army', parentAgency: 'Department of Defense', officeId: 'W912PL',
    };
    const dodSnap = () => signTargetSnapshot(buildTargetSnapshotPayload(dodRow, { email: ME, scopeLabel: 'NAICS 237990', now: Date.now() }));
    const dodReq = (extra: Record<string, unknown>) => req({
      agency_name: dodRow.parentAgency, sub_agency_name: dodRow.subAgency, office_name: dodRow.contractingOffice,
      office_code: 'w912pl', target_snapshot: dodSnap(), ...extra,
    });

    it('the code resolves to the same office → the snapshot is persisted', async () => {
      state.dodaac = { office_name: 'ENDIST LOS ANGELES', sub_agency: 'Department of the Army' };
      await POST(dodReq({}));
      expect(state.inserts[0]).toMatchObject({ office_code: 'W912PL', office_name: 'ENDIST LOS ANGELES', total_spending: 250_000_000 });
    });

    it('the code resolves to a DIFFERENT office name → saved under that name with the four fields NULL', async () => {
      state.dodaac = { office_name: 'W6QK ACC-RI', sub_agency: 'Department of the Army' };
      const res = await POST(dodReq({}));
      expect((await res.json()).success).toBe(true);
      expect(state.inserts[0]).toMatchObject({ office_name: 'W6QK ACC-RI', ...NULLS });
    });

    it('a different office code than the snapshot was issued for → NULL', async () => {
      await POST(dodReq({ office_code: 'W912BV' }));
      expect(state.inserts[0]).toMatchObject(NULLS);
    });
  });
});
