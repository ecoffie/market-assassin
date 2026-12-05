/**
 * Agency drawer "+ Add" saves Total spend + Incumbents on the target (2026-12-05). The route's num()
 * coercion turns unknown into 0 for counts; total_spending must NOT go through it. Missing columns
 * (pre-migration) retry without the new fields.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const state: { inserts: Record<string, unknown>[]; columnsMissing: boolean } = { inserts: [], columnsMissing: false };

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

function req(extra: Record<string, unknown>) {
  return new Request('http://x/api/app/target-list', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user_email: 'pro@example.com', agency_name: 'Department of Veterans Affairs', office_name: 'VA NETWORK CONTRACTING OFFICE 8', ...extra }),
  }) as unknown as import('next/server').NextRequest;
}

beforeEach(() => { state.inserts = []; state.columnsMissing = false; });

describe('POST /api/app/target-list — total spend + incumbents', () => {
  it('persists total_spending, its window and the incumbents', async () => {
    const res = await POST(req({ total_spending: 250_000_000, total_spending_window: 'FY2023–2025 (3 fiscal years)', total_spending_scope: 'keyword "telehealth"', incumbents: ['Booz Allen', { name: 'SAIC', uei: 'ABC123DEF456' }] }));
    expect((await res.json()).success).toBe(true);
    expect(state.inserts[0]).toMatchObject({
      total_spending: 250_000_000,
      total_spending_window: 'FY2023–2025 (3 fiscal years)',
      total_spending_scope: 'keyword "telehealth"',
      incumbents: [{ name: 'Booz Allen' }, { name: 'SAIC', uei: 'ABC123DEF456' }],
    });
  });

  it('null / absent stays null — not num()’s 0', async () => {
    await POST(req({ total_spending: null, incumbents: null }));
    await POST(req({ office_name: 'OTHER OFFICE' }));
    expect(state.inserts).toHaveLength(2);
    for (const ins of state.inserts) {
      expect(ins.total_spending).toBeNull();
      expect(ins.total_spending_window).toBeNull();
      expect(ins.total_spending_scope).toBeNull();
      expect(ins.incumbents).toBeNull();
    }
  });

  it('caps incumbents at 10', async () => {
    await POST(req({ incumbents: Array.from({ length: 30 }, (_, i) => `Prime ${i}`) }));
    expect((state.inserts[0].incumbents as unknown[]).length).toBe(10);
  });

  it('still saves when the columns are missing: retries without them', async () => {
    state.columnsMissing = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await POST(req({ total_spending: 1_000_000, total_spending_window: 'FY2023–2025 (3 fiscal years)', total_spending_scope: 'NAICS 541512', incumbents: ['Leidos'] }));
    expect((await res.json()).success).toBe(true);
    expect(state.inserts).toHaveLength(2);
    expect(Object.keys(state.inserts[1]).some((k) => ['total_spending', 'total_spending_window', 'total_spending_scope', 'incumbents'].includes(k))).toBe(false);
    warn.mockRestore();
  });
});
