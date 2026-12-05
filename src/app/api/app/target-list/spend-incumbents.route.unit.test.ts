/**
 * Agency drawer "+ Add" (2026-12-05): Total spend / window / scope / incumbents are saved ONLY from a
 * server-signed target_snapshot for this caller and row (keyed on the names AS SENT). Client amounts are
 * ignored; an invalid snapshot saves the target with the four fields NULL. Missing columns retry.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { buildTargetSnapshotPayload, signTargetSnapshot, TARGET_SNAPSHOT_TTL_MS } from '@/lib/target-list/target-snapshot';
import { rollupTrackingName } from '@/lib/target-list/spend-incumbents';

const state: { inserts: Record<string, unknown>[]; columnsMissing: boolean; dodaac: Record<string, unknown> | null; deletedRow: Record<string, unknown> | null } = { inserts: [], columnsMissing: false, dodaac: null, deletedRow: null };

const saved = new Set<string>();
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
      // DELETE ... .eq(id).eq(user_email).select('*') → the deleted row.
      delete: () => {
        const chain = { eq: () => chain, select: async () => ({ data: state.deletedRow ? [state.deletedRow] : [], error: null }) };
        return chain;
      },
      insert: (p: Record<string, unknown>) => {
        // user_target_list is unique on (user_email, office_name).
        const uniq = `${p.user_email}|${p.office_name}`;
        if (saved.has(uniq)) {
          return { select: () => ({ single: async () => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "unique_user_target_office"' } }) }) };
        }
        state.inserts.push(p);
        const fail = state.columnsMissing && 'total_spending' in p;
        if (!fail) saved.add(uniq);
        return { select: () => ({ single: async () => fail
          ? { data: null, error: { code: 'PGRST204', message: "Could not find the 'incumbents' column of 'user_target_list' in the schema cache" } }
          : { data: { id: 'row-1', ...p }, error: null } }) };
      },
    }),
  }),
}));

import { POST, DELETE } from './route';

const ME = 'pro@example.com';
const WINDOW = 'FY2023–2025 (3 fiscal years)';
const row = {
  contractingOffice: 'Veterans Health Administration', name: 'Veterans Health Administration',
  subAgency: 'Veterans Health Administration', parentAgency: 'Department of Veterans Affairs',
  totalSpending: 250_000_000, savedTotalSpending: 250_000_000, totalSpendingBasis: 'agency_category' as const, totalSpendingWindow: WINDOW,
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
  state.inserts = []; state.columnsMissing = false; state.dodaac = null; state.deletedRow = null; saved.clear();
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

  it('same-name office and rollup are distinct targets: track the office, then the rollup → both saved, rollup carries the total', async () => {
    const office = { ...row, contractingOffice: 'Department of Veterans Affairs', name: 'Department of Veterans Affairs',
      subAgency: 'Department of Veterans Affairs', parentAgency: 'Department of Veterans Affairs', officeId: 'VA-OFF',
      totalSpendingBasis: 'office_sampled' as const, savedTotalSpending: null };
    const rollup = { ...office, contractingOffice: rollupTrackingName('Department of Veterans Affairs'), officeId: '',
      totalSpendingBasis: 'agency_category' as const, savedTotalSpending: 9_000_000 };
    const sign = (r: typeof office) => signTargetSnapshot(buildTargetSnapshotPayload(r, { email: ME, scopeLabel: 'NAICS 484230', now: Date.now() }));
    const send = (r: typeof office) => POST(req({
      office_name: r.contractingOffice, sub_agency_name: r.subAgency, agency_name: r.parentAgency,
      office_code: r.officeId || null, target_snapshot: sign(r),
    }));
    expect((await (await send(office)).json()).success).toBe(true);
    expect((await (await send(rollup)).json()).success).toBe(true);
    expect(state.inserts.map((i) => i.office_name)).toEqual(['Department of Veterans Affairs', 'Department of Veterans Affairs (all offices)']);
    expect(state.inserts[0].total_spending).toBeNull();
    expect(state.inserts[1]).toMatchObject({ total_spending: 9_000_000, total_spending_scope: 'NAICS 484230' });
  });

  describe('Undo restores from a server-signed receipt, never from reposted plain fields', () => {
    const savedRow = {
      id: 'row-9', user_email: ME, agency_name: row.parentAgency, sub_agency_name: row.subAgency, office_name: row.contractingOffice,
      office_code: null, total_spending: '250000000', total_spending_window: WINDOW, total_spending_scope: 'keyword "telehealth"',
      incumbents: [{ name: 'SAIC', matched_level: 'department', matched_name: 'Department of Veterans Affairs' }],
    };
    const del = async () => (await DELETE(new Request('http://x/api/app/target-list', {
      method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'row-9', user_email: ME }),
    }) as unknown as import('next/server').NextRequest)).json();
    const undoBody = (receipt: unknown, extra: Record<string, unknown> = {}) => ({
      office_name: savedRow.office_name, sub_agency_name: savedRow.sub_agency_name, agency_name: savedRow.agency_name,
      office_code: null, target_undo: receipt, ...extra,
    });

    it('DELETE returns a receipt; Undo with it restores the four fields', async () => {
      state.deletedRow = savedRow;
      const d = await del();
      expect(d.success).toBe(true);
      expect(typeof d.undo_receipt).toBe('string');
      await POST(req(undoBody(d.undo_receipt)));
      expect(state.inserts[0]).toMatchObject({
        total_spending: 250_000_000, total_spending_window: WINDOW, total_spending_scope: 'keyword "telehealth"',
        incumbents: savedRow.incumbents,
      });
    });

    it('reposted plain fields without a receipt are ignored → NULL', async () => {
      await POST(req(undoBody(null, { total_spending: 250_000_000, total_spending_window: WINDOW, total_spending_scope: 'x', incumbents: savedRow.incumbents })));
      expect(state.inserts[0]).toMatchObject(NULLS);
    });

    it('an expired, tampered or other-user receipt → NULL', async () => {
      state.deletedRow = savedRow;
      const good = (await del()).undo_receipt as string;
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 11 * 60 * 1000);
      await POST(req(undoBody(good)));
      vi.useRealTimers();
      await POST(req(undoBody(good.slice(0, -2) + 'xx', { office_name: 'OTHER A' })));
      await POST(req({ ...undoBody(good), user_email: 'other@example.com', office_name: 'OTHER B' }));
      expect(state.inserts).toHaveLength(3);
      for (const ins of state.inserts) expect(ins).toMatchObject(NULLS);
    });

    it('a receipt is not a snapshot (distinct purpose), and a snapshot is not a receipt', async () => {
      state.deletedRow = savedRow;
      const receipt = (await del()).undo_receipt as string;
      await POST(req({ target_snapshot: receipt }));
      expect(state.inserts[0]).toMatchObject(NULLS);
    });

    it('a deleted row with nothing to restore gets no receipt', async () => {
      state.deletedRow = { ...savedRow, total_spending: null, total_spending_window: null, total_spending_scope: null, incumbents: null };
      expect((await del()).undo_receipt).toBeNull();
    });
  });
});
