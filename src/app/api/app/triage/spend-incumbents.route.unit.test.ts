/**
 * Start Tracking → Track saves Total spend + Incumbents on the target (2026-12-05), keeps null as null,
 * and still saves the target when the new columns do not exist yet (pre-migration retry).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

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

function req(trackPayload: Record<string, unknown>) {
  return new Request('http://x/api/app/triage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'track', email: 'pro@example.com', naics: '237990, 541330', office_name: 'W912PL', agency_name: 'Department of Defense', track_payload: trackPayload }),
  }) as unknown as import('next/server').NextRequest;
}

beforeEach(() => { state.inserts = []; state.columnsMissing = false; });

describe('POST /api/app/triage action=track — total spend + incumbents', () => {
  it('persists total_spending, its window and the incumbents', async () => {
    const res = await POST(req({
      total_spending: 41_800_000, total_spending_window: 'FY2023–2025 (3 fiscal years)', total_spending_scope: 'NAICS 237990',
      incumbents: [{ name: 'Fluor Corp', scope: 'sub_agency', scope_name: 'Department of the Army' }],
    }));
    expect((await res.json()).success).toBe(true);
    expect(state.inserts[0]).toMatchObject({
      total_spending: 41_800_000,
      total_spending_window: 'FY2023–2025 (3 fiscal years)',
      total_spending_scope: 'NAICS 237990',
      incumbents: [{ name: 'Fluor Corp', scope: 'sub_agency', scope_name: 'Department of the Army' }],
    });
  });

  it('null stays null (never 0)', async () => {
    await POST(req({ total_spending: null, total_spending_window: null, incumbents: null }));
    expect(state.inserts[0].total_spending).toBeNull();
    expect(state.inserts[0].total_spending_window).toBeNull();
    expect(state.inserts[0].total_spending_scope).toBeNull();
    expect(state.inserts[0].incumbents).toBeNull();
  });

  it('still tracks when the columns are missing: retries without them', async () => {
    state.columnsMissing = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await POST(req({ total_spending: 5_000_000, total_spending_window: 'FY2023–2025 (3 fiscal years)', total_spending_scope: 'NAICS 237990', incumbents: ['Bechtel'] }));
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(state.inserts).toHaveLength(2);
    expect('total_spending' in state.inserts[1]).toBe(false);
    expect('incumbents' in state.inserts[1]).toBe(false);
    expect('total_spending_scope' in state.inserts[1]).toBe(false);
    expect(state.inserts[1].office_name).toBe('W912PL');
    warn.mockRestore();
  });
});
