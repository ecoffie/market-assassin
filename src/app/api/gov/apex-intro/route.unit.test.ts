import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  insertError: null as null | { code?: string; message: string },
  existingContext: { kind: 'apex_buyer_introduction', buying_organization: 'First City' } as Record<string, unknown> | null,
  updates: [] as Array<Record<string, unknown>>,
  updatedRows: 1,
  inserts: 0,
  alerts: [] as string[],
  alertOk: true,
  allowed: true,
}));

vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => ({ from: () => ({ insert: async () => { state.inserts++; return { error: state.insertError }; } }) }),
}));
// The append runs on the SERVER write client only (Reviewer A on #2839).
vi.mock('@/lib/supabase/server-clients', () => ({
  getWriteClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.existingContext ? { context: state.existingContext } : null, error: null }) }) }),
      update: (patch: Record<string, unknown>) => ({ eq: () => ({ select: async () => { state.updates.push(patch); return { data: Array(state.updatedRows).fill({ email: 'x' }), error: null }; } }) }),
    }),
  }),
}));
vi.mock('@/lib/ops-alert', () => ({
  sendOpsAlert: async (a: { subject: string }) => { state.alerts.push(a.subject); return state.alertOk ? { ok: true } : { ok: false, error: 'slack down' }; },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: state.allowed, remaining: 0, limit: 30, resetAt: 0 }),
  getClientIP: () => '203.0.113.1',
  rateLimitResponse: () => new Response(JSON.stringify({ error: 'Too many requests' }), { status: 429 }),
}));

const { POST } = await import('./route');
const body = (extra: Record<string, string> = {}) => ({ name: 'Counselor', org: 'Test APEX', email: 'counselor@example.org', buyer: 'Second County', ...extra });
const post = (b: unknown) => POST(new NextRequest('http://localhost/api/gov/apex-intro', { method: 'POST', body: JSON.stringify(b) }));

beforeEach(() => {
  Object.assign(state, { insertError: null, updates: [], updatedRows: 1, inserts: 0, alerts: [], alertOk: true, allowed: true,
    existingContext: { kind: 'apex_buyer_introduction', buying_organization: 'First City' } });
});

describe('POST /api/gov/apex-intro', () => {
  it('saves and AWAITS the team alert', async () => {
    const r = await post(body());
    expect(r.status).toBe(200);
    expect(state.inserts).toBe(1);
    expect(state.alerts).toHaveLength(1);
  });

  it('a filled honeypot looks successful but saves and alerts nothing', async () => {
    const r = await post(body({ website: 'http://spam.example' }));
    expect((await r.json()).success).toBe(true);
    expect(state.inserts).toBe(0);
    expect(state.alerts).toHaveLength(0);
  });

  it('rate-limited requests get 429 and save nothing', async () => {
    state.allowed = false;
    expect((await post(body())).status).toBe(429);
    expect(state.inserts).toBe(0);
  });

  it('a second introduction on the same email (unique leads.email) is appended, never lost or overwritten', async () => {
    state.insertError = { code: '23505', message: 'duplicate key value violates unique constraint' };
    const r = await post(body());
    expect(r.status).toBe(200);
    expect(state.updates).toHaveLength(1);
    const ctx = state.updates[0].context as Record<string, unknown>;
    expect(ctx.buying_organization).toBe('First City');
    expect((ctx.additional_introductions as Array<Record<string, unknown>>)[0].buying_organization).toBe('Second County');
  });

  it('a failed alert never fails the saved submission', async () => {
    state.alertOk = false;
    expect((await post(body())).status).toBe(200);
  });

  it('any other insert error is still a 500 with an alert', async () => {
    state.insertError = { code: '42703', message: 'column does not exist' };
    expect((await post(body())).status).toBe(500);
    expect(state.alerts[0]).toMatch(/could NOT be saved/);
  });

  it('a second introduction that matches 0 rows (or no readable row) is a 500 with an alert, never a silent 200', async () => {
    state.insertError = { code: '23505', message: 'duplicate key value' };
    state.updatedRows = 0;
    expect((await post(body())).status).toBe(500);
    expect(state.alerts[0]).toMatch(/could NOT be saved/);
    state.alerts = []; state.updatedRows = 1; state.existingContext = null;
    expect((await post(body())).status).toBe(500);
  });
});

