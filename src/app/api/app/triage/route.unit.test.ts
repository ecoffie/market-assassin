/**
 * POST /api/app/triage action=track must persist the same provenance columns the
 * drawer save (/api/app/target-list POST) writes — source_naics / source_psc —
 * because My Target List enriches SAT + open opps from source_naics.
 * Hermetic: Supabase, the 2FA gate and workspace resolution are stubbed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const inserted: Array<Record<string, unknown>> = [];
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        inserted.push(row);
        return { select: () => ({ single: async () => ({ data: { id: 't1', ...row }, error: null }) }) };
      },
    }),
  }),
}));
vi.mock('@/lib/two-factor-session', () => ({ requireMIAuthSession: () => ({ ok: true }) }));
vi.mock('@/lib/app/workspace', () => ({
  resolveActiveWorkspace: async () => ({ workspaceId: null, asClient: false }),
  clientNotificationEmail: () => 'client@example.com',
}));

import { POST } from './route';

function post(body: unknown) {
  return POST(new NextRequest('http://localhost/api/app/triage', { method: 'POST', body: JSON.stringify(body) }));
}

describe('triage track → user_target_list', () => {
  beforeEach(() => { inserted.length = 0; });

  it('stores the card fields and the search provenance', async () => {
    const res = await post({
      action: 'track',
      email: 'User@Example.com',
      naics: '541512, 541611',
      office_name: 'FEMA REGION 2',
      agency_name: 'Department of Homeland Security',
      sub_agency_name: 'Federal Emergency Management Agency',
      track_payload: {
        office_code: '70FA20', location: 'PR', set_aside_spending: 120000, contract_count: 7,
        sat_ratio: 0.4, pain_point_count: 2, open_opp_count: 1, upcoming_event_count: 0,
        source_naics: ' 541512, 541611 ', source_psc: 'D316',
      },
    });
    expect(res.status).toBe(200);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      user_email: 'user@example.com',
      office_name: 'FEMA REGION 2',
      agency_name: 'Department of Homeland Security',
      sub_agency_name: 'Federal Emergency Management Agency',
      office_code: '70FA20',
      location: 'PR',
      set_aside_spending: 120000,
      contract_count: 7,
      sat_ratio: 0.4,
      added_from: 'triage_modal',
      source_naics: '541512, 541611',
      source_psc: 'D316',
    });
  });

  it('stores null provenance when the search had none (never an empty string)', async () => {
    await post({
      action: 'track', email: 'u@example.com', naics: '541512', office_name: 'X',
      track_payload: { source_naics: '', source_psc: 42 },
    });
    expect(inserted[0]).toMatchObject({ source_naics: null, source_psc: null });
  });
});
