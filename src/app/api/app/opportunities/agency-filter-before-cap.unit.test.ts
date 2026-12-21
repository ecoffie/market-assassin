/**
 * REGRESSION (PR #3506 Finding 4 — discussion_r4969249443):
 * `/api/app/opportunities` must apply the confirmed target-agency boundary
 * BEFORE imposing the 2,000-row query cap (and handle lower server row caps
 * via paging) so confirmed-agency users in broad NAICS markets do not get an
 * empty feed when matching opportunities sit past the first 2,000 deadlines.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown>;

const state = {
  profile: null as Row | null,
  market: [] as Row[],
  serverRowCap: 1000,
  failFromOffset: null as number | null,
  rangeCalls: 0,
  limitCalls: 0,
};

function makeQuery(table: string) {
  let rangeFrom = 0;
  let rangeTo = Number.POSITIVE_INFINITY;
  let usedRange = false;

  const q: Record<string, unknown> = {};
  const chain = () => q;
  for (const m of ['select', 'eq', 'or', 'gte', 'lte', 'order', 'in', 'like', 'ilike', 'is']) {
    q[m] = chain;
  }
  q.limit = (n: number) => {
    state.limitCalls++;
    rangeFrom = 0;
    rangeTo = Math.min(n, state.serverRowCap) - 1;
    return q;
  };
  q.range = (a: number, b: number) => {
    state.rangeCalls++;
    usedRange = true;
    rangeFrom = a;
    rangeTo = Math.min(b, a + state.serverRowCap - 1);
    return q;
  };
  q.maybeSingle = async () => {
    if (table === 'user_notification_settings') {
      return { data: state.profile, error: null };
    }
    return { data: null, error: null };
  };
  q.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
    if (table === 'sam_opportunities') {
      if (state.failFromOffset !== null && rangeFrom >= state.failFromOffset) {
        return Promise.resolve({
          data: null,
          error: { code: '57014', message: 'statement timeout' },
        }).then(resolve, reject);
      }
      const effectiveTo = usedRange
        ? rangeTo
        : Math.min(rangeTo, state.serverRowCap - 1);
      const slice = state.market.slice(rangeFrom, effectiveTo + 1);
      return Promise.resolve({ data: slice, error: null }).then(resolve, reject);
    }
    return Promise.resolve({ data: [], error: null }).then(resolve, reject);
  };

  return q;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (table: string) => makeQuery(table) }),
}));
vi.mock('@/lib/two-factor-session', () => ({
  requireMIAuthSession: () => ({ ok: true }),
}));
vi.mock('@/lib/app/workspace', () => ({
  resolveActiveWorkspace: async () => ({ workspaceId: '', asClient: false }),
  clientNotificationEmail: (id: string) => `${id}@clients.example.com`,
}));
vi.mock('@/lib/mindy/feedback-scoring', () => ({
  getMindyFeedbackSignals: async () => undefined,
  scoreOpportunityWithMindyFeedback: () => ({ adjustment: 0, reasons: [] }),
}));

let GET: typeof import('./route').GET;

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://fake.local';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-key';
  ({ GET } = await import('./route'));
});

function futureIso(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString();
}

function buildMarket(totalDoDPrefix: number, hhsCount: number): Row[] {
  const rows: Row[] = [];
  for (let i = 0; i < totalDoDPrefix; i++) {
    rows.push({
      notice_id: `dod-${String(i).padStart(5, '0')}`,
      title: `DoD IT Support ${i}`,
      naics_code: '541512',
      department: 'DEPT OF DEFENSE',
      sub_tier: 'DEPT OF THE NAVY',
      notice_type: 'Solicitation',
      response_deadline: futureIso(10 + i / 500),
      posted_date: futureIso(-3),
      active: true,
    });
  }
  for (let j = 0; j < hhsCount; j++) {
    rows.push({
      notice_id: `hhs-${String(j).padStart(3, '0')}`,
      title: `NIH Cloud Modernization ${j}`,
      naics_code: '541512',
      department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF',
      sub_tier: 'NATIONAL INSTITUTES OF HEALTH',
      notice_type: 'Solicitation',
      response_deadline: futureIso(40 + j),
      posted_date: futureIso(-2),
      active: true,
    });
  }
  return rows;
}

beforeEach(() => {
  state.profile = {
    naics_codes: ['541512'],
    agencies: ['Department of Health and Human Services (HHS)'],
    agencies_source: 'user_confirmed',
    keywords: [],
    business_type: null,
    set_aside_preferences: [],
    location_states: [],
  };
  state.market = [];
  state.serverRowCap = 1000;
  state.failFromOffset = null;
  state.rangeCalls = 0;
  state.limitCalls = 0;
});

describe('GET /api/app/opportunities — applies confirmed target-agency boundary before query cap', () => {
  it('returns confirmed target-agency opportunities located past the first 2,000 deadline-ordered non-target rows', async () => {
    state.serverRowCap = 2500;
    state.market = buildMarket(2100, 4);

    const req = new NextRequest('http://localhost/api/app/opportunities?email=hhs@example.com&limit=25');
    const res = await GET(req);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.success).toBe(true);
    expect(body.opportunities.map((o: { id: string }) => o.id)).toEqual([
      'hhs-000',
      'hhs-001',
      'hhs-002',
      'hhs-003',
    ]);
    expect(state.rangeCalls).toBeGreaterThan(0);
  });

  it('continues paging past a lower PostgREST server row cap (e.g. 500 rows/response)', async () => {
    state.serverRowCap = 500;
    state.market = buildMarket(1200, 3);

    const req = new NextRequest('http://localhost/api/app/opportunities?email=hhs@example.com&limit=25');
    const res = await GET(req);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.opportunities.map((o: { id: string }) => o.id)).toEqual([
      'hhs-000',
      'hhs-001',
      'hhs-002',
    ]);
  });

  it('keeps single capped query without full-market paging when agencies_source is auto_seeded or null', async () => {
    state.profile = { ...state.profile!, agencies_source: 'auto_seeded' };
    state.market = buildMarket(100, 3);

    const req = new NextRequest('http://localhost/api/app/opportunities?email=auto@example.com&limit=25');
    const res = await GET(req);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(state.limitCalls).toBe(1);
    expect(state.rangeCalls).toBe(0);
    expect(body.opportunities.length).toBe(25);
  });

  it('returns 500 when a subsequent page fails instead of returning a partial empty feed', async () => {
    state.serverRowCap = 500;
    state.market = buildMarket(1200, 3);
    state.failFromOffset = 500;

    const req = new NextRequest('http://localhost/api/app/opportunities?email=hhs@example.com&limit=25');
    const res = await GET(req);
    expect(res.status).toBe(500);
  });

  it('generic keywordOnly=true search does NOT silently override confirmed target agencies; explicit scope=all does', async () => {
    state.market = buildMarket(10, 3);

    // Generic keyword search (AlertsPanel sends keywordOnly=true to widen NAICS): MUST keep confirmed HHS boundary.
    const genericReq = new NextRequest(
      'http://localhost/api/app/opportunities?email=hhs@example.com&q=engineering&keywordOnly=true&limit=25',
    );
    const genericRes = await GET(genericReq);
    expect(genericRes.status).toBe(200);
    const genericBody = await genericRes.json();
    const genericIds: string[] = genericBody.opportunities.map((o: { id: string }) => o.id);
    expect(genericIds).toEqual(['hhs-000', 'hhs-001', 'hhs-002']);
    expect(genericIds.some((id) => id.startsWith('dod-'))).toBe(false);
    expect(state.rangeCalls).toBeGreaterThan(0);

    // Explicit broader search scope (?scope=all): allows out-of-boundary DoD results.
    state.rangeCalls = 0;
    state.limitCalls = 0;
    const broaderReq = new NextRequest(
      'http://localhost/api/app/opportunities?email=hhs@example.com&q=engineering&keywordOnly=true&scope=all&limit=25',
    );
    const broaderRes = await GET(broaderReq);
    expect(broaderRes.status).toBe(200);
    const broaderBody = await broaderRes.json();
    const broaderIds: string[] = broaderBody.opportunities.map((o: { id: string }) => o.id);
    expect(broaderIds.some((id) => id.startsWith('dod-'))).toBe(true);
    expect(state.rangeCalls).toBe(0);
    expect(state.limitCalls).toBe(1);
  });
});
